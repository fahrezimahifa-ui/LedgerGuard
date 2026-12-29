from __future__ import annotations

import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_webhook_hmac_verify_and_dlq_replay_flow(test_client: AsyncClient) -> None:
    deliveries = (await test_client.get("/api/webhooks/deliveries")).json()["deliveries"]
    dlq_item = next(d for d in deliveries if d["status"] == "DLQ")

    # 1a. Original freshly seeded signature verifies valid under strict 300s replay window
    v_ok = (
        await test_client.post(
            "/api/webhooks/verify-signature",
            json={
                "endpoint_id": dlq_item["endpoint_id"],
                "payload_json": dlq_item["payload_json"],
                "signature_header": dlq_item["signature_header"],
            },
        )
    ).json()
    assert v_ok["valid"] is True

    # 1b. Historical timestamp older than 300s MUST be rejected by strict replay guard
    from app.core.webhooks import sign_payload, verify_signature
    import time as _time
    stale_sig, _ = sign_payload(dlq_item["payload_json"], "test_secret", timestamp=int(_time.time()) - 900)
    assert verify_signature(dlq_item["payload_json"], stale_sig, "test_secret")["valid"] is False
    assert verify_signature(dlq_item["payload_json"], stale_sig, "test_secret", tolerance_sec=0)["valid"] is True

    # 2. Tampering 1 character MUST fail HMAC verification
    tampered_payload = dlq_item["payload_json"].replace("CIRCULAR_RING", "CIRCULAR_RINF")
    v_bad = (
        await test_client.post(
            "/api/webhooks/verify-signature",
            json={
                "endpoint_id": dlq_item["endpoint_id"],
                "payload_json": tampered_payload,
                "signature_header": dlq_item["signature_header"],
                "allow_stale": True,
            },
        )
    ).json()
    assert v_bad["valid"] is False

    # 3. Recover downstream endpoint to OK and replay DLQ item -> must become DELIVERED with fresh 300s signature
    patch = await test_client.patch(
        f"/api/webhooks/endpoints/{dlq_item['endpoint_id']}",
        json={"simulated_mode": "OK"},
    )
    assert patch.status_code == 200

    replayed = (await test_client.post(f"/api/webhooks/deliveries/{dlq_item['id']}/replay")).json()
    assert replayed["status"] == "DELIVERED"
    assert replayed["last_http_status"] == 200

    # Freshly replayed signature passes strict 300s replay protection!
    v_fresh = (
        await test_client.post(
            "/api/webhooks/verify-signature",
            json={
                "endpoint_id": dlq_item["endpoint_id"],
                "payload_json": dlq_item["payload_json"],
                "signature_header": replayed["signature_header"],
            },
        )
    ).json()
    assert v_fresh["valid"] is True


@pytest.mark.asyncio
async def test_sliding_window_rate_limit_enforces_429(test_client: AsyncClient) -> None:
    statuses = []
    for _ in range(13):
        resp = await test_client.post("/api/rate-limit/probe")
        statuses.append(resp.status_code)
    assert statuses.count(200) == 10
    assert statuses.count(429) == 3


@pytest.mark.asyncio
async def test_gold_bi_csv_exports(test_client: AsyncClient) -> None:
    for mart in ["ledger_transactions", "credit_portfolio_risk", "fraud_alerts"]:
        resp = await test_client.get(f"/api/exports/{mart}.csv")
        assert resp.status_code == 200
        assert "text/csv" in resp.headers["content-type"]
        lines = resp.text.strip().splitlines()
        assert len(lines) >= 2
