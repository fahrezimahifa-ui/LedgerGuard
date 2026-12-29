from __future__ import annotations

import asyncio
import hashlib
import json
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.db.models import (
    Account,
    AuditEvent,
    FraudRuleConfig,
    HoldRecord,
    IdempotencyRecord,
    JournalEntry,
    LedgerLine,
)

FEE_REVENUE_ACCOUNT_ID = "ACC-FEE-REV"
TREASURY_ACCOUNT_ID = "ACC-TREASURY"
ESCROW_ACCOUNT_ID = "ACC-ESCROW"

# Module-level lock used only when running on SQLite to serialize concurrent async writes
# cleanly without `database is locked`, while PostgreSQL relies on row-level FOR UPDATE.
_sqlite_write_lock = asyncio.Lock()

# Write-versioned cache for fast read snapshots (overview, health, fraud graph, credit summary)
_tb_cache: dict[str, Any] | None = None
_tb_cache_version: int = 0
_ledger_write_version: int = 0


def get_read_cache_version() -> int:
    return _ledger_write_version


def invalidate_trial_balance_cache() -> None:
    global _ledger_write_version, _tb_cache
    _ledger_write_version += 1
    _tb_cache = None


def invalidate_read_caches() -> None:
    invalidate_trial_balance_cache()


@dataclass
class TransferResult:
    journal_entry_id: str
    reference: str
    entry_type: str
    status: str
    idempotency_key: str | None
    idempotent_replay: bool
    source_account_id: str
    destination_account_id: str
    amount_cents: int
    fee_cents: int
    lines: list[dict[str, Any]]
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        return {
            "journal_entry_id": self.journal_entry_id,
            "reference": self.reference,
            "entry_type": self.entry_type,
            "status": self.status,
            "idempotency_key": self.idempotency_key,
            "idempotent_replay": self.idempotent_replay,
            "source_account_id": self.source_account_id,
            "destination_account_id": self.destination_account_id,
            "amount_cents": self.amount_cents,
            "fee_cents": self.fee_cents,
            "lines": self.lines,
            "created_at": self.created_at,
        }


