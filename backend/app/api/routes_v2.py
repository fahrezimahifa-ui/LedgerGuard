"""LedgerGuard v2 operational routes: Escrow Holds, Fraud Cases/Rules/SAR, Accounts/Reconciliation,
Credit Origination/Policy Stress, Endpoint CRUD, Maker-Checker Approvals, Audit Log & SSE Stream."""

from __future__ import annotations

import csv
import io
import json
import secrets
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import desc, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import live_broker
from app.core.ledger import (
    TREASURY_ACCOUNT_ID,
    get_fraud_rules,
    invalidate_read_caches,
    post_transfer,
    record_audit_event,
    release_hold,
    reverse_hold,
)
from app.core.webhooks import _validate_outbound_webhook_url
from app.db.base import get_db
from app.db.models import (
    Account,
    ApprovalRequest,
    AuditEvent,
    BorrowerLoan,
    FraudAlert,
    HoldRecord,
    JournalEntry,
    LedgerLine,
    WebhookEndpoint,
)
from app.risk.credit_pd import get_credit_engine
from app.risk.fraud_graph import analyze_fraud_graph, build_sar_report
from app.schemas.api import (
    AccountCreateRequest,
    AccountFreezeRequest,
    ApprovalActionRequest,
    CreditOriginateRequest,
    FraudCaseUpdateRequest,
    FraudRuleUpdateRequest,
    HoldResolveRequest,
    PolicySimulateRequest,
    ReconcileCsvRequest,
    WebhookEndpointCreateRequest,
)

router_v2 = APIRouter(prefix="/api")

VALID_ROLES = {"OPERATOR", "RISK_ANALYST", "APPROVER", "AUDITOR"}


def _actor_role(x_actor_role: str | None) -> str:
    role = (x_actor_role or "OPERATOR").upper().strip()
    return role if role in VALID_ROLES else "OPERATOR"


def _require_roles(actor: str, allowed: set[str], action_label: str) -> None:
    if actor not in allowed:
        raise HTTPException(
            status_code=403,
            detail=f"Role '{actor}' cannot {action_label}. Required: {', '.join(sorted(allowed))}.",
        )


# ---------------------------------------------------------------------------
# 1. Real-Time SSE Stream
# ---------------------------------------------------------------------------
@router_v2.get("/stream")
async def stream_live_events() -> StreamingResponse:
    return StreamingResponse(
        live_broker.stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


# ---------------------------------------------------------------------------
# 2. 2-Phase ACC-ESCROW Holds
# ---------------------------------------------------------------------------
@router_v2.get("/holds")
async def list_holds(
    status: str | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    q = select(HoldRecord).order_by(desc(HoldRecord.created_at)).limit(100)
    if status and status != "ALL":
        q = q.where(HoldRecord.status == status)
    rows = (await session.execute(q)).scalars().all()
    return {
        "holds": [
            {
                "id": h.id,
                "hold_entry_id": h.hold_entry_id,
                "settlement_entry_id": h.settlement_entry_id,
                "source_account_id": h.source_account_id,
                "destination_account_id": h.destination_account_id,
                "amount_cents": int(h.amount_cents),
                "fee_cents": int(h.fee_cents),
                "description": h.description,
                "risk_score": h.risk_score,
                "reason": h.reason,
                "status": h.status,
                "created_by_role": h.created_by_role,
                "resolved_by_role": h.resolved_by_role,
                "resolution_note": h.resolution_note,
                "created_at": h.created_at.isoformat() if h.created_at else "",
                "resolved_at": h.resolved_at.isoformat() if h.resolved_at else None,
            }
            for h in rows
        ]
    }


@router_v2.post("/holds/{hold_id}/release")
async def api_release_hold(
    hold_id: str,
    payload: HoldResolveRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"RISK_ANALYST", "APPROVER"}, "release escrow holds")
    res = await release_hold(session, hold_id, actor_role=actor, note=payload.note)
    invalidate_read_caches()
    await record_audit_event(session, actor, "HOLD_RELEASED", "HOLD", hold_id, {"note": payload.note})
    live_broker.publish("hold.resolved", {"hold_id": hold_id, "status": "RELEASED"})
    return res


@router_v2.post("/holds/{hold_id}/reverse")
async def api_reverse_hold(
    hold_id: str,
    payload: HoldResolveRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"RISK_ANALYST", "APPROVER"}, "reverse escrow holds")
    res = await reverse_hold(session, hold_id, actor_role=actor, note=payload.note)
    invalidate_read_caches()
    await record_audit_event(session, actor, "HOLD_REVERSED", "HOLD", hold_id, {"note": payload.note})
    live_broker.publish("hold.resolved", {"hold_id": hold_id, "status": "REVERSED"})
    return res


