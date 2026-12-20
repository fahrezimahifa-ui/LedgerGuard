from __future__ import annotations

from pydantic import BaseModel, Field


class TransferRequest(BaseModel):
    source_account_id: str = Field(..., min_length=2, max_length=48)
    destination_account_id: str = Field(..., min_length=2, max_length=48)
    amount_cents: int = Field(..., gt=0, le=100_000_000_00)
    fee_cents: int = Field(default=0, ge=0, le=10_000_000_00)
    idempotency_key: str | None = Field(default=None, min_length=1, max_length=128)
    description: str = Field(default="", max_length=256)
    entry_type: str = Field(default="TRANSFER", pattern="^(TRANSFER|SETTLEMENT|FEE|FRAUD_SIM)$")


class CreditScoreRequest(BaseModel):
    segment: str = Field(default="SME_MERCHANT", pattern="^(SME_MERCHANT|BNPL_CONSUMER|CORPORATE_CARD)$")
    annual_income_usd: float = Field(..., ge=5_000, le=2_000_000)
    loan_amount_usd: float = Field(..., ge=250, le=500_000)
    dti_ratio: float = Field(..., ge=0.01, le=0.95)
    credit_utilization: float = Field(..., ge=0.0, le=1.0)
    credit_history_months: int = Field(..., ge=1, le=360)
    delinquencies_24m: int = Field(..., ge=0, le=12)
    chargeback_rate_bps: float = Field(..., ge=0, le=500)


class WebhookEndpointUpdateRequest(BaseModel):
    simulated_mode: str = Field(..., pattern="^(OK|FAIL_503|TIMEOUT)$")
    is_active: bool | None = None


class WebhookDispatchRequest(BaseModel):
    endpoint_id: str | None = None
    event_type: str = Field(default="transfer.posted", max_length=48)
    message: str = Field(default="Manual verification dispatch from Ops Console", max_length=200)


class WebhookVerifyRequest(BaseModel):
    endpoint_id: str
    payload_json: str
    signature_header: str
