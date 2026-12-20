from __future__ import annotations

import asyncio
import uuid

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_seed_trial_balance_is_zero_delta(test_client: AsyncClient) -> None:
    resp = await test_client.get("/api/ledger/trial-balance")
    assert resp.status_code == 200
    data = resp.json()
    assert data["balanced"] is True
    assert data["delta_cents"] == 0
    assert data["total_debits_cents"] == data["total_credits_cents"]
    assert data["accounts_mismatched"] == 0
    assert data["accounts_verified"] >= 16


@pytest.mark.asyncio
async def test_idempotent_replay_and_conflict(test_client: AsyncClient) -> None:
    key = f"idem-test-{uuid.uuid4().hex}"
    body = {
        "source_account_id": "ACC-WALLET-01",
        "destination_account_id": "ACC-MERCH-KINETIC",
        "amount_cents": 250_00,
        "fee_cents": 2_00,
        "description": "Idempotency verification test",
    }

    r1 = await test_client.post("/api/transfers", json=body, headers={"Idempotency-Key": key})
    assert r1.status_code == 201
    j1 = r1.json()
    assert j1["idempotent_replay"] is False

    # Exact replay returns 200 with identical journal_entry_id
    r2 = await test_client.post("/api/transfers", json=body, headers={"Idempotency-Key": key})
    assert r2.status_code == 200
    j2 = r2.json()
    assert j2["idempotent_replay"] is True
    assert j2["journal_entry_id"] == j1["journal_entry_id"]

    # Same key with tampered amount returns 409 Conflict
    tampered = {**body, "amount_cents": 999_00}
    r3 = await test_client.post("/api/transfers", json=tampered, headers={"Idempotency-Key": key})
    assert r3.status_code == 409


@pytest.mark.asyncio
async def test_insufficient_funds_rejected_without_corrupting_balance(test_client: AsyncClient) -> None:
    accts_before = {a["id"]: a["balance_cents"] for a in (await test_client.get("/api/accounts")).json()["accounts"]}
    huge_amt = accts_before["ACC-WALLET-02"] + 50_000_00

    resp = await test_client.post(
        "/api/transfers",
        json={
            "source_account_id": "ACC-WALLET-02",
            "destination_account_id": "ACC-MERCH-APEX",
            "amount_cents": huge_amt,
            "fee_cents": 0,
        },
        headers={"Idempotency-Key": f"overspend-{uuid.uuid4().hex}"},
    )
    assert resp.status_code == 422

    accts_after = {a["id"]: a["balance_cents"] for a in (await test_client.get("/api/accounts")).json()["accounts"]}
    assert accts_after["ACC-WALLET-02"] == accts_before["ACC-WALLET-02"]
    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0


@pytest.mark.asyncio
async def test_concurrent_bidirectional_transfers_no_deadlock_and_zero_delta(test_client: AsyncClient) -> None:
    """Fire 30 parallel bidirectional transfers (A->B and B->A) and duplicate keys simultaneously."""
    shared_key = f"race-dup-{uuid.uuid4().hex}"

    async def fire(i: int):
        if i < 6:
            return await test_client.post(
                "/api/transfers",
                json={
                    "source_account_id": "ACC-WALLET-01",
                    "destination_account_id": "ACC-WALLET-02",
                    "amount_cents": 100_00,
                    "fee_cents": 1_00,
                },
                headers={"Idempotency-Key": shared_key},
            )
        src, dst = ("ACC-WALLET-01", "ACC-WALLET-02") if i % 2 == 0 else ("ACC-WALLET-02", "ACC-WALLET-01")
        return await test_client.post(
            "/api/transfers",
            json={
                "source_account_id": src,
                "destination_account_id": dst,
                "amount_cents": 150_00,
                "fee_cents": 1_50,
            },
            headers={"Idempotency-Key": f"bidir-{i}-{uuid.uuid4().hex[:6]}"},
        )

    responses = await asyncio.gather(*[fire(i) for i in range(30)])
    dup_statuses = [r.status_code for r in responses[:6]]
    assert dup_statuses.count(201) == 1
    assert dup_statuses.count(200) == 5

    bidir_statuses = [r.status_code for r in responses[6:]]
    assert all(s == 201 for s in bidir_statuses)

    tb = (await test_client.get("/api/ledger/trial-balance")).json()
    assert tb["balanced"] is True
    assert tb["delta_cents"] == 0
    assert tb["accounts_mismatched"] == 0