# ---------------------------------------------------------------------------
# 3. Accounts Directory, Statement, Create & Freeze/Unfreeze
# ---------------------------------------------------------------------------
@router_v2.post("/accounts")
async def create_account(
    payload: AccountCreateRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"OPERATOR", "APPROVER"}, "create accounts")
    acc_id = payload.id.upper()
    existing = await session.get(Account, acc_id)
    if existing is not None:
        raise HTTPException(status_code=409, detail=f"Account '{acc_id}' already exists.")

    now = datetime.now(timezone.utc)
    acc = Account(
        id=acc_id,
        name=payload.name.strip(),
        account_type="LIABILITY",
        category=payload.category,
        currency="USD",
        balance_cents=0,
        allow_negative=False,
        device_fingerprint=payload.device_fingerprint.strip() or "DEV-CLEAN-NEW",
        ip_subnet=payload.ip_subnet.strip() or "103.21.40.0/24",
        country=payload.country,
        risk_tier="LOW",
        is_frozen=False,
        frozen_reason="",
        created_at=now,
    )
    session.add(acc)
    await session.commit()

    if payload.initial_balance_cents > 0:
        await post_transfer(
            session=session,
            source_account_id=TREASURY_ACCOUNT_ID,
            destination_account_id=acc_id,
            amount_cents=payload.initial_balance_cents,
            fee_cents=0,
            idempotency_key=f"INIT-FUND-{acc_id}",
            description=f"Initial capitalization for {acc_id}",
            entry_type="FUNDING",
        )
    await session.refresh(acc)
    invalidate_read_caches()
    await record_audit_event(
        session,
        actor,
        "ACCOUNT_CREATED",
        "ACCOUNT",
        acc_id,
        {"category": payload.category, "initial_balance_cents": payload.initial_balance_cents},
    )
    live_broker.publish("account.created", {"account_id": acc_id})
    return {
        "id": acc.id,
        "name": acc.name,
        "category": acc.category,
        "country": acc.country,
        "balance_cents": int(acc.balance_cents),
        "is_frozen": False,
    }


@router_v2.get("/accounts/{account_id}/statement")
async def get_account_statement(
    account_id: str,
    limit: int = Query(default=40, ge=1, le=200),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    acc = await session.get(Account, account_id)
    if acc is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    lines = (
        await session.execute(
            select(LedgerLine)
            .where(LedgerLine.account_id == account_id)
            .order_by(desc(LedgerLine.created_at), desc(LedgerLine.id))
            .limit(limit)
        )
    ).scalars().all()
    return {
        "account": {
            "id": acc.id,
            "name": acc.name,
            "account_type": acc.account_type,
            "category": acc.category,
            "country": acc.country,
            "balance_cents": int(acc.balance_cents),
            "risk_tier": acc.risk_tier,
            "is_frozen": bool(getattr(acc, "is_frozen", False)),
            "frozen_reason": getattr(acc, "frozen_reason", "") or "",
            "device_fingerprint": acc.device_fingerprint,
            "ip_subnet": acc.ip_subnet,
        },
        "lines": [
            {
                "id": l.id,
                "journal_entry_id": l.journal_entry_id,
                "direction": l.direction,
                "amount_cents": int(l.amount_cents),
                "balance_after_cents": int(l.balance_after_cents),
                "created_at": l.created_at.isoformat() if l.created_at else "",
            }
            for l in lines
        ],
    }


@router_v2.post("/accounts/{account_id}/freeze")
async def freeze_account(
    account_id: str,
    payload: AccountFreezeRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"RISK_ANALYST", "APPROVER"}, "freeze accounts")
    acc = await session.get(Account, account_id)
    if acc is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    if acc.category == "SYSTEM":
        raise HTTPException(status_code=400, detail="System GL accounts cannot be frozen.")
    acc.is_frozen = True
    acc.frozen_reason = payload.reason
    await session.commit()
    invalidate_read_caches()
    await record_audit_event(session, actor, "ACCOUNT_FROZEN", "ACCOUNT", account_id, {"reason": payload.reason})
    live_broker.publish("account.frozen", {"account_id": account_id, "is_frozen": True})
    return {"account_id": account_id, "is_frozen": True, "frozen_reason": payload.reason}


