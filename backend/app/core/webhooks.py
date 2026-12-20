from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.queue import event_queue
from app.db.models import WebhookDelivery, WebhookEndpoint


def sign_payload(payload_json: str, secret: str, timestamp: int | None = None) -> tuple[str, int]:
    ts = int(timestamp if timestamp is not None else time.time())
    signed_content = f"{ts}.{payload_json}".encode("utf-8")
    digest = hmac.new(secret.encode("utf-8"), signed_content, hashlib.sha256).hexdigest()
    return f"t={ts},v1={digest}", ts


def verify_signature(
    payload_json: str,
    signature_header: str,
    secret: str,
    tolerance_sec: int = 3600 * 24 * 365,
) -> dict[str, Any]:
    parts: dict[str, str] = {}
    for token in signature_header.split(","):
        if "=" in token:
            k, v = token.split("=", 1)
            parts[k.strip()] = v.strip()

    ts_raw = parts.get("t")
    sig_provided = parts.get("v1")
    if not ts_raw or not sig_provided:
        return {"valid": False, "reason": "Missing t= or v1= signature component.", "expected_prefix": None}

    try:
        ts = int(ts_raw)
    except ValueError:
        return {"valid": False, "reason": "Invalid Unix timestamp in signature header.", "expected_prefix": None}

    if tolerance_sec > 0 and abs(int(time.time()) - ts) > tolerance_sec:
        return {"valid": False, "reason": "Signature timestamp outside tolerance window.", "expected_prefix": None}

    expected_header, _ = sign_payload(payload_json, secret, timestamp=ts)
    expected_sig = expected_header.split("v1=", 1)[1]
    is_valid = hmac.compare_digest(expected_sig, sig_provided)
    return {
        "valid": is_valid,
        "reason": "Signature verified (constant-time HMAC-SHA256 match)."
        if is_valid
        else "HMAC-SHA256 mismatch — payload or secret was modified.",
        "timestamp": ts,
        "expected_prefix": f"{expected_sig[:12]}...",
        "provided_prefix": f"{sig_provided[:12]}...",
    }


async def _simulate_or_send(endpoint: WebhookEndpoint, payload_json: str, sig_header: str) -> tuple[bool, int | None, str | None]:
    if endpoint.url.startswith("internal://"):
        if endpoint.simulated_mode == "OK":
            return True, 200, None
        if endpoint.simulated_mode == "FAIL_503":
            return False, 503, "Simulated downstream outage (503 Service Unavailable)"
        if endpoint.simulated_mode == "TIMEOUT":
            return False, 504, "Simulated upstream read timeout (5000ms exceeded)"
        return True, 200, None

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.post(
                endpoint.url,
                content=payload_json,
                headers={
                    "Content-Type": "application/json",
                    "X-LedgerGuard-Signature": sig_header,
                },
            )
            ok = 200 <= resp.status_code < 300
            return ok, resp.status_code, None if ok else f"HTTP {resp.status_code}"
    except Exception as exc:
        return False, None, str(exc)[:240]


async def dispatch_event(
    session: AsyncSession,
    event_type: str,
    event_data: dict[str, Any],
    endpoint_id: str | None = None,
    process_immediately: bool = True,
) -> list[WebhookDelivery]:
    stmt = select(WebhookEndpoint).where(WebhookEndpoint.is_active.is_(True))
    if endpoint_id:
        stmt = stmt.where(WebhookEndpoint.id == endpoint_id)
    endpoints = (await session.execute(stmt)).scalars().all()

    deliveries: list[WebhookDelivery] = []
    now = datetime.now(timezone.utc)

    for ep in endpoints:
        envelope = {
            "id": f"EVT-{uuid.uuid4().hex[:10].upper()}",
            "type": event_type,
            "created_at": now.isoformat(),
            "data": event_data,
        }
        payload_json = json.dumps(envelope, separators=(",", ":"), sort_keys=True)
        sig_header, _ = sign_payload(payload_json, ep.secret)

        delivery = WebhookDelivery(
            id=f"WH-{uuid.uuid4().hex[:10].upper()}",
            endpoint_id=ep.id,
            event_type=event_type,
            payload_json=payload_json,
            signature_header=sig_header,
            status="PENDING",
            attempts=0,
            max_attempts=3,
            created_at=now,
            updated_at=now,
        )
        session.add(delivery)
        deliveries.append(delivery)

    await session.commit()

    if process_immediately:
        for delivery in deliveries:
            await attempt_delivery(session, delivery.id, exhaust_retries=True)
            await session.refresh(delivery)
    else:
        for delivery in deliveries:
            await event_queue.enqueue({"kind": "webhook", "delivery_id": delivery.id})

    return deliveries


async def attempt_delivery(
    session: AsyncSession,
    delivery_id: str,
    exhaust_retries: bool = False,
) -> WebhookDelivery | None:
    delivery = await session.get(WebhookDelivery, delivery_id)
    if delivery is None:
        return None
    endpoint = await session.get(WebhookEndpoint, delivery.endpoint_id)
    if endpoint is None:
        return None

    while delivery.attempts < delivery.max_attempts:
        delivery.attempts += 1
        now = datetime.now(timezone.utc)
        ok, status_code, error_msg = await _simulate_or_send(
            endpoint, delivery.payload_json, delivery.signature_header
        )
        delivery.last_http_status = status_code
        delivery.last_error = error_msg
        delivery.updated_at = now

        if ok:
            delivery.status = "DELIVERED"
            delivery.next_retry_at = None
            await session.commit()
            return delivery

        if delivery.attempts >= delivery.max_attempts:
            delivery.status = "DLQ"
            delivery.next_retry_at = None
            await session.commit()
            await event_queue.push_dlq(
                {
                    "delivery_id": delivery.id,
                    "endpoint_id": delivery.endpoint_id,
                    "event_type": delivery.event_type,
                    "error": error_msg,
                }
            )
            return delivery

        backoff_sec = 0.5 * (2 ** (delivery.attempts - 1))
        delivery.status = "RETRYING"
        delivery.next_retry_at = now + timedelta(seconds=backoff_sec)
        await session.commit()

        if not exhaust_retries:
            return delivery
        await asyncio.sleep(0.02)  # fast deterministic retry simulation in request path

    return delivery


async def replay_delivery(session: AsyncSession, delivery_id: str) -> WebhookDelivery | None:
    delivery = await session.get(WebhookDelivery, delivery_id)
    if delivery is None:
        return None
    endpoint = await session.get(WebhookEndpoint, delivery.endpoint_id)
    if endpoint is None:
        return None

    # Refresh HMAC signature timestamp on replay to prevent stale-timestamp rejection
    sig_header, _ = sign_payload(delivery.payload_json, endpoint.secret)
    delivery.signature_header = sig_header
    delivery.attempts = 0
    delivery.status = "PENDING"
    delivery.last_error = None
    delivery.last_http_status = None
    delivery.updated_at = datetime.now(timezone.utc)
    await session.commit()

    return await attempt_delivery(session, delivery.id, exhaust_retries=True)