def compute_request_hash(
    source_account_id: str,
    destination_account_id: str,
    amount_cents: int,
    fee_cents: int,
    entry_type: str,
) -> str:
    canonical = json.dumps(
        {
            "source": source_account_id,
            "destination": destination_account_id,
            "amount_cents": int(amount_cents),
            "fee_cents": int(fee_cents),
            "entry_type": entry_type,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _serialize_lines(lines: list[LedgerLine]) -> list[dict[str, Any]]:
    return [
        {
            "account_id": line.account_id,
            "direction": line.direction,
            "amount_cents": int(line.amount_cents),
            "balance_after_cents": int(line.balance_after_cents),
        }
        for line in lines
    ]


async def _execute_transfer_tx(
    session: AsyncSession,
    source_account_id: str,
    destination_account_id: str,
    amount_cents: int,
    fee_cents: int,
    idempotency_key: str | None,
    description: str,
    entry_type: str,
    created_at: datetime | None = None,
    fraud_score: float = 0.0,
    fraud_flag: bool = False,
) -> TransferResult:
    request_hash = compute_request_hash(
        source_account_id, destination_account_id, amount_cents, fee_cents, entry_type
    )

    settings = get_settings()
    if idempotency_key:
        if settings.is_postgres:
            # Serialize concurrent requests sharing the same Idempotency-Key without blocking other keys.
            lock_id = int.from_bytes(hashlib.sha256(idempotency_key.encode("utf-8")).digest()[:8], "big", signed=True)
            await session.execute(text("SELECT pg_advisory_xact_lock(:lock_id)"), {"lock_id": lock_id})
        existing = await session.get(IdempotencyRecord, idempotency_key)
        if existing is not None:
            if existing.request_hash != request_hash:
                raise HTTPException(
                    status_code=409,
                    detail="Idempotency key reused with different transfer payload.",
                )
            cached = json.loads(existing.response_body)
            cached["idempotent_replay"] = True
            return TransferResult(**cached)

    # Deadlock-free canonical lexicographical locking order
    involved_ids = {source_account_id, destination_account_id}
    if fee_cents > 0:
        involved_ids.add(FEE_REVENUE_ACCOUNT_ID)
    sorted_ids = sorted(involved_ids)

    stmt = select(Account).where(Account.id.in_(sorted_ids)).order_by(Account.id.asc())
    if settings.is_postgres:
        stmt = stmt.with_for_update()

    rows = (await session.execute(stmt)).scalars().all()
    accounts = {acc.id: acc for acc in rows}

    for acc_id in sorted_ids:
        if acc_id not in accounts:
            raise HTTPException(status_code=404, detail=f"Account '{acc_id}' not found.")

    source = accounts[source_account_id]
    dest = accounts[destination_account_id]
    total_debit = amount_cents + fee_cents

    if not source.allow_negative and source.balance_cents < total_debit:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Insufficient funds in {source.id}: available "
                f"${source.balance_cents / 100:,.2f}, required ${total_debit / 100:,.2f}."
            ),
        )

    ts = created_at or datetime.now(timezone.utc)
    entry_id = f"JE-{uuid.uuid4().hex[:12].upper()}"
    reference = f"TXN-{uuid.uuid4().hex[:8].upper()}"

    # Bank-ledger liability/wallet convention:
    # - DEBIT source reduces wallet liability balance by (amount + fee)
    # - CREDIT destination increases recipient balance by amount
    # - CREDIT ACC-FEE-REV increases fee revenue by fee
    source.balance_cents -= total_debit
    dest.balance_cents += amount_cents

    entry = JournalEntry(
        id=entry_id,
        reference=reference,
        entry_type=entry_type,
        status="POSTED",
        idempotency_key=idempotency_key,
        payload_hash=request_hash,
        description=description or f"{source.id} -> {dest.id}",
        source_account_id=source.id,
        destination_account_id=dest.id,
        total_amount_cents=amount_cents,
        fee_cents=fee_cents,
        fraud_score=fraud_score,
        fraud_flag=fraud_flag,
        created_at=ts,
    )

    lines: list[LedgerLine] = [
        LedgerLine(
            journal_entry_id=entry_id,
            account_id=source.id,
            direction="DEBIT",
            amount_cents=total_debit,
            balance_after_cents=source.balance_cents,
            created_at=ts,
        ),
        LedgerLine(
            journal_entry_id=entry_id,
            account_id=dest.id,
            direction="CREDIT",
            amount_cents=amount_cents,
            balance_after_cents=dest.balance_cents,
            created_at=ts,
        ),
    ]

    if fee_cents > 0:
        fee_acc = accounts[FEE_REVENUE_ACCOUNT_ID]
        fee_acc.balance_cents += fee_cents
        lines.append(
            LedgerLine(
                journal_entry_id=entry_id,
                account_id=fee_acc.id,
                direction="CREDIT",
                amount_cents=fee_cents,
                balance_after_cents=fee_acc.balance_cents,
                created_at=ts,
            )
        )

    # Hard mathematical double-entry conservation invariant BEFORE commit
    debit_sum = sum(l.amount_cents for l in lines if l.direction == "DEBIT")
    credit_sum = sum(l.amount_cents for l in lines if l.direction == "CREDIT")
    if debit_sum != credit_sum:
        raise RuntimeError(f"Unbalanced journal entry rejected: debits={debit_sum} credits={credit_sum}")

    session.add(entry)
    session.add_all(lines)

    result = TransferResult(
        journal_entry_id=entry_id,
        reference=reference,
        entry_type=entry_type,
        status="POSTED",
        idempotency_key=idempotency_key,
        idempotent_replay=False,
        source_account_id=source.id,
        destination_account_id=dest.id,
        amount_cents=amount_cents,
        fee_cents=fee_cents,
        lines=_serialize_lines(lines),
        created_at=ts.isoformat(),
    )

    if idempotency_key:
        session.add(
            IdempotencyRecord(
                key=idempotency_key,
                request_hash=request_hash,
                response_status=201,
                response_body=json.dumps(result.to_dict()),
                journal_entry_id=entry_id,
                created_at=ts,
            )
        )

    await session.commit()
    invalidate_trial_balance_cache()
    return result


