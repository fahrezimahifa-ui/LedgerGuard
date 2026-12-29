from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    account_type: Mapped[str] = mapped_column(String(24), nullable=False)  # ASSET, LIABILITY, REVENUE, EQUITY
    category: Mapped[str] = mapped_column(String(24), nullable=False, default="WALLET")  # SYSTEM, WALLET, MERCHANT
    currency: Mapped[str] = mapped_column(String(8), nullable=False, default="USD")
    balance_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    allow_negative: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    device_fingerprint: Mapped[str] = mapped_column(String(64), nullable=False, default="DEV-CLEAN")
    ip_subnet: Mapped[str] = mapped_column(String(32), nullable=False, default="10.0.0.0/24")
    country: Mapped[str] = mapped_column(String(8), nullable=False, default="US")
    risk_tier: Mapped[str] = mapped_column(String(16), nullable=False, default="LOW")
    is_frozen: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    frozen_reason: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    lines: Mapped[list[LedgerLine]] = relationship(back_populates="account")


class JournalEntry(Base):
    __tablename__ = "journal_entries"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    reference: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    entry_type: Mapped[str] = mapped_column(String(24), nullable=False, default="TRANSFER")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="POSTED")
    idempotency_key: Mapped[str | None] = mapped_column(String(128), unique=True, nullable=True, index=True)
    payload_hash: Mapped[str] = mapped_column(String(64), nullable=False, default="")
    description: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    source_account_id: Mapped[str | None] = mapped_column(String(48), nullable=True, index=True)
    destination_account_id: Mapped[str | None] = mapped_column(String(48), nullable=True, index=True)
    total_amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    fee_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    fraud_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    fraud_flag: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)

    lines: Mapped[list[LedgerLine]] = relationship(
        back_populates="journal_entry",
        cascade="all, delete-orphan",
        order_by="LedgerLine.id",
    )