@router_v2.post("/accounts/{account_id}/unfreeze")
async def unfreeze_account(
    account_id: str,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"APPROVER", "RISK_ANALYST"}, "unfreeze accounts")
    acc = await session.get(Account, account_id)
    if acc is None:
        raise HTTPException(status_code=404, detail="Account not found.")
    acc.is_frozen = False
    acc.frozen_reason = ""
    await session.commit()
    invalidate_read_caches()
    await record_audit_event(session, actor, "ACCOUNT_UNFROZEN", "ACCOUNT", account_id, {})
    live_broker.publish("account.frozen", {"account_id": account_id, "is_frozen": False})
    return {"account_id": account_id, "is_frozen": False}


# ---------------------------------------------------------------------------
# 4. Actionable Fraud Cases, Tunable Rules & SAR Export
# ---------------------------------------------------------------------------
@router_v2.patch("/fraud/cases/{alert_id}")
async def update_fraud_case(
    alert_id: str,
    payload: FraudCaseUpdateRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"RISK_ANALYST", "APPROVER"}, "triage fraud cases")
    alert = await session.get(FraudAlert, alert_id)
    if alert is None:
        # Ensure graph alerts are persisted first if missing
        await analyze_fraud_graph(session, persist_alerts=True)
        alert = await session.get(FraudAlert, alert_id)
    if alert is None:
        raise HTTPException(status_code=404, detail="Fraud alert not found.")

    alert.status = payload.status
    alert.notes = payload.notes
    alert.updated_at = datetime.now(timezone.utc)
    await session.commit()
    invalidate_read_caches()
    await record_audit_event(
        session,
        actor,
        "FRAUD_CASE_UPDATED",
        "FRAUD_ALERT",
        alert_id,
        {"status": payload.status, "notes": payload.notes},
    )
    live_broker.publish("fraud.case_updated", {"alert_id": alert_id, "status": payload.status})
    return {"id": alert.id, "status": alert.status, "notes": alert.notes}


@router_v2.get("/fraud/cases/{alert_id}/sar")
async def export_sar_report(
    alert_id: str,
    fmt: str = Query(default="json", pattern="^(json|md)$"),
    session: AsyncSession = Depends(get_db),
) -> Any:
    report = await build_sar_report(session, alert_id)
    if report is None:
        raise HTTPException(status_code=404, detail="Fraud alert not found.")
    if fmt == "md":
        return StreamingResponse(
            iter([report["markdown"]]),
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="SAR-{alert_id}.md"'},
        )
    return report


@router_v2.get("/fraud/rules")
async def api_get_fraud_rules(session: AsyncSession = Depends(get_db)) -> dict[str, Any]:
    r = await get_fraud_rules(session)
    return {
        "smurf_min_cents": int(r.smurf_min_cents),
        "smurf_max_cents": int(r.smurf_max_cents),
        "smurf_min_count": int(r.smurf_min_count),
        "cycle_min_len": int(r.cycle_min_len),
        "cycle_max_len": int(r.cycle_max_len),
        "mule_min_shared": int(r.mule_min_shared),
        "auto_hold_score": float(r.auto_hold_score),
        "maker_checker_cents": int(r.maker_checker_cents),
    }


