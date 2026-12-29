from __future__ import annotations

from pydantic import BaseModel, Field


class TransferRequest(BaseModel):
    source_account_id: str = Field(..., min_length=2, max_length=48, pattern=r"^[A-Za-z0-9_-]{2,48}$")
    destination_account_id: str = Field(..., min_length=2, max_length=48, pattern=r"^[A-Za-z0-9_-]{2,48}$")
    amount_cents: int = Field(..., gt=0, le=100_000_000_00)
    fee_cents: int = Field(default=0, ge=0, le=10_000_000_00)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=128)
    description: str = Field(default="", max_length=256)
    entry_type: str = Field(default="TRANSFER", pattern="^(TRANSFER|SETTLEMENT|FEE|FRAUD_SIM)$")
    enforce_risk_gate: bool = True


class AccountCreateRequest(BaseModel):
    id: str = Field(..., min_length=4, max_length=48, pattern=r"^[A-Za-z0-9_-]{4,48}$")
    name: str = Field(..., min_length=2, max_length=120)
    category: str = Field(default="WALLET", pattern="^(WALLET|MERCHANT)$")
    country: str = Field(default="ID", pattern="^(ID|US|SG|GB|JP)$")
    initial_balance_cents: int = Field(default=0, ge=0, le=10_000_000_00)
    device_fingerprint: str = Field(default="DEV-CLEAN-NEW", max_length=64)
    ip_subnet: str = Field(default="103.21.40.0/24", max_length=32)


class AccountFreezeRequest(BaseModel):
    reason: str = Field(default="Compliance review freeze", min_length=2, max_length=256)


class HoldResolveRequest(BaseModel):
    note: str = Field(default="", max_length=256)


class FraudCaseUpdateRequest(BaseModel):
    status: str = Field(..., pattern="^(OPEN|INVESTIGATING|DISMISSED|FROZEN|SAR_FILED)$")
    notes: str = Field(default="", max_length=512)


class FraudRuleUpdateRequest(BaseModel):
    smurf_min_cents: int = Field(default=80_000, ge=1_000, le=10_000_000)
    smurf_max_cents: int = Field(default=99_999, ge=1_000, le=10_000_000)
    smurf_min_count: int = Field(default=4, ge=2, le=20)
    cycle_min_len: int = Field(default=3, ge=2, le=6)
    cycle_max_len: int = Field(default=5, ge=3, le=8)
    mule_min_shared: int = Field(default=3, ge=2, le=10)
    auto_hold_score: float = Field(default=65.0, ge=20.0, le=100.0)
    maker_checker_cents: int = Field(default=2_500_000, ge=100_000, le=100_000_000_00)


class PolicySimulateRequest(BaseModel):
    pd_cutoff_pct: float = Field(default=24.0, ge=2.0, le=98.0)
    macro_pd_multiplier: float = Field(default=1.0, ge=0.5, le=3.0)
    macro_lgd_add_pct: float = Field(default=0.0, ge=0.0, le=40.0)


class ApprovalActionRequest(BaseModel):
    reason: str = Field(default="", max_length=256)


class ReconcileCsvRequest(BaseModel):
    csv_text: str = Field(..., min_length=4, max_length=200_000)


class WebhookEndpointCreateRequest(BaseModel):
    name: str = Field(..., min_length=2, max_length=120)
    url: str = Field(..., min_length=6, max_length=256)
    simulated_mode: str = Field(default="OK", pattern="^(OK|FAIL_503|TIMEOUT)$")


class CreditScoreRequest(BaseModel):
    segment: str = Field(default="SME_MERCHANT", pattern="^(SME_MERCHANT|BNPL_CONSUMER|CORPORATE_CARD)$")
    annual_income_usd: float = Field(..., ge=5_000, le=2_000_000)
    loan_amount_usd: float = Field(..., ge=250, le=500_000)
    dti_ratio: float = Field(..., ge=0.01, le=0.95)
    credit_utilization: float = Field(..., ge=0.0, le=1.0)
    credit_history_months: int = Field(..., ge=1, le=360)
    delinquencies_24m: int = Field(..., ge=0, le=12)
    chargeback_rate_bps: float = Field(..., ge=0, le=500)


class CreditOriginateRequest(CreditScoreRequest):
    country: str = Field(default="ID", pattern="^(ID|US|SG)$")
    destination_account_id: str = Field(default="ACC-WALLET-01", pattern=r"^[A-Za-z0-9_-]{2,48}$")


class WebhookEndpointUpdateRequest(BaseModel):
    simulated_mode: str = Field(..., pattern="^(OK|FAIL_503|TIMEOUT)$")
    is_active: bool | None = None


class WebhookDispatchRequest(BaseModel):
    endpoint_id: str | None = Field(default=None, max_length=64, pattern=r"^[A-Za-z0-9_-]{2,64}$")
    event_type: str = Field(default="transfer.posted", max_length=48, pattern=r"^[a-z0-9._-]{2,48}$")
    message: str = Field(default="Manual verification dispatch from Ops Console", max_length=200)
    async_mode: bool = False


class WebhookVerifyRequest(BaseModel):
    endpoint_id: str = Field(..., min_length=2, max_length=64, pattern=r"^[A-Za-z0-9_-]{2,64}$")
    payload_json: str = Field(..., min_length=2, max_length=32_768)
    signature_header: str = Field(..., min_length=4, max_length=256)
    allow_stale: bool = False
