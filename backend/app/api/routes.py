from __future__ import annotations

import csv
import io
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from sqlalchemy import desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import get_settings
from app.core.events import live_broker
from app.core.ledger import (
    assess_pre_posting_risk,
    get_read_cache_version,
    invalidate_read_caches,
    place_hold,
    post_transfer,
    record_audit_event,
    verify_trial_balance,
)
from app.core.queue import event_queue
from app.core.rate_limiter import rate_limiter
from app.core.security import csv_safe_cell, extract_client_ip
from app.core.webhooks import attempt_delivery, dispatch_event, replay_delivery, verify_signature
from app.db.base import get_db
from app.db.models import (
    Account,
    ApprovalRequest,
    BorrowerLoan,
    FraudAlert,
    HoldRecord,
    JournalEntry,
    WebhookDelivery,
    WebhookEndpoint,
)
from app.risk.credit_pd import get_credit_engine
from app.risk.fraud_graph import analyze_fraud_graph
from app.schemas.api import (
    CreditScoreRequest,
    TransferRequest,
    WebhookDispatchRequest,
    WebhookEndpointUpdateRequest,
    WebhookVerifyRequest,
)

router = APIRouter(prefix="/api")

_overview_db_cache_ver: int = -1
_overview_db_cache: dict[str, Any] | None = None
_credit_summary_cache_ver: int = -1
_credit_summary_cache: dict[str, Any] | None = None


def _client_key(request: Request, bucket: str) -> str:
    return f"{bucket}:{extract_client_ip(request)}"


async def _enforce_rate_limit(request: Request, bucket: str, limit: int, window_sec: int) -> None:
    rl = await rate_limiter.check(_client_key(request, bucket), limit=limit, window_sec=window_sec)
    if not rl.allowed:
        raise HTTPException(
            status_code=429,
            detail="Rate limit exceeded. Retry after window resets.",
            headers=rl.to_headers(),
        )