@router_v2.put("/fraud/rules")
async def api_update_fraud_rules(
    payload: FraudRuleUpdateRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"RISK_ANALYST", "APPROVER"}, "update fraud detection rules")
    if payload.smurf_min_cents >= payload.smurf_max_cents:
        raise HTTPException(status_code=422, detail="Structuring min amount must be less than max amount.")
    if payload.cycle_min_len > payload.cycle_max_len:
        raise HTTPException(status_code=422, detail="Cycle min length must not exceed max length.")

    r = await get_fraud_rules(session)
    r.smurf_min_cents = payload.smurf_min_cents
    r.smurf_max_cents = payload.smurf_max_cents
    r.smurf_min_count = payload.smurf_min_count
    r.cycle_min_len = payload.cycle_min_len
    r.cycle_max_len = payload.cycle_max_len
    r.mule_min_shared = payload.mule_min_shared
    r.auto_hold_score = payload.auto_hold_score
    r.maker_checker_cents = payload.maker_checker_cents
    r.updated_at = datetime.now(timezone.utc)
    await session.commit()
    invalidate_read_caches()

    await record_audit_event(session, actor, "FRAUD_RULES_UPDATED", "RULES", "default", payload.model_dump())
    graph = await analyze_fraud_graph(session, persist_alerts=True)
    live_broker.publish("fraud.rules_updated", {"open_alerts": graph["summary"]["open_alerts_count"]})
    return {"rules": payload.model_dump(), "graph_summary": graph["summary"]}


# ---------------------------------------------------------------------------
# 5. Connected Credit Origination, Policy Stress & Borrower Search
# ---------------------------------------------------------------------------
@router_v2.post("/credit/policy-simulate")
async def api_policy_simulate(payload: PolicySimulateRequest) -> dict[str, Any]:
    return get_credit_engine().simulate_policy(
        pd_cutoff_pct=payload.pd_cutoff_pct,
        macro_pd_multiplier=payload.macro_pd_multiplier,
        macro_lgd_add_pct=payload.macro_lgd_add_pct,
    )