async def post_transfer(
    session: AsyncSession,
    source_account_id: str,
    destination_account_id: str,
    amount_cents: int,
    fee_cents: int = 0,
    idempotency_key: str | None = None,
    description: str = "",
    entry_type: str = "TRANSFER",
    created_at: datetime | None = None,
    fraud_score: float = 0.0,
    fraud_flag: bool = False,
) -> TransferResult:
    if amount_cents <= 0:
        raise HTTPException(status_code=422, detail="Transfer amount must be positive.")
    if fee_cents < 0:
        raise HTTPException(status_code=422, detail="Transfer fee cannot be negative.")
    if source_account_id == destination_account_id:
        raise HTTPException(status_code=422, detail="Source and destination accounts must differ.")

    settings = get_settings()
    if settings.is_postgres:
        try:
            return await _execute_transfer_tx(
                session,
                source_account_id,
                destination_account_id,
                amount_cents,
                fee_cents,
                idempotency_key,
                description,
                entry_type,
                created_at,
                fraud_score,
                fraud_flag,
            )
        except IntegrityError:
            await session.rollback()
            if idempotency_key:
                existing = await session.get(IdempotencyRecord, idempotency_key)
                if existing is not None:
                    req_hash = compute_request_hash(
                        source_account_id, destination_account_id, amount_cents, fee_cents, entry_type
                    )
                    if existing.request_hash != req_hash:
                        raise HTTPException(
                            status_code=409,
                            detail="Idempotency key reused with different transfer payload.",
                        )
                    cached = json.loads(existing.response_body)
                    cached["idempotent_replay"] = True
                    return TransferResult(**cached)
            raise
        except Exception:
            await session.rollback()
            raise
    else:
        async with _sqlite_write_lock:
            try:
                return await _execute_transfer_tx(
                    session,
                    source_account_id,
                    destination_account_id,
                    amount_cents,
                    fee_cents,
                    idempotency_key,
                    description,
                    entry_type,
                    created_at,
                    fraud_score,
                    fraud_flag,
                )
            except Exception:
                await session.rollback()
                raise


async def verify_trial_balance(session: AsyncSession, use_cache: bool = False) -> dict[str, Any]:
    global _tb_cache, _tb_cache_version
    if use_cache and _tb_cache is not None and _tb_cache_version == _ledger_write_version:
        return _tb_cache

    direction_stmt = select(
        LedgerLine.direction,
        func.coalesce(func.sum(LedgerLine.amount_cents), 0),
        func.count(LedgerLine.id),
    ).group_by(LedgerLine.direction)
    dir_rows = (await session.execute(direction_stmt)).all()

    total_debits = 0
    total_credits = 0
    line_count = 0
    for direction, amount_sum, cnt in dir_rows:
        line_count += int(cnt)
        if direction == "DEBIT":
            total_debits = int(amount_sum)
        elif direction == "CREDIT":
            total_credits = int(amount_sum)

    # Verify every materialized account balance equals SUM(CREDIT) - SUM(DEBIT)
    accounts = (await session.execute(select(Account).order_by(Account.id.asc()))).scalars().all()
    acct_line_stmt = select(
        LedgerLine.account_id,
        LedgerLine.direction,
        func.coalesce(func.sum(LedgerLine.amount_cents), 0),
    ).group_by(LedgerLine.account_id, LedgerLine.direction)
    acct_rows = (await session.execute(acct_line_stmt)).all()

    derived_map: dict[str, int] = {}
    for acc_id, direction, amt in acct_rows:
        val = int(amt)
        derived_map[acc_id] = derived_map.get(acc_id, 0) + (val if direction == "CREDIT" else -val)

    # Bank-ledger liability/wallet sign convention:
    # - DEBIT reduces balance (credits minus debits = materialized balance)
    # - Contra/system accounts ACC-TREASURY & ACC-SETTLEMENT permit negative balances via allow_negative=True
    mismatches: list[dict[str, Any]] = []
    for acc in accounts:
        derived = derived_map.get(acc.id, 0)
        if int(acc.balance_cents) != derived:
            mismatches.append(
                {
                    "account_id": acc.id,
                    "materialized_cents": int(acc.balance_cents),
                    "derived_cents": derived,
                    "diff_cents": int(acc.balance_cents) - derived,
                }
            )

    delta_cents = total_debits - total_credits
    result = {
        "balanced": delta_cents == 0 and len(mismatches) == 0,
        "total_debits_cents": total_debits,
        "total_credits_cents": total_credits,
        "delta_cents": delta_cents,
        "accounts_verified": len(accounts),
        "accounts_mismatched": len(mismatches),
        "mismatches": mismatches,
        "line_count": line_count,
        "checked_at": datetime.now(timezone.utc).isoformat(),
    }
    _tb_cache = result
    _tb_cache_version = _ledger_write_version
    return result


async def record_audit_event(
    session: AsyncSession,
    actor_role: str,
    action: str,
    target_type: str,
    target_id: str,
    detail: dict[str, Any] | None = None,
) -> AuditEvent:
    ev = AuditEvent(
        actor_role=actor_role or "SYSTEM",
        action=action,
        target_type=target_type,
        target_id=target_id,
        detail_json=json.dumps(detail or {}, separators=(",", ":")),
        created_at=datetime.now(timezone.utc),
    )
    session.add(ev)
    await session.commit()
    return ev