@router.get("/health")
async def health_check(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    settings = get_settings()
    tb = await verify_trial_balance(session, use_cache=True)
    acct_count = int((await session.execute(select(func.count(Account.id)))).scalar() or 0)
    entry_count = int((await session.execute(select(func.count(JournalEntry.id)))).scalar() or 0)
    credit_engine = get_credit_engine()
    return {
        "status": "ok" if tb["balanced"] else "degraded",
        "service": settings.app_name,
        "version": settings.app_version,
        "db_dialect": settings.db_dialect_label,
        "rate_limiter_backend": rate_limiter.backend_name,
        "queue_backend": event_queue.backend_name,
        "engine_mode": settings.engine_mode,
        "accounts_count": acct_count,
        "journal_entries_count": entry_count,
        "borrowers_portfolio_count": credit_engine.total_borrowers,
        "fx_usd_idr": settings.fx_usd_idr,
        "trial_balance_balanced": tb["balanced"],
        "trial_balance_delta_cents": tb["delta_cents"],
    }


@router.get("/overview")
async def get_overview(request: Request, session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    global _overview_db_cache_ver, _overview_db_cache
    settings = get_settings()
    ver = get_read_cache_version()

    if _overview_db_cache is not None and _overview_db_cache_ver == ver:
        cached_kpis, tb = _overview_db_cache["kpis"], _overview_db_cache["trial_balance"]
    else:
        tb = await verify_trial_balance(session, use_cache=True)

        vol_stmt = select(
            func.coalesce(func.sum(JournalEntry.total_amount_cents), 0),
            func.coalesce(func.sum(JournalEntry.fee_cents), 0),
            func.count(JournalEntry.id),
        ).where(JournalEntry.entry_type != "FUNDING")
        vol_cents, fee_cents, txn_count = (await session.execute(vol_stmt)).one()

        alert_stmt = select(
            func.count(FraudAlert.id),
            func.coalesce(func.sum(FraudAlert.total_exposure_cents), 0),
        ).where(FraudAlert.status.in_(["OPEN", "INVESTIGATING"]))
        open_alerts, fraud_exposure = (await session.execute(alert_stmt)).one()

        active_holds = int(
            (await session.execute(select(func.count(HoldRecord.id)).where(HoldRecord.status == "HELD"))).scalar() or 0
        )
        pending_approvals = int(
            (
                await session.execute(
                    select(func.count(ApprovalRequest.id)).where(ApprovalRequest.status == "PENDING")
                )
            ).scalar()
            or 0
        )

        wh_rows = (
            await session.execute(
                select(WebhookDelivery.status, func.count(WebhookDelivery.id)).group_by(WebhookDelivery.status)
            )
        ).all()
        wh_counts = {status: int(cnt) for status, cnt in wh_rows}
        wh_total = sum(wh_counts.values())
        wh_delivered = wh_counts.get("DELIVERED", 0)

        credit_summary = get_credit_engine().summary_payload["portfolio"]
        cached_kpis = {
            "processed_volume_cents": int(vol_cents),
            "fee_revenue_cents": int(fee_cents),
            "posted_transfers_count": int(txn_count),
            "open_fraud_alerts": int(open_alerts),
            "fraud_exposure_cents": int(fraud_exposure),
            "portfolio_expected_loss_usd": credit_summary["total_expected_loss_usd"],
            "portfolio_ead_usd": credit_summary["total_ead_usd"],
            "expected_loss_rate_bps": credit_summary["expected_loss_rate_bps"],
            "webhook_delivery_rate_pct": round((wh_delivered / wh_total * 100.0), 1) if wh_total else 100.0,
            "webhook_dlq_count": wh_counts.get("DLQ", 0),
            "active_holds_count": active_holds,
            "pending_approvals_count": pending_approvals,
        }
        _overview_db_cache = {"kpis": cached_kpis, "trial_balance": tb}
        _overview_db_cache_ver = ver

    rl_status = await rate_limiter.status(
        _client_key(request, "transfers"),
        settings.rate_limit_requests,
        settings.rate_limit_window_sec,
    )
    q_depth = await event_queue.depth()

    return {
        "kpis": cached_kpis,
        "trial_balance": tb,
        "rate_limit": rl_status,
        "queue": q_depth,
        "engine_mode": settings.engine_mode,
        "db_dialect": settings.db_dialect_label,
        "fx_usd_idr": settings.fx_usd_idr,
    }


@router.get("/accounts")
async def list_accounts(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    rows = (await session.execute(select(Account).order_by(Account.category.asc(), Account.id.asc()))).scalars().all()
    return {
        "accounts": [
            {
                "id": a.id,
                "name": a.name,
                "account_type": a.account_type,
                "category": a.category,
                "currency": a.currency,
                "balance_cents": int(a.balance_cents),
                "allow_negative": a.allow_negative,
                "device_fingerprint": a.device_fingerprint,
                "ip_subnet": a.ip_subnet,
                "country": a.country,
                "risk_tier": a.risk_tier,
                "is_frozen": bool(getattr(a, "is_frozen", False)),
                "frozen_reason": getattr(a, "frozen_reason", "") or "",
            }
            for a in rows
        ]
    }


@router.get("/ledger/entries")
async def list_journal_entries(
    limit: int = Query(default=35, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    entry_type: str | None = Query(default=None),
    q: str | None = Query(default=None, max_length=64),
    account_id: str | None = Query(default=None, max_length=48),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    base_q = select(JournalEntry).options(selectinload(JournalEntry.lines))
    count_q = select(func.count(JournalEntry.id))
    if entry_type and entry_type != "ALL":
        base_q = base_q.where(JournalEntry.entry_type == entry_type)
        count_q = count_q.where(JournalEntry.entry_type == entry_type)
    if account_id:
        cond = or_(
            JournalEntry.source_account_id == account_id,
            JournalEntry.destination_account_id == account_id,
        )
        base_q = base_q.where(cond)
        count_q = count_q.where(cond)
    if q and q.strip():
        like = f"%{q.strip()}%"
        cond_q = or_(
            JournalEntry.reference.ilike(like),
            JournalEntry.description.ilike(like),
            JournalEntry.source_account_id.ilike(like),
            JournalEntry.destination_account_id.ilike(like),
        )
        base_q = base_q.where(cond_q)
        count_q = count_q.where(cond_q)

    total = int((await session.execute(count_q)).scalar() or 0)
    entries = (
        await session.execute(base_q.order_by(desc(JournalEntry.created_at), desc(JournalEntry.id)).offset(offset).limit(limit))
    ).scalars().all()

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "entries": [
            {
                "id": e.id,
                "reference": e.reference,
                "entry_type": e.entry_type,
                "status": e.status,
                "idempotency_key": e.idempotency_key,
                "description": e.description,
                "source_account_id": e.source_account_id,
                "destination_account_id": e.destination_account_id,
                "total_amount_cents": int(e.total_amount_cents),
                "fee_cents": int(e.fee_cents),
                "fraud_score": e.fraud_score,
                "fraud_flag": e.fraud_flag,
                "created_at": e.created_at.isoformat() if e.created_at else "",
                "lines": [
                    {
                        "id": l.id,
                        "account_id": l.account_id,
                        "direction": l.direction,
                        "amount_cents": int(l.amount_cents),
                        "balance_after_cents": int(l.balance_after_cents),
                    }
                    for l in e.lines
                ],
            }
            for e in entries
        ],
    }


@router.get("/ledger/trial-balance")
async def get_trial_balance(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    return await verify_trial_balance(session)


@router.post("/transfers")
async def create_transfer(
    payload: TransferRequest,
    request: Request,
    response: Response,
    idempotency_key_header: str | None = Header(default=None, alias="Idempotency-Key"),
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> Response:
    settings = get_settings()
    actor = (x_actor_role or "OPERATOR").upper().strip()
    rl = await rate_limiter.check(
        _client_key(request, "transfers"),
        limit=settings.rate_limit_requests,
        window_sec=settings.rate_limit_window_sec,
    )
    rl_headers = rl.to_headers()
    if not rl.allowed:
        return JSONResponse(
            status_code=429,
            content={
                "detail": "Rate limit exceeded on transfer endpoint. Retry after window resets.",
                "rate_limit": {"limit": rl.limit, "remaining": 0, "retry_after_sec": rl.retry_after_sec},
            },
            headers=rl_headers,
        )

    idem_key = idempotency_key_header or payload.idempotency_key

    # Closed-loop pre-posting risk gate (skips idempotent replay checks so replays return cached 200)
    if payload.enforce_risk_gate and payload.entry_type in {"TRANSFER", "SETTLEMENT"}:
        from app.db.models import IdempotencyRecord

        is_existing_idem = bool(idem_key and await session.get(IdempotencyRecord, idem_key))
        if not is_existing_idem:
            risk = await assess_pre_posting_risk(
                session=session,
                source_account_id=payload.source_account_id,
                destination_account_id=payload.destination_account_id,
                amount_cents=payload.amount_cents,
                fee_cents=payload.fee_cents,
                entry_type=payload.entry_type,
            )
            if risk["requires_hold"]:
                hold = await place_hold(
                    session=session,
                    source_account_id=payload.source_account_id,
                    destination_account_id=payload.destination_account_id,
                    amount_cents=payload.amount_cents,
                    fee_cents=payload.fee_cents,
                    description=payload.description,
                    risk_score=risk["risk_score"],
                    reason="; ".join(risk["reasons"]) or "High risk score escrow hold",
                    actor_role=actor,
                    idempotency_key=idem_key,
                )
                await record_audit_event(
                    session,
                    actor,
                    "TRANSFER_HELD",
                    "HOLD",
                    hold["hold_id"],
                    {"risk_score": risk["risk_score"], "reasons": risk["reasons"]},
                )
                live_broker.publish("hold.created", {"hold_id": hold["hold_id"], "risk_score": risk["risk_score"]})
                return JSONResponse(status_code=202, content=hold, headers=rl_headers)

            if risk["requires_approval"] and actor != "APPROVER":
                req_id = f"APR-{uuid.uuid4().hex[:8].upper()}"
                apr = ApprovalRequest(
                    id=req_id,
                    request_type="TRANSFER",
                    summary=f"{payload.source_account_id} → {payload.destination_account_id} (${payload.amount_cents/100:,.2f})",
                    payload_json=json.dumps(payload.model_dump()),
                    amount_cents=payload.amount_cents,
                    maker_role=actor,
                    status="PENDING",
                    reason=f"Exceeds maker-checker limit (${risk['maker_checker_cents']/100:,.0f})",
                    created_at=datetime.now(timezone.utc),
                )
                session.add(apr)
                await session.commit()
                invalidate_read_caches()
                await record_audit_event(
                    session, actor, "APPROVAL_REQUESTED", "APPROVAL", req_id, {"amount_cents": payload.amount_cents}
                )
                live_broker.publish("approval.updated", {"id": req_id, "status": "PENDING"})
                return JSONResponse(
                    status_code=202,
                    content={
                        "status": "PENDING_APPROVAL",
                        "approval_id": req_id,
                        "maker_role": actor,
                        "amount_cents": payload.amount_cents,
                        "reason": apr.reason,
                    },
                    headers=rl_headers,
                )

    result = await post_transfer(
        session=session,
        source_account_id=payload.source_account_id,
        destination_account_id=payload.destination_account_id,
        amount_cents=payload.amount_cents,
        fee_cents=payload.fee_cents,
        idempotency_key=idem_key,
        description=payload.description,
        entry_type=payload.entry_type,
    )

    if not result.idempotent_replay:
        live_broker.publish(
            "transfer.posted",
            {
                "journal_entry_id": result.journal_entry_id,
                "reference": result.reference,
                "amount_cents": result.amount_cents,
            },
        )
        # Enqueue webhook event for clean non-simulation transfers
        if payload.entry_type in {"TRANSFER", "SETTLEMENT"} and payload.amount_cents >= 100_00:
            await dispatch_event(
                session=session,
                event_type="transfer.posted",
                event_data={
                    "journal_entry_id": result.journal_entry_id,
                    "reference": result.reference,
                    "source": result.source_account_id,
                    "destination": result.destination_account_id,
                    "amount_cents": result.amount_cents,
                    "fee_cents": result.fee_cents,
                },
                endpoint_id="EP-MERCHANT-OK",
                process_immediately=True,
            )

    status_code = 200 if result.idempotent_replay else 201
    return JSONResponse(status_code=status_code, content=result.to_dict(), headers=rl_headers)


@router.get("/fraud/graph")
async def get_fraud_graph(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    # Strictly read-only GET (no DELETE+INSERT side effects)
    return await analyze_fraud_graph(session, persist_alerts=False)


@router.post("/fraud/rescan")
async def rescan_fraud_graph(request: Request, session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    await _enforce_rate_limit(request, "fraud_sim", limit=20, window_sec=60)
    invalidate_read_caches()
    return await analyze_fraud_graph(session, persist_alerts=True)


@router.post("/fraud/simulate-ring")
async def simulate_fraud_ring(request: Request, session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    """Inject a fresh 3-hop circular transfer loop via the real ACID ledger and re-scan the graph."""
    await _enforce_rate_limit(request, "fraud_sim", limit=15, window_sec=60)
    tag = uuid.uuid4().hex[:6].upper()
    legs = [
        ("ACC-MULE-A", "ACC-MULE-B", 2_500_00),
        ("ACC-MULE-B", "ACC-MULE-C", 2_450_00),
        ("ACC-MULE-C", "ACC-MULE-A", 2_400_00),
    ]
    posted = []
    for idx, (src, dst, amt) in enumerate(legs):
        # Top-up from treasury if shell wallet happens to be low after repeated simulations
        acc = await session.get(Account, src)
        if acc and acc.balance_cents < amt + 50_00:
            await post_transfer(
                session=session,
                source_account_id="ACC-TREASURY",
                destination_account_id=src,
                amount_cents=10_000_00,
                fee_cents=0,
                idempotency_key=f"SIM-TOPUP-{tag}-{idx}",
                description="Simulation liquidity top-up",
                entry_type="FUNDING",
            )
        res = await post_transfer(
            session=session,
            source_account_id=src,
            destination_account_id=dst,
            amount_cents=amt,
            fee_cents=25_00,
            idempotency_key=f"SIM-RING-{tag}-{idx}",
            description=f"Simulated laundering loop {tag} leg {idx + 1}/3",
            entry_type="FRAUD_SIM",
            fraud_score=91.5,
            fraud_flag=True,
        )
        posted.append(res.to_dict())

    graph = await analyze_fraud_graph(session, persist_alerts=True)
    return {"injected_transfers": posted, "graph": graph}


@router.get("/credit/summary")
async def get_credit_summary(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    global _credit_summary_cache_ver, _credit_summary_cache
    ver = get_read_cache_version()
    if _credit_summary_cache is not None and _credit_summary_cache_ver == ver:
        return _credit_summary_cache

    engine = get_credit_engine()
    rows = (
        await session.execute(
            select(BorrowerLoan).order_by(desc(BorrowerLoan.expected_loss_usd)).limit(25)
        )
    ).scalars().all()
    payload = {
        **engine.summary_payload,
        "top_borrowers": [
            {
                "id": b.id,
                "borrower_code": b.borrower_code,
                "segment": b.segment,
                "country": b.country,
                "cohort": b.cohort,
                "loan_amount_usd": b.loan_amount_usd,
                "dti_ratio": b.dti_ratio,
                "credit_utilization": b.credit_utilization,
                "delinquencies_24m": b.delinquencies_24m,
                "pd_pct": round(b.pd_score * 100.0, 2),
                "lgd_pct": round(b.lgd_rate * 100.0, 1),
                "ead_usd": b.ead_usd,
                "expected_loss_usd": b.expected_loss_usd,
                "risk_grade": b.risk_grade,
                "defaulted": b.defaulted,
            }
            for b in rows
        ],
    }
    _credit_summary_cache = payload
    _credit_summary_cache_ver = ver
    return payload


@router.post("/credit/score")
async def score_borrower(payload: CreditScoreRequest, request: Request) -> dict[str, Any]:
    await _enforce_rate_limit(request, "credit_score", limit=60, window_sec=60)
    engine = get_credit_engine()
    return engine.score_single(
        segment=payload.segment,
        annual_income_usd=payload.annual_income_usd,
        loan_amount_usd=payload.loan_amount_usd,
        dti_ratio=payload.dti_ratio,
        credit_utilization=payload.credit_utilization,
        credit_history_months=payload.credit_history_months,
        delinquencies_24m=payload.delinquencies_24m,
        chargeback_rate_bps=payload.chargeback_rate_bps,
    )


@router.get("/webhooks/endpoints")
async def list_webhook_endpoints(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    eps = (await session.execute(select(WebhookEndpoint).order_by(WebhookEndpoint.id.asc()))).scalars().all()
    return {
        "endpoints": [
            {
                "id": ep.id,
                "name": ep.name,
                "url": ep.url,
                "secret_preview": f"{ep.secret[:10]}...{ep.secret[-4:]}",
                "is_active": ep.is_active,
                "simulated_mode": ep.simulated_mode,
            }
            for ep in eps
        ]
    }


@router.patch("/webhooks/endpoints/{endpoint_id}")
async def update_webhook_endpoint(
    endpoint_id: str,
    payload: WebhookEndpointUpdateRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await _enforce_rate_limit(request, "webhooks_mut", limit=30, window_sec=60)
    ep = await session.get(WebhookEndpoint, endpoint_id)
    if ep is None:
        raise HTTPException(status_code=404, detail="Webhook endpoint not found.")
    ep.simulated_mode = payload.simulated_mode
    if payload.is_active is not None:
        ep.is_active = payload.is_active
    await session.commit()
    return {
        "id": ep.id,
        "name": ep.name,
        "simulated_mode": ep.simulated_mode,
        "is_active": ep.is_active,
    }


@router.get("/webhooks/deliveries")
async def list_webhook_deliveries(
    limit: int = Query(default=30, ge=1, le=100),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = (
        await session.execute(
            select(WebhookDelivery).order_by(desc(WebhookDelivery.created_at)).limit(limit)
        )
    ).scalars().all()
    eps = {e.id: e.name for e in (await session.execute(select(WebhookEndpoint))).scalars().all()}
    return {
        "deliveries": [
            {
                "id": d.id,
                "endpoint_id": d.endpoint_id,
                "endpoint_name": eps.get(d.endpoint_id, d.endpoint_id),
                "event_type": d.event_type,
                "payload_json": d.payload_json,
                "signature_header": d.signature_header,
                "status": d.status,
                "attempts": d.attempts,
                "max_attempts": d.max_attempts,
                "last_http_status": d.last_http_status,
                "last_error": d.last_error,
                "created_at": d.created_at.isoformat() if d.created_at else "",
                "updated_at": d.updated_at.isoformat() if d.updated_at else "",
            }
            for d in rows
        ],
        "queue": await event_queue.depth(),
    }


@router.post("/webhooks/dispatch")
async def manual_dispatch_webhook(
    payload: WebhookDispatchRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await _enforce_rate_limit(request, "webhooks_mut", limit=30, window_sec=60)
    deliveries = await dispatch_event(
        session=session,
        event_type=payload.event_type,
        event_data={
            "message": payload.message,
            "dispatched_at": datetime.now(timezone.utc).isoformat(),
            "sample_amount_cents": 125_000,
        },
        endpoint_id=payload.endpoint_id,
        process_immediately=not payload.async_mode,
    )
    invalidate_read_caches()
    return {
        "dispatched_count": len(deliveries),
        "deliveries": [
            {
                "id": d.id,
                "endpoint_id": d.endpoint_id,
                "status": d.status,
                "attempts": d.attempts,
                "last_http_status": d.last_http_status,
            }
            for d in deliveries
        ],
    }


@router.post("/webhooks/deliveries/{delivery_id}/replay")
async def replay_webhook_delivery(
    delivery_id: str,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await _enforce_rate_limit(request, "webhooks_mut", limit=30, window_sec=60)
    updated = await replay_delivery(session, delivery_id)
    if updated is None:
        raise HTTPException(status_code=404, detail="Webhook delivery not found.")
    invalidate_read_caches()
    return {
        "id": updated.id,
        "status": updated.status,
        "attempts": updated.attempts,
        "last_http_status": updated.last_http_status,
        "last_error": updated.last_error,
        "signature_header": updated.signature_header,
    }


@router.post("/webhooks/verify-signature")
async def verify_webhook_signature_route(
    payload: WebhookVerifyRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    await _enforce_rate_limit(request, "webhooks_verify", limit=60, window_sec=60)
    ep = await session.get(WebhookEndpoint, payload.endpoint_id)
    if ep is None:
        raise HTTPException(status_code=404, detail="Webhook endpoint not found.")
    return verify_signature(
        payload.payload_json,
        payload.signature_header,
        ep.secret,
        tolerance_sec=0 if payload.allow_stale else 300,
    )


@router.post("/rate-limit/probe")
async def rate_limit_probe(request: Request) -> Response:
    settings = get_settings()
    rl = await rate_limiter.check(
        _client_key(request, "probe"),
        limit=settings.probe_rate_limit_requests,
        window_sec=settings.probe_rate_limit_window_sec,
    )
    headers = rl.to_headers()
    if not rl.allowed:
        return JSONResponse(
            status_code=429,
            content={
                "allowed": False,
                "status_code": 429,
                "limit": rl.limit,
                "remaining": 0,
                "retry_after_sec": rl.retry_after_sec,
                "backend": rl.backend,
            },
            headers=headers,
        )
    return JSONResponse(
        status_code=200,
        content={
            "allowed": True,
            "status_code": 200,
            "limit": rl.limit,
            "remaining": rl.remaining,
            "window_sec": settings.probe_rate_limit_window_sec,
            "backend": rl.backend,
        },
        headers=headers,
    )


ALLOWED_GOLD_MARTS: dict[str, str] = {
    "ledger_transactions": "gold_ledger_transactions.csv",
    "credit_portfolio_risk": "gold_credit_portfolio_risk.csv",
    "fraud_alerts": "gold_fraud_alerts.csv",
}


@router.get("/exports/{mart}.csv")
async def export_gold_mart(mart: str, session: AsyncSession = Depends(get_db)) -> StreamingResponse:
    filename = ALLOWED_GOLD_MARTS.get(mart)
    if filename is None:
        raise HTTPException(status_code=404, detail="Unknown Gold mart.")

    buf = io.StringIO()
    writer = csv.writer(buf)

    if mart == "ledger_transactions":
        writer.writerow(
            [
                "journal_entry_id",
                "reference",
                "entry_type",
                "status",
                "source_account_id",
                "destination_account_id",
                "amount_usd",
                "fee_usd",
                "fraud_score",
                "fraud_flag",
                "created_at",
            ]
        )
        entries = (
            await session.execute(select(JournalEntry).order_by(desc(JournalEntry.created_at)))
        ).scalars().all()
        for e in entries:
            writer.writerow(
                [
                    csv_safe_cell(e.id),
                    csv_safe_cell(e.reference),
                    csv_safe_cell(e.entry_type),
                    csv_safe_cell(e.status),
                    csv_safe_cell(e.source_account_id or ""),
                    csv_safe_cell(e.destination_account_id or ""),
                    f"{e.total_amount_cents / 100:.2f}",
                    f"{e.fee_cents / 100:.2f}",
                    e.fraud_score,
                    e.fraud_flag,
                    e.created_at.isoformat() if e.created_at else "",
                ]
            )
    elif mart == "credit_portfolio_risk":
        loans = (
            await session.execute(select(BorrowerLoan).order_by(desc(BorrowerLoan.expected_loss_usd)))
        ).scalars().all()
        writer.writerow(
            [
                "borrower_code",
                "segment",
                "country",
                "cohort",
                "annual_income_usd",
                "loan_amount_usd",
                "dti_ratio",
                "credit_utilization",
                "delinquencies_24m",
                "pd_score",
                "lgd_rate",
                "ead_usd",
                "expected_loss_usd",
                "risk_grade",
                "defaulted",
            ]
        )
        for r in loans:
            writer.writerow(
                [
                    csv_safe_cell(r.borrower_code),
                    csv_safe_cell(r.segment),
                    csv_safe_cell(r.country),
                    csv_safe_cell(r.cohort),
                    f"{r.annual_income_usd:.2f}",
                    f"{r.loan_amount_usd:.2f}",
                    f"{r.dti_ratio:.4f}",
                    f"{r.credit_utilization:.4f}",
                    int(r.delinquencies_24m),
                    f"{r.pd_score:.5f}",
                    f"{r.lgd_rate:.4f}",
                    f"{r.ead_usd:.2f}",
                    f"{r.expected_loss_usd:.2f}",
                    csv_safe_cell(r.risk_grade),
                    int(bool(r.defaulted)),
                ]
            )
    elif mart == "fraud_alerts":
        writer.writerow(
            [
                "alert_id",
                "pattern_type",
                "severity",
                "risk_score",
                "involved_accounts",
                "total_exposure_usd",
                "status",
                "evidence_summary",
                "detected_at",
            ]
        )
        alerts = (await session.execute(select(FraudAlert).order_by(desc(FraudAlert.risk_score)))).scalars().all()
        for a in alerts:
            accts = " | ".join(json.loads(a.involved_accounts_json))
            writer.writerow(
                [
                    csv_safe_cell(a.id),
                    csv_safe_cell(a.pattern_type),
                    csv_safe_cell(a.severity),
                    a.risk_score,
                    csv_safe_cell(accts),
                    f"{a.total_exposure_cents / 100:.2f}",
                    csv_safe_cell(a.status),
                    csv_safe_cell(a.evidence_summary),
                    a.detected_at.isoformat() if a.detected_at else "",
                ]
            )

    buf.seek(0)
    return StreamingResponse(
        iter([buf.getvalue()]),
        media_type="text/csv; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "X-Content-Type-Options": "nosniff",
        },
    )