@router_v2.post("/credit/originate")
async def originate_loan(
    payload: CreditOriginateRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"OPERATOR", "RISK_ANALYST", "APPROVER"}, "originate loans")
    dest = await session.get(Account, payload.destination_account_id)
    if dest is None:
        raise HTTPException(status_code=404, detail=f"Target wallet '{payload.destination_account_id}' not found.")

    scored = get_credit_engine().score_single(
        segment=payload.segment,
        annual_income_usd=payload.annual_income_usd,
        loan_amount_usd=payload.loan_amount_usd,
        dti_ratio=payload.dti_ratio,
        credit_utilization=payload.credit_utilization,
        credit_history_months=payload.credit_history_months,
        delinquencies_24m=payload.delinquencies_24m,
        chargeback_rate_bps=payload.chargeback_rate_bps,
    )

    if scored["decision"] == "DECLINE":
        await record_audit_event(
            session,
            actor,
            "LOAN_DECLINED",
            "CREDIT",
            payload.destination_account_id,
            {"pd_pct": scored["pd_pct"], "grade": scored["risk_grade"]},
        )
        return {"status": "DECLINED", "scoring": scored, "message": "Underwriting policy declined high-risk facility."}

    if scored["decision"] == "MANUAL_REVIEW" and actor != "APPROVER":
        req_id = f"APR-{uuid.uuid4().hex[:8].upper()}"
        apr = ApprovalRequest(
            id=req_id,
            request_type="CREDIT_ORIGINATION",
            summary=f"{payload.segment} ${payload.loan_amount_usd:,.0f} (Grade {scored['risk_grade']}, PD {scored['pd_pct']:.1f}%) → {payload.destination_account_id}",
            payload_json=json.dumps(payload.model_dump()),
            amount_cents=int(round(payload.loan_amount_usd * 100)),
            maker_role=actor,
            status="PENDING",
            reason=f"Manual review required (PD {scored['pd_pct']:.1f}%)",
            created_at=datetime.now(timezone.utc),
        )
        session.add(apr)
        await session.commit()
        invalidate_read_caches()
        await record_audit_event(session, actor, "APPROVAL_REQUESTED", "APPROVAL", req_id, {"type": "CREDIT_ORIGINATION"})
        live_broker.publish("approval.updated", {"id": req_id, "status": "PENDING"})
        return {"status": "PENDING_APPROVAL", "approval_id": req_id, "scoring": scored}

    # Approved -> persist BorrowerLoan + post balanced double-entry disbursement from ACC-TREASURY
    loan_id = f"LN-{uuid.uuid4().hex[:6].upper()}"
    b_code = f"BRW-ORG-{uuid.uuid4().hex[:5].upper()}"
    loan = BorrowerLoan(
        id=loan_id,
        borrower_code=b_code,
        segment=payload.segment,
        country=payload.country,
        cohort="RECENT",
        annual_income_usd=payload.annual_income_usd,
        loan_amount_usd=payload.loan_amount_usd,
        dti_ratio=payload.dti_ratio,
        credit_utilization=payload.credit_utilization,
        credit_history_months=payload.credit_history_months,
        delinquencies_24m=payload.delinquencies_24m,
        chargeback_rate_bps=payload.chargeback_rate_bps,
        pd_score=scored["pd_score"],
        lgd_rate=scored["lgd_rate"],
        ead_usd=scored["ead_usd"],
        expected_loss_usd=scored["expected_loss_usd"],
        risk_grade=scored["risk_grade"],
        defaulted=False,
        created_at=datetime.now(timezone.utc),
    )
    session.add(loan)
    await session.commit()

    tx = await post_transfer(
        session=session,
        source_account_id=TREASURY_ACCOUNT_ID,
        destination_account_id=payload.destination_account_id,
        amount_cents=int(round(payload.loan_amount_usd * 100)),
        fee_cents=0,
        idempotency_key=f"LOAN-DISB-{loan_id}",
        description=f"Loan disbursement {b_code} ({payload.segment}, Grade {scored['risk_grade']})",
        entry_type="FUNDING",
    )
    await record_audit_event(
        session,
        actor,
        "LOAN_ORIGINATED",
        "LOAN",
        loan_id,
        {"borrower_code": b_code, "journal_entry_id": tx.journal_entry_id, "amount_usd": payload.loan_amount_usd},
    )
    live_broker.publish("credit.originated", {"loan_id": loan_id, "borrower_code": b_code})
    return {
        "status": "DISBURSED",
        "loan_id": loan_id,
        "borrower_code": b_code,
        "journal_entry_id": tx.journal_entry_id,
        "scoring": scored,
    }


@router_v2.get("/credit/borrowers")
async def search_borrowers(
    q: str = Query(default="", max_length=64),
    grade: str = Query(default="ALL"),
    limit: int = Query(default=25, ge=1, le=100),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    stmt = select(BorrowerLoan).order_by(desc(BorrowerLoan.expected_loss_usd))
    if grade and grade != "ALL":
        stmt = stmt.where(BorrowerLoan.risk_grade == grade)
    if q.strip():
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            or_(
                BorrowerLoan.borrower_code.ilike(like),
                BorrowerLoan.segment.ilike(like),
                BorrowerLoan.country.ilike(like),
            )
        )
    rows = (await session.execute(stmt.limit(limit))).scalars().all()
    return {
        "borrowers": [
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
        ]
    }


