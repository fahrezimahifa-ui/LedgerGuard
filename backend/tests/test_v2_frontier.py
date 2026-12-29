from __future__ import annotations

import uuid

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_escrow_hold_release_and_reverse_preserve_zero_delta(test_client: AsyncClient) -> None:
    # 1. Transfer from high-risk ring wallet -> auto escrow hold (202)
    r_hold = await test_client.post(
        "/api/transfers",
        json={
            "source_account_id": "ACC-MULE-A",
            "destination_account_id": "ACC-MULE-B",
            "amount_cents": 500_00,
            "fee_cents": 5_00,
            "description": "Suspicious ring hop",
        },
        headers={"Idempotency-Key": f"hld-{uuid.uuid4().hex}", "X-Actor-Role": "OPERATOR"},
    )
    assert r_hold.status_code == 202
    hold = r_hold.json()
    assert hold["status"] == "HELD"

    # Operator cannot release holds (403)
    r_forbid = await test_client.post(
        f"/api/holds/{hold['hold_id']}/release",
        json={"note": "self"},
        headers={"X-Actor-Role": "OPERATOR"},
    )
    assert r_forbid.status_code == 403

    # Approver reverses hold -> refunded cleanly
    r_rev = await test_client.post(
        f"/api/holds/{hold['hold_id']}/reverse",
        json={"note": "Confirmed false alarm refund test"},
        headers={"X-Actor-Role": "APPROVER"},
    )
    assert r_rev.status_code == 200
    assert r_rev.json()["status"] == "REVERSED"

    # Second hold -> Approver releases hold
    r_hold2 = await test_client.post(
        "/api/transfers",
        json={
            "source_account_id": "ACC-MULE-A",
            "destination_account_id": "ACC-MERCH-KINETIC",
            "amount_cents": 900_00,
            "fee_cents": 9_00,
            "description": "Structuring review",
        },
        headers={"Idempotency-Key": f"hld2-{uuid.uuid4().hex}", "X-Actor-Role": "OPERATOR"},
    )
    # Note: ACC-MULE-A has risk_tier=HIGH + structuring band >= 80000 -> 60+ score
    if r_hold2.status_code == 202:
        hid2 = r_hold2.json()["hold_id"]
        r_rel = await test_client.post(
            f"/api/holds/{hid2}/release",
            json={"note": "Verified invoice"},
            headers={"X-Actor-Role": "APPROVER"},
        )
        assert r_rel.status_code == 200
        assert r_rel.json()["status"] == "RELEASED"

    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0


@pytest.mark.asyncio
async def test_freeze_account_blocks_transfers_423(test_client: AsyncClient) -> None:
    r_frz = await test_client.post(
        "/api/accounts/ACC-WALLET-03/freeze",
        json={"reason": "AML review hold"},
        headers={"X-Actor-Role": "RISK_ANALYST"},
    )
    assert r_frz.status_code == 200

    r_blk = await test_client.post(
        "/api/transfers",
        json={
            "source_account_id": "ACC-WALLET-03",
            "destination_account_id": "ACC-MERCH-APEX",
            "amount_cents": 50_00,
            "fee_cents": 0,
        },
        headers={"Idempotency-Key": f"frz-{uuid.uuid4().hex}"},
    )
    assert r_blk.status_code == 423

    r_unfrz = await test_client.post(
        "/api/accounts/ACC-WALLET-03/unfreeze",
        headers={"X-Actor-Role": "APPROVER"},
    )
    assert r_unfrz.status_code == 200


@pytest.mark.asyncio
async def test_maker_checker_separation_of_duties(test_client: AsyncClient) -> None:
    r_req = await test_client.post(
        "/api/transfers",
        json={
            "source_account_id": "ACC-WALLET-01",
            "destination_account_id": "ACC-MERCH-KINETIC",
            "amount_cents": 30_000_00,
            "fee_cents": 100_00,
            "description": "Large corporate invoice",
        },
        headers={"Idempotency-Key": f"mc-{uuid.uuid4().hex}", "X-Actor-Role": "OPERATOR"},
    )
    assert r_req.status_code == 202
    apr_id = r_req.json()["approval_id"]

    # Same maker cannot approve
    r_same = await test_client.post(
        f"/api/approvals/{apr_id}/approve",
        json={"reason": "trying self"},
        headers={"X-Actor-Role": "OPERATOR"},
    )
    assert r_same.status_code == 403

    # Approver approves cleanly
    r_ok = await test_client.post(
        f"/api/approvals/{apr_id}/approve",
        json={"reason": "Invoice verified"},
        headers={"X-Actor-Role": "APPROVER"},
    )
    assert r_ok.status_code == 200
    assert r_ok.json()["status"] == "APPROVED"

    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0


@pytest.mark.asyncio
async def test_fraud_case_triage_sar_and_credit_policy_and_reconcile(test_client: AsyncClient) -> None:
    # Fraud triage + SAR export
    graph = (await test_client.get("/api/fraud/graph")).json()
    alert_id = graph["alerts"][0]["id"]
    r_case = await test_client.patch(
        f"/api/fraud/cases/{alert_id}",
        json={"status": "INVESTIGATING", "notes": "Escalated to compliance lead"},
        headers={"X-Actor-Role": "RISK_ANALYST"},
    )
    assert r_case.status_code == 200
    sar_md = await test_client.get(f"/api/fraud/cases/{alert_id}/sar?fmt=md")
    assert sar_md.status_code == 200
    assert "Suspicious Activity Report" in sar_md.text

    # Read-only GET reflects triaged status
    graph2 = (await test_client.get("/api/fraud/graph")).json()
    matched_alert = next(a for a in graph2["alerts"] if a["id"] == alert_id)
    assert matched_alert["status"] == "INVESTIGATING"

    # Credit policy simulation monotonic
    strict = (await test_client.post("/api/credit/policy-simulate", json={"pd_cutoff_pct": 10.0, "macro_pd_multiplier": 1.0})).json()
    loose = (await test_client.post("/api/credit/policy-simulate", json={"pd_cutoff_pct": 40.0, "macro_pd_multiplier": 1.0})).json()
    assert strict["approval_rate_pct"] < loose["approval_rate_pct"]

    # Credit origination posts balanced disbursement
    r_org = await test_client.post(
        "/api/credit/originate",
        json={
            "segment": "CORPORATE_CARD",
            "country": "SG",
            "destination_account_id": "ACC-WALLET-04",
            "annual_income_usd": 240000,
            "loan_amount_usd": 18000,
            "dti_ratio": 0.16,
            "credit_utilization": 0.18,
            "credit_history_months": 96,
            "delinquencies_24m": 0,
            "chargeback_rate_bps": 10,
        },
        headers={"X-Actor-Role": "APPROVER"},
    )
    assert r_org.status_code == 200
    assert r_org.json()["status"] == "DISBURSED"

    # CSV Reconciliation
    entries = (await test_client.get("/api/ledger/entries?limit=2")).json()["entries"]
    e0 = entries[0]
    csv_text = f"reference,amount_cents\n{e0['reference']},{e0['total_amount_cents']}\nTXN-FAKE0001,99900\n"
    r_rec = await test_client.post("/api/reconciliation/csv", json={"csv_text": csv_text})
    assert r_rec.status_code == 200
    assert r_rec.json()["matched_count"] == 1
    assert r_rec.json()["missing_in_ledger_count"] == 1

    # Immutable audit log recorded events
    r_aud = await test_client.get("/api/audit-events")
    assert r_aud.status_code == 200
    assert len(r_aud.json()["events"]) >= 2

    # Trial balance still exactly zero delta
    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0
