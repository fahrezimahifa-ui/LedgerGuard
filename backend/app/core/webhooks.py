from __future__ import annotations

import asyncio
import hashlib
import hmac
import ipaddress
import json
import socket
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlparse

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
    tolerance_sec: int = 300,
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
        "provided_prefix": f"{sig_provided[:12]}...",
    }


def _validate_outbound_webhook_url(url: str) -> tuple[bool, str | None]:
    """Block SSRF against loopback, private, link-local, or cloud metadata addresses."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        return False, "Outbound webhooks require an explicit HTTPS hostname."
    host = parsed.hostname.lower()
    if host in {"localhost", "metadata.google.internal"} or host.endswith(".local"):
        return False, "Blocked internal/metadata webhook hostname."
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        return False, "Unable to resolve webhook hostname."
    for _fam, _type, _proto, _canon, sockaddr in infos:
        ip = ipaddress.ip_address(sockaddr[0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            return False, "Blocked non-public IP address for outbound webhook."
    return True, None


async def _simulate_or_send(endpoint: WebhookEndpoint, payload_json: str, sig_header: str) -> tuple[bool, int | None, str | None]:
    if endpoint.url.startswith("internal://"):
        if endpoint.simulated_mode == "OK":
            return True, 200, None
        if endpoint.simulated_mode == "FAIL_503":
            return False, 503, "Simulated downstream outage (503 Service Unavailable)"
        if endpoint.simulated_mode == "TIMEOUT":
            return False, 504, "Simulated upstream read timeout (5000ms exceeded)"
        return True, 200, None

    url_ok, url_err = _validate_outbound_webhook_url(endpoint.url)
    if not url_ok:
        return False, None, url_err

    try:
        import httpx

        async with httpx.AsyncClient(timeout=3.0, follow_redirects=False) as client:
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
    except Exception:
        return False, None, "Outbound webhook delivery failed."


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


async def process_due_retries(session: AsyncSession) -> int:
    """Retry webhook deliveries whose exponential backoff window has elapsed."""
    now = datetime.now(timezone.utc)
    stmt = (
        select(WebhookDelivery)
        .where(
            WebhookDelivery.status == "RETRYING",
            WebhookDelivery.next_retry_at.is_not(None),
            WebhookDelivery.next_retry_at <= now,
        )
        .limit(10)
    )
    due = (await session.execute(stmt)).scalars().all()
    count = 0
    for d in due:
        await attempt_delivery(session, d.id, exhaust_retries=False)
        count += 1
    return count