# ---------------------------------------------------------------------------
# 6. CSV Clearing Reconciliation
# ---------------------------------------------------------------------------
@router_v2.post("/reconciliation/csv")
async def reconcile_clearing_csv(
    payload: ReconcileCsvRequest,
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    reader = csv.DictReader(io.StringIO(payload.csv_text.strip()))
    if not reader.fieldnames:
        raise HTTPException(status_code=422, detail="CSV requires a header row: reference,amount_usd (or amount_cents).")

    norm_fields = {f.strip().lower(): f for f in reader.fieldnames}
    ref_col = norm_fields.get("reference") or norm_fields.get("ref")
    usd_col = norm_fields.get("amount_usd") or norm_fields.get("amount")
    cents_col = norm_fields.get("amount_cents")
    if not ref_col or (not usd_col and not cents_col):
        raise HTTPException(
            status_code=422,
            detail="CSV columns must include 'reference' and either 'amount_usd' or 'amount_cents'.",
        )

    bank_rows: dict[str, int] = {}
    for row in reader:
        ref = (row.get(ref_col) or "").strip()
        if not ref:
            continue
        try:
            cents = int(row[cents_col].strip()) if cents_col and row.get(cents_col) else int(round(float((row.get(usd_col or "") or "0").strip()) * 100))
        except ValueError:
            continue
        bank_rows[ref] = cents

    entries = (
        await session.execute(select(JournalEntry).where(JournalEntry.reference.in_(list(bank_rows.keys()))))
    ).scalars().all()
    ledger_map = {e.reference: int(e.total_amount_cents) for e in entries}

    matched = []
    mismatched = []
    missing_in_ledger = []
    for ref, bank_cents in bank_rows.items():
        if ref not in ledger_map:
            missing_in_ledger.append({"reference": ref, "bank_cents": bank_cents})
        elif ledger_map[ref] == bank_cents:
            matched.append({"reference": ref, "amount_cents": bank_cents})
        else:
            mismatched.append(
                {
                    "reference": ref,
                    "bank_cents": bank_cents,
                    "ledger_cents": ledger_map[ref],
                    "diff_cents": bank_cents - ledger_map[ref],
                }
            )

    return {
        "total_rows": len(bank_rows),
        "matched_count": len(matched),
        "mismatched_count": len(mismatched),
        "missing_in_ledger_count": len(missing_in_ledger),
        "matched": matched[:50],
        "mismatched": mismatched[:50],
        "missing_in_ledger": missing_in_ledger[:50],
    }


# ---------------------------------------------------------------------------
# 7. Webhook Endpoint CRUD & Secret Rotation
# ---------------------------------------------------------------------------
@router_v2.post("/webhooks/endpoints")
async def create_webhook_endpoint(
    payload: WebhookEndpointCreateRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"OPERATOR", "APPROVER"}, "create webhook endpoints")
    url = payload.url.strip()
    if not url.startswith("internal://"):
        ok, err = _validate_outbound_webhook_url(url)
        if not ok:
            raise HTTPException(status_code=422, detail=err)

    ep_id = f"EP-{uuid.uuid4().hex[:6].upper()}"
    secret = f"whsec_{secrets.token_hex(24)}"
    ep = WebhookEndpoint(
        id=ep_id,
        name=payload.name.strip(),
        url=url,
        secret=secret,
        is_active=True,
        simulated_mode=payload.simulated_mode,
        created_at=datetime.now(timezone.utc),
    )
    session.add(ep)
    await session.commit()
    await record_audit_event(session, actor, "WEBHOOK_ENDPOINT_CREATED", "WEBHOOK", ep_id, {"url": url})
    return {
        "id": ep.id,
        "name": ep.name,
        "url": ep.url,
        "secret_preview": f"{ep.secret[:10]}...{ep.secret[-4:]}",
        "is_active": ep.is_active,
        "simulated_mode": ep.simulated_mode,
    }


@router_v2.post("/webhooks/endpoints/{endpoint_id}/rotate-secret")
async def rotate_webhook_secret(
    endpoint_id: str,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"OPERATOR", "APPROVER"}, "rotate webhook secrets")
    ep = await session.get(WebhookEndpoint, endpoint_id)
    if ep is None:
        raise HTTPException(status_code=404, detail="Webhook endpoint not found.")
    ep.secret = f"whsec_{secrets.token_hex(24)}"
    await session.commit()
    await record_audit_event(session, actor, "WEBHOOK_SECRET_ROTATED", "WEBHOOK", endpoint_id, {})
    return {"id": ep.id, "secret_preview": f"{ep.secret[:10]}...{ep.secret[-4:]}"}