class LedgerLine(Base):
    __tablename__ = "ledger_lines"
    __table_args__ = (
        CheckConstraint("amount_cents > 0", name="ck_ledger_line_positive_amount"),
        CheckConstraint("direction IN ('DEBIT', 'CREDIT')", name="ck_ledger_line_direction"),
        Index("ix_ledger_lines_account_created", "account_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    journal_entry_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("journal_entries.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("accounts.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    direction: Mapped[str] = mapped_column(String(8), nullable=False)  # DEBIT | CREDIT
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    balance_after_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    journal_entry: Mapped[JournalEntry] = relationship(back_populates="lines")
    account: Mapped[Account] = relationship(back_populates="lines")


class IdempotencyRecord(Base):
    __tablename__ = "idempotency_records"

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response_status: Mapped[int] = mapped_column(Integer, nullable=False)
    response_body: Mapped[str] = mapped_column(Text, nullable=False)
    journal_entry_id: Mapped[str] = mapped_column(String(48), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class WebhookEndpoint(Base):
    __tablename__ = "webhook_endpoints"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    url: Mapped[str] = mapped_column(String(256), nullable=False)
    secret: Mapped[str] = mapped_column(String(128), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    simulated_mode: Mapped[str] = mapped_column(String(16), nullable=False, default="OK")  # OK, FAIL_503, TIMEOUT
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    deliveries: Mapped[list[WebhookDelivery]] = relationship(back_populates="endpoint")


class WebhookDelivery(Base):
    __tablename__ = "webhook_deliveries"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    endpoint_id: Mapped[str] = mapped_column(
        String(48), ForeignKey("webhook_endpoints.id", ondelete="CASCADE"), nullable=False, index=True
    )
    event_type: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    signature_header: Mapped[str] = mapped_column(String(160), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="PENDING", index=True)
    attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    max_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    last_http_status: Mapped[int | None] = mapped_column(Integer, nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(256), nullable=True)
    next_retry_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)

    endpoint: Mapped[WebhookEndpoint] = relationship(back_populates="deliveries")


class FraudAlert(Base):
    __tablename__ = "fraud_alerts"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    pattern_type: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    severity: Mapped[str] = mapped_column(String(16), nullable=False)  # CRITICAL, HIGH, MEDIUM
    risk_score: Mapped[float] = mapped_column(Float, nullable=False)
    involved_accounts_json: Mapped[str] = mapped_column(Text, nullable=False)
    evidence_summary: Mapped[str] = mapped_column(String(512), nullable=False)
    total_exposure_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="OPEN")
    notes: Mapped[str] = mapped_column(String(512), nullable=False, default="")
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class BorrowerLoan(Base):
    __tablename__ = "borrower_loans"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    borrower_code: Mapped[str] = mapped_column(String(32), nullable=False, unique=True, index=True)
    segment: Mapped[str] = mapped_column(String(32), nullable=False, index=True)
    country: Mapped[str] = mapped_column(String(8), nullable=False, index=True)
    cohort: Mapped[str] = mapped_column(String(16), nullable=False, index=True)  # BASELINE, RECENT
    annual_income_usd: Mapped[float] = mapped_column(Float, nullable=False)
    loan_amount_usd: Mapped[float] = mapped_column(Float, nullable=False)
    dti_ratio: Mapped[float] = mapped_column(Float, nullable=False)
    credit_utilization: Mapped[float] = mapped_column(Float, nullable=False)
    credit_history_months: Mapped[int] = mapped_column(Integer, nullable=False)
    delinquencies_24m: Mapped[int] = mapped_column(Integer, nullable=False)
    chargeback_rate_bps: Mapped[float] = mapped_column(Float, nullable=False)
    pd_score: Mapped[float] = mapped_column(Float, nullable=False)
    lgd_rate: Mapped[float] = mapped_column(Float, nullable=False)
    ead_usd: Mapped[float] = mapped_column(Float, nullable=False)
    expected_loss_usd: Mapped[float] = mapped_column(Float, nullable=False)
    risk_grade: Mapped[str] = mapped_column(String(4), nullable=False, index=True)
    defaulted: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)


class HoldRecord(Base):
    __tablename__ = "holds"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    hold_entry_id: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    settlement_entry_id: Mapped[str | None] = mapped_column(String(48), nullable=True)
    source_account_id: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    destination_account_id: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False)
    fee_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    description: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    risk_score: Mapped[float] = mapped_column(Float, nullable=False, default=0.0)
    reason: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="HELD", index=True)  # HELD, RELEASED, REVERSED
    created_by_role: Mapped[str] = mapped_column(String(24), nullable=False, default="OPERATOR")
    resolved_by_role: Mapped[str | None] = mapped_column(String(24), nullable=True)
    resolution_note: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    actor_role: Mapped[str] = mapped_column(String(24), nullable=False, default="SYSTEM", index=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    target_type: Mapped[str] = mapped_column(String(32), nullable=False)
    target_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    detail_json: Mapped[str] = mapped_column(Text, nullable=False, default="{}")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)


class ApprovalRequest(Base):
    __tablename__ = "approval_requests"

    id: Mapped[str] = mapped_column(String(48), primary_key=True)
    request_type: Mapped[str] = mapped_column(String(32), nullable=False)  # TRANSFER | CREDIT_ORIGINATION
    summary: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    payload_json: Mapped[str] = mapped_column(Text, nullable=False)
    amount_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    maker_role: Mapped[str] = mapped_column(String(24), nullable=False, default="OPERATOR")
    checker_role: Mapped[str | None] = mapped_column(String(24), nullable=True)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="PENDING", index=True)  # PENDING, APPROVED, REJECTED
    reason: Mapped[str] = mapped_column(String(256), nullable=False, default="")
    result_ref: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow, index=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class FraudRuleConfig(Base):
    __tablename__ = "fraud_rules"

    id: Mapped[str] = mapped_column(String(24), primary_key=True, default="default")
    smurf_min_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=80_000)
    smurf_max_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=99_999)
    smurf_min_count: Mapped[int] = mapped_column(Integer, nullable=False, default=4)
    cycle_min_len: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    cycle_max_len: Mapped[int] = mapped_column(Integer, nullable=False, default=5)
    mule_min_shared: Mapped[int] = mapped_column(Integer, nullable=False, default=3)
    auto_hold_score: Mapped[float] = mapped_column(Float, nullable=False, default=65.0)
    maker_checker_cents: Mapped[int] = mapped_column(BigInteger, nullable=False, default=2_500_000)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, default=utcnow)