async def get_fraud_rules(session: AsyncSession) -> FraudRuleConfig:
    rules = await session.get(FraudRuleConfig, "default")
    if rules is None:
        rules = FraudRuleConfig(id="default", updated_at=datetime.now(timezone.utc))
        session.add(rules)
        await session.commit()
        await session.refresh(rules)
    return rules


async def assess_pre_posting_risk(
    session: AsyncSession,
    source_account_id: str,
    destination_account_id: str,
    amount_cents: int,
    fee_cents: int = 0,
    entry_type: str = "TRANSFER",
) -> dict[str, Any]:
    """Closed-loop pre-posting risk gate checking frozen accounts, funds, structuring, mule risk & approval limits."""
    src = await session.get(Account, source_account_id)
    dst = await session.get(Account, destination_account_id)
    if src is None:
        raise HTTPException(status_code=404, detail=f"Account '{source_account_id}' not found.")
    if dst is None:
        raise HTTPException(status_code=404, detail=f"Account '{destination_account_id}' not found.")

    if getattr(src, "is_frozen", False):
        raise HTTPException(
            status_code=423,
            detail=f"Source account {src.id} is frozen ({src.frozen_reason or 'Compliance hold'}).",
        )
    if getattr(dst, "is_frozen", False):
        raise HTTPException(
            status_code=423,
            detail=f"Destination account {dst.id} is frozen ({dst.frozen_reason or 'Compliance hold'}).",
        )

    total_debit = amount_cents + fee_cents
    if not src.allow_negative and src.balance_cents < total_debit:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Insufficient funds in {src.id}: available "
                f"${src.balance_cents / 100:,.2f}, required ${total_debit / 100:,.2f}."
            ),
        )

    rules = await get_fraud_rules(session)
    score = 8.0
    reasons: list[str] = []

    if entry_type in {"TRANSFER", "SETTLEMENT"}:
        if src.risk_tier == "HIGH":
            score += 42.0
            reasons.append(f"High-risk source profile ({src.id})")
        if dst.risk_tier == "HIGH":
            score += 30.0
            reasons.append(f"High-risk destination ({dst.id})")
        if src.device_fingerprint and not src.device_fingerprint.startswith("DEV-CLEAN"):
            if dst.device_fingerprint == src.device_fingerprint:
                score += 28.0
                reasons.append("Shared non-clean device fingerprint")
        if rules.smurf_min_cents <= amount_cents <= rules.smurf_max_cents:
            # Count recent structured transfers from this source
            recent_structured = int(
                (
                    await session.execute(
                        select(func.count(JournalEntry.id)).where(
                            JournalEntry.source_account_id == source_account_id,
                            JournalEntry.total_amount_cents >= rules.smurf_min_cents,
                            JournalEntry.total_amount_cents <= rules.smurf_max_cents,
                        )
                    )
                ).scalar()
                or 0
            )
            if recent_structured + 1 >= rules.smurf_min_count:
                score += 62.0
                reasons.append(
                    f"Structuring velocity alert ({recent_structured + 1} tx in ${rules.smurf_min_cents/100:,.0f}–${rules.smurf_max_cents/100:,.0f} band)"
                )
            else:
                score += 18.0
                reasons.append("Inside reporting-evasion monitoring band")

    score = round(min(99.0, score), 1)
    requires_hold = entry_type in {"TRANSFER", "SETTLEMENT"} and score >= float(rules.auto_hold_score)
    requires_approval = (
        entry_type in {"TRANSFER", "SETTLEMENT"}
        and not requires_hold
        and amount_cents >= int(rules.maker_checker_cents)
    )
    return {
        "risk_score": score,
        "reasons": reasons,
        "requires_hold": requires_hold,
        "requires_approval": requires_approval,
        "auto_hold_score": float(rules.auto_hold_score),
        "maker_checker_cents": int(rules.maker_checker_cents),
    }