@router_v2.delete("/webhooks/endpoints/{endpoint_id}")
async def delete_webhook_endpoint(
    endpoint_id: str,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    actor = _actor_role(x_actor_role)
    _require_roles(actor, {"OPERATOR", "APPROVER"}, "delete webhook endpoints")
    ep = await session.get(WebhookEndpoint, endpoint_id)
    if ep is None:
        raise HTTPException(status_code=404, detail="Webhook endpoint not found.")
    if endpoint_id in {"EP-MERCHANT-OK", "EP-RISK-SINK"}:
        raise HTTPException(status_code=400, detail="Default demo sinks cannot be deleted (pause or switch mode instead).")
    await session.delete(ep)
    await session.commit()
    await record_audit_event(session, actor, "WEBHOOK_ENDPOINT_DELETED", "WEBHOOK", endpoint_id, {})
    return {"deleted": endpoint_id}


# ---------------------------------------------------------------------------
# 8. Maker-Checker Approvals & Immutable Audit Trail
# ---------------------------------------------------------------------------
@router_v2.get("/approvals")
async def list_approvals(
    status: str | None = Query(default=None),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    q = select(ApprovalRequest).order_by(desc(ApprovalRequest.created_at)).limit(50)
    if status and status != "ALL":
        q = q.where(ApprovalRequest.status == status)
    rows = (await session.execute(q)).scalars().all()
    return {
        "approvals": [
            {
                "id": a.id,
                "request_type": a.request_type,
                "summary": a.summary,
                "amount_cents": int(a.amount_cents),
                "maker_role": a.maker_role,
                "checker_role": a.checker_role,
                "status": a.status,
                "reason": a.reason,
                "result_ref": a.result_ref,
                "created_at": a.created_at.isoformat() if a.created_at else "",
                "resolved_at": a.resolved_at.isoformat() if a.resolved_at else None,
            }
            for a in rows
        ]
    }


@router_v2.post("/approvals/{approval_id}/approve")
async def approve_request(
    approval_id: str,
    payload: ApprovalActionRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    checker = _actor_role(x_actor_role)
    _require_roles(checker, {"APPROVER"}, "approve maker-checker requests")
    apr = await session.get(ApprovalRequest, approval_id)
    if apr is None:
        raise HTTPException(status_code=404, detail="Approval request not found.")
    if apr.status != "PENDING":
        raise HTTPException(status_code=409, detail=f"Request already {apr.status}.")
    if apr.maker_role == checker:
        raise HTTPException(
            status_code=403,
            detail="Separation of duties violation: maker cannot approve their own request. Switch role to APPROVER.",
        )

    data = json.loads(apr.payload_json)
    result_ref = ""
    if apr.request_type == "TRANSFER":
        res = await post_transfer(
            session=session,
            source_account_id=data["source_account_id"],
            destination_account_id=data["destination_account_id"],
            amount_cents=int(data["amount_cents"]),
            fee_cents=int(data.get("fee_cents", 0)),
            idempotency_key=f"APR-EXEC-{apr.id}",
            description=f"[APPROVED] {data.get('description', '')}".strip(),
            entry_type=data.get("entry_type", "TRANSFER"),
        )
        result_ref = res.journal_entry_id
    elif apr.request_type == "CREDIT_ORIGINATION":
        scored = get_credit_engine().score_single(
            segment=data["segment"],
            annual_income_usd=data["annual_income_usd"],
            loan_amount_usd=data["loan_amount_usd"],
            dti_ratio=data["dti_ratio"],
            credit_utilization=data["credit_utilization"],
            credit_history_months=data["credit_history_months"],
            delinquencies_24m=data["delinquencies_24m"],
            chargeback_rate_bps=data["chargeback_rate_bps"],
        )
        loan_id = f"LN-{uuid.uuid4().hex[:6].upper()}"
        b_code = f"BRW-APR-{uuid.uuid4().hex[:5].upper()}"
        session.add(
            BorrowerLoan(
                id=loan_id,
                borrower_code=b_code,
                segment=data["segment"],
                country=data.get("country", "ID"),
                cohort="RECENT",
                annual_income_usd=data["annual_income_usd"],
                loan_amount_usd=data["loan_amount_usd"],
                dti_ratio=data["dti_ratio"],
                credit_utilization=data["credit_utilization"],
                credit_history_months=data["credit_history_months"],
                delinquencies_24m=data["delinquencies_24m"],
                chargeback_rate_bps=data["chargeback_rate_bps"],
                pd_score=scored["pd_score"],
                lgd_rate=scored["lgd_rate"],
                ead_usd=scored["ead_usd"],
                expected_loss_usd=scored["expected_loss_usd"],
                risk_grade=scored["risk_grade"],
                defaulted=False,
                created_at=datetime.now(timezone.utc),
            )
        )
        await session.commit()
        tx = await post_transfer(
            session=session,
            source_account_id=TREASURY_ACCOUNT_ID,
            destination_account_id=data["destination_account_id"],
            amount_cents=int(round(data["loan_amount_usd"] * 100)),
            fee_cents=0,
            idempotency_key=f"LOAN-APR-{loan_id}",
            description=f"[APPROVED LOAN] {b_code}",
            entry_type="FUNDING",
        )
        result_ref = tx.journal_entry_id

    apr.status = "APPROVED"
    apr.checker_role = checker
    apr.reason = payload.reason or apr.reason
    apr.result_ref = result_ref
    apr.resolved_at = datetime.now(timezone.utc)
    await session.commit()
    invalidate_read_caches()
    await record_audit_event(
        session, checker, "APPROVAL_APPROVED", "APPROVAL", approval_id, {"result_ref": result_ref}
    )
    live_broker.publish("approval.updated", {"id": approval_id, "status": "APPROVED", "result_ref": result_ref})
    return {"id": apr.id, "status": "APPROVED", "result_ref": result_ref}


@router_v2.post("/approvals/{approval_id}/reject")
async def reject_request(
    approval_id: str,
    payload: ApprovalActionRequest,
    x_actor_role: str | None = Header(default=None, alias="X-Actor-Role"),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    checker = _actor_role(x_actor_role)
    _require_roles(checker, {"APPROVER"}, "reject maker-checker requests")
    apr = await session.get(ApprovalRequest, approval_id)
    if apr is None:
        raise HTTPException(status_code=404, detail="Approval request not found.")
    if apr.status != "PENDING":
        raise HTTPException(status_code=409, detail=f"Request already {apr.status}.")
    apr.status = "REJECTED"
    apr.checker_role = checker
    apr.reason = payload.reason or "Rejected by approver"
    apr.resolved_at = datetime.now(timezone.utc)
    await session.commit()
    invalidate_read_caches()
    await record_audit_event(session, checker, "APPROVAL_REJECTED", "APPROVAL", approval_id, {"reason": apr.reason})
    live_broker.publish("approval.updated", {"id": approval_id, "status": "REJECTED"})
    return {"id": apr.id, "status": "REJECTED"}


@router_v2.get("/audit-events")
async def list_audit_events(
    limit: int = Query(default=40, ge=1, le=200),
    session: AsyncSession = Depends(get_db),
) -> dict[str, Any]:
    rows = (
        await session.execute(select(AuditEvent).order_by(desc(AuditEvent.created_at), desc(AuditEvent.id)).limit(limit))
    ).scalars().all()
    return {
        "events": [
            {
                "id": e.id,
                "actor_role": e.actor_role,
                "action": e.action,
                "target_type": e.target_type,
                "target_id": e.target_id,
                "detail": json.loads(e.detail_json or "{}"),
                "created_at": e.created_at.isoformat() if e.created_at else "",
            }
            for e in rows
        ]
    }
