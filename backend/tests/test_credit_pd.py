from __future__ import annotations

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_credit_summary_metrics_and_calibration(test_client: AsyncClient) -> None:
    resp = await test_client.get("/api/credit/summary")
    assert resp.status_code == 200
    data = resp.json()

    assert data["portfolio"]["total_borrowers"] == 5000
    sc = data["models"]["scorecard_calibrated"]
    assert 0.70 <= sc["roc_auc"] <= 0.99
    assert 0.25 <= sc["pr_auc"] <= 0.99
    assert 0.30 <= sc["ks_stat"] <= 0.99
    assert 0.01 <= sc["brier_score"] <= 0.25

    assert data["psi"]["value"] >= 0.0
    assert len(data["psi"]["buckets"]) >= 5
    assert len(data["calibration_curve"]) >= 5
    assert len(data["grades"]) == 6
    assert len(data["top_borrowers"]) == 25


@pytest.mark.asyncio
async def test_live_underwriting_score_monotonic_risk(test_client: AsyncClient) -> None:
    low_risk = (
        await test_client.post(
            "/api/credit/score",
            json={
                "segment": "CORPORATE_CARD",
                "annual_income_usd": 220000,
                "loan_amount_usd": 15000,
                "dti_ratio": 0.14,
                "credit_utilization": 0.15,
                "credit_history_months": 120,
                "delinquencies_24m": 0,
                "chargeback_rate_bps": 5,
            },
        )
    ).json()

    high_risk = (
        await test_client.post(
            "/api/credit/score",
            json={
                "segment": "BNPL_CONSUMER",
                "annual_income_usd": 18000,
                "loan_amount_usd": 12000,
                "dti_ratio": 0.72,
                "credit_utilization": 0.94,
                "credit_history_months": 8,
                "delinquencies_24m": 3,
                "chargeback_rate_bps": 180,
            },
        )
    ).json()

    assert high_risk["pd_score"] > low_risk["pd_score"]
    assert high_risk["expected_loss_usd"] > low_risk["expected_loss_usd"]
    assert low_risk["decision"] == "APPROVE"
    assert high_risk["decision"] in {"MANUAL_REVIEW", "DECLINE"}
    assert len(high_risk["drivers"]) >= 5
