from __future__ import annotations

import pytest
from httpx import AsyncClient

from app.core.security import csv_safe_cell
from app.core.webhooks import _validate_outbound_webhook_url, verify_signature


@pytest.mark.asyncio
async def test_security_headers_and_cors_allowlist(test_client: AsyncClient) -> None:
    res = await test_client.get("/api/health", headers={"Origin": "https://evil-attacker.vercel.app"})
    assert res.status_code == 200
    assert res.headers.get("x-content-type-options") == "nosniff"
    assert res.headers.get("x-frame-options") == "DENY"
    assert res.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
    assert "no-store" in (res.headers.get("cache-control") or "")
    assert "access-control-allow-origin" not in res.headers

    allowed = await test_client.get("/api/health", headers={"Origin": "https://ledgerguard-three.vercel.app"})
    assert allowed.status_code == 200
    assert allowed.headers.get("access-control-allow-origin") == "https://ledgerguard-three.vercel.app"
    assert allowed.headers.get("access-control-allow-credentials") is None


@pytest.mark.asyncio
async def test_oversized_payload_rejected_413(test_client: AsyncClient) -> None:
    huge = "x" * (300 * 1024)
    res = await test_client.post(
        "/api/webhooks/dispatch",
        content=f'{{"message":"{huge}"}}',
        headers={"Content-Type": "application/json"},
    )
    assert res.status_code == 413


def test_ssrf_guard_blocks_internal_targets() -> None:
    for bad_url in (
        "http://example.com/hook",
        "https://localhost/hook",
        "https://127.0.0.1/hook",
        "https://169.254.169.254/latest/meta-data/",
        "https://10.0.0.5/internal",
    ):
        ok, _err = _validate_outbound_webhook_url(bad_url)
        assert ok is False, f"Expected SSRF block for {bad_url}"


def test_hmac_verify_does_not_leak_expected_prefix() -> None:
    res = verify_signature('{"a":1}', "t=1700000000,v1=deadbeef", "whsec_test_secret", tolerance_sec=0)
    assert res["valid"] is False
    assert "expected_prefix" not in res


def test_csv_formula_neutralization() -> None:
    assert csv_safe_cell("=CMD|' /C calc'!A0") == "'=CMD|' /C calc'!A0"
    assert csv_safe_cell("@SUM(1+1)") == "'@SUM(1+1)"
    assert csv_safe_cell("+1+1") == "'+1+1"
    assert csv_safe_cell("-42.50") == "-42.50"
    assert csv_safe_cell("normal text") == "normal text"


def test_extract_client_ip_ignores_spoofed_xff_by_default() -> None:
    from types import SimpleNamespace
    from app.core.security import extract_client_ip

    fake_req = SimpleNamespace(
        headers={"x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8"},
        client=SimpleNamespace(host="198.51.100.22"),
    )
    assert extract_client_ip(fake_req) == "198.51.100.22"


@pytest.mark.asyncio
async def test_get_fraud_graph_is_strictly_read_only(test_client: AsyncClient) -> None:
    r1 = await test_client.get("/api/fraud/graph")
    assert r1.status_code == 200
    r2 = await test_client.get("/api/fraud/graph")
    assert r2.status_code == 200
    assert r1.json()["summary"]["open_alerts_count"] == r2.json()["summary"]["open_alerts_count"]