async def place_hold(
    session: AsyncSession,
    source_account_id: str,
    destination_account_id: str,
    amount_cents: int,
    fee_cents: int,
    description: str,
    risk_score: float,
    reason: str,
    actor_role: str = "OPERATOR",
    idempotency_key: str | None = None,
) -> dict[str, Any]:
    """2-phase Phase 1: lock (amount + fee) from source inside ACC-ESCROW (balanced double-entry)."""
    total_lock = amount_cents + fee_cents
    hold_res = await post_transfer(
        session=session,
        source_account_id=source_account_id,
        destination_account_id=ESCROW_ACCOUNT_ID,
        amount_cents=total_lock,
        fee_cents=0,
        idempotency_key=idempotency_key,
        description=f"[ESCROW HOLD] {description or reason}",
        entry_type="ESCROW_HOLD",
        fraud_score=risk_score,
        fraud_flag=True,
    )
    hold_id = f"HLD-{uuid.uuid4().hex[:8].upper()}"
    now = datetime.now(timezone.utc)
    rec = HoldRecord(
        id=hold_id,
        hold_entry_id=hold_res.journal_entry_id,
        source_account_id=source_account_id,
        destination_account_id=destination_account_id,
        amount_cents=amount_cents,
        fee_cents=fee_cents,
        description=description,
        risk_score=risk_score,
        reason=reason,
        status="HELD",
        created_by_role=actor_role,
        created_at=now,
    )
    session.add(rec)
    await session.commit()
    return {
        "hold_id": hold_id,
        "status": "HELD",
        "journal_entry_id": hold_res.journal_entry_id,
        "reference": hold_res.reference,
        "entry_type": "ESCROW_HOLD",
        "idempotency_key": hold_res.idempotency_key,
        "idempotent_replay": hold_res.idempotent_replay,
        "source_account_id": source_account_id,
        "destination_account_id": destination_account_id,
        "escrow_account_id": ESCROW_ACCOUNT_ID,
        "amount_cents": amount_cents,
        "fee_cents": fee_cents,
        "risk_score": risk_score,
        "reason": reason,
        "lines": hold_res.lines,
        "created_at": now.isoformat(),
    }


async def release_hold(
    session: AsyncSession,
    hold_id: str,
    actor_role: str = "APPROVER",
    note: str = "",
) -> dict[str, Any]:
    """2-phase Phase 2a: release held funds from ACC-ESCROW to destination + fee revenue GL."""
    hold = await session.get(HoldRecord, hold_id)
    if hold is None:
        raise HTTPException(status_code=404, detail="Hold record not found.")
    if hold.status != "HELD":
        raise HTTPException(status_code=409, detail=f"Hold {hold_id} is already {hold.status}.")

    res = await post_transfer(
        session=session,
        source_account_id=ESCROW_ACCOUNT_ID,
        destination_account_id=hold.destination_account_id,
        amount_cents=hold.amount_cents,
        fee_cents=hold.fee_cents,
        idempotency_key=f"REL-{hold_id}",
        description=f"[HOLD RELEASED] {hold.description or hold.id}",
        entry_type="SETTLEMENT",
        fraud_score=hold.risk_score,
        fraud_flag=False,
    )
    hold.status = "RELEASED"
    hold.settlement_entry_id = res.journal_entry_id
    hold.resolved_by_role = actor_role
    hold.resolution_note = note or "Approved and released to beneficiary"
    hold.resolved_at = datetime.now(timezone.utc)
    await session.commit()
    return {"hold_id": hold.id, "status": hold.status, "settlement": res.to_dict()}


async def reverse_hold(
    session: AsyncSession,
    hold_id: str,
    actor_role: str = "APPROVER",
    note: str = "",
) -> dict[str, Any]:
    """2-phase Phase 2b: reverse held funds from ACC-ESCROW back to source account."""
    hold = await session.get(HoldRecord, hold_id)
    if hold is None:
        raise HTTPException(status_code=404, detail="Hold record not found.")
    if hold.status != "HELD":
        raise HTTPException(status_code=409, detail=f"Hold {hold_id} is already {hold.status}.")

    res = await post_transfer(
        session=session,
        source_account_id=ESCROW_ACCOUNT_ID,
        destination_account_id=hold.source_account_id,
        amount_cents=hold.amount_cents + hold.fee_cents,
        fee_cents=0,
        idempotency_key=f"REV-{hold_id}",
        description=f"[HOLD REVERSED] {hold.description or hold.id}",
        entry_type="REVERSAL",
        fraud_score=hold.risk_score,
        fraud_flag=True,
    )
    hold.status = "REVERSED"
    hold.settlement_entry_id = res.journal_entry_id
    hold.resolved_by_role = actor_role
    hold.resolution_note = note or "Declined and refunded to sender"
    hold.resolved_at = datetime.now(timezone.utc)
    await session.commit()
    return {"hold_id": hold.id, "status": hold.status, "reversal": res.to_dict()}
