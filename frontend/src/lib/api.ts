export const API_BASE =
  process.env.NEXT_PUBLIC_API_URL !== undefined
    ? process.env.NEXT_PUBLIC_API_URL.replace(/\/$/, "")
    : "http://127.0.0.1:8001";

export interface TrialBalance {
  balanced: boolean;
  total_debits_cents: number;
  total_credits_cents: number;
  delta_cents: number;
  accounts_verified: number;
  accounts_mismatched: number;
  mismatches: Array<{
    account_id: string;
    materialized_cents: number;
    derived_cents: number;
    diff_cents: number;
  }>;
  line_count: number;
  checked_at: string;
}

export interface OverviewResponse {
  kpis: {
    processed_volume_cents: number;
    fee_revenue_cents: number;
    posted_transfers_count: number;
    open_fraud_alerts: number;
    fraud_exposure_cents: number;
    portfolio_expected_loss_usd: number;
    portfolio_ead_usd: number;
    expected_loss_rate_bps: number;
    webhook_delivery_rate_pct: number;
    webhook_dlq_count: number;
    active_holds_count?: number;
    pending_approvals_count?: number;
  };
  trial_balance: TrialBalance;
  rate_limit: {
    limit: number;
    used: number;
    remaining: number;
    window_sec: number;
    backend: string;
  };
  queue: {
    pending: number;
    dlq: number;
    backend: string;
  };
  engine_mode: string;
  db_dialect: string;
  fx_usd_idr: number;
}

export interface AccountItem {
  id: string;
  name: string;
  account_type: string;
  category: string;
  currency: string;
  balance_cents: number;
  allow_negative: boolean;
  device_fingerprint: string;
  ip_subnet: string;
  country: string;
  risk_tier: string;
  is_frozen?: boolean;
  frozen_reason?: string;
}

export interface JournalLine {
  id?: number;
  account_id: string;
  direction: "DEBIT" | "CREDIT";
  amount_cents: number;
  balance_after_cents: number;
}

export interface JournalEntryItem {
  id: string;
  reference: string;
  entry_type: string;
  status: string;
  idempotency_key: string | null;
  description: string;
  source_account_id: string | null;
  destination_account_id: string | null;
  total_amount_cents: number;
  fee_cents: number;
  fraud_score: number;
  fraud_flag: boolean;
  created_at: string;
  lines: JournalLine[];
}

export interface TransferResult {
  journal_entry_id: string;
  reference: string;
  entry_type: string;
  status: string;
  idempotency_key: string | null;
  idempotent_replay: boolean;
  source_account_id: string;
  destination_account_id: string;
  amount_cents: number;
  fee_cents: number;
  lines: JournalLine[];
  created_at: string;
}

export interface FraudNode {
  id: string;
  name: string;
  category: string;
  country: string;
  balance_cents: number;
  device_fingerprint: string;
  ip_subnet: string;
  in_degree: number;
  out_degree: number;
  pagerank: number;
  betweenness: number;
  risk_score: number;
  risk_tier: string;
  is_frozen?: boolean;
  flags: string[];
  x: number;
  y: number;
}

export interface FraudEdge {
  source: string;
  target: string;
  amount_cents: number;
  tx_count: number;
  is_cycle: boolean;
  is_smurf: boolean;
  is_mule: boolean;
  last_tx_at: string;
}

export interface FraudAlertItem {
  id: string;
  pattern_type: string;
  severity: string;
  risk_score: number;
  involved_accounts: string[];
  evidence_summary: string;
  total_exposure_cents: number;
  status: string;
  notes?: string;
  detected_at: string;
}

export interface FraudRuleConfig {
  smurf_min_cents: number;
  smurf_max_cents: number;
  smurf_min_count: number;
  cycle_min_len: number;
  cycle_max_len: number;
  mule_min_shared: number;
  auto_hold_score: number;
  maker_checker_cents: number;
}

export interface HoldItem {
  id: string;
  hold_entry_id: string;
  settlement_entry_id: string | null;
  source_account_id: string;
  destination_account_id: string;
  amount_cents: number;
  fee_cents: number;
  description: string;
  risk_score: number;
  reason: string;
  status: "HELD" | "RELEASED" | "REVERSED";
  created_by_role: string;
  resolved_by_role: string | null;
  resolution_note: string;
  created_at: string;
  resolved_at: string | null;
}

export interface ApprovalItem {
  id: string;
  request_type: "TRANSFER" | "CREDIT_ORIGINATION";
  summary: string;
  amount_cents: number;
  maker_role: string;
  checker_role: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED";
  reason: string;
  result_ref: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface AuditEventItem {
  id: number;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface PolicySimResult {
  pd_cutoff_pct: number;
  macro_pd_multiplier: number;
  macro_lgd_add_pct: number;
  total_borrowers: number;
  approved_borrowers: number;
  declined_borrowers: number;
  approval_rate_pct: number;
  approved_ead_usd: number;
  total_ead_usd: number;
  base_el_usd: number;
  stressed_portfolio_el_usd: number;
  approved_el_usd: number;
  el_reduction_pct: number;
  defaults_captured_pct: number;
  approved_el_rate_bps: number;
}

export type ActorRole = "OPERATOR" | "RISK_ANALYST" | "APPROVER" | "AUDITOR";

const ROLE_STORAGE_KEY = "ledgerguard_actor_role";
export function getActorRole(): ActorRole {
  if (typeof window === "undefined") return "OPERATOR";
  try {
    const raw = window.localStorage.getItem(ROLE_STORAGE_KEY);
    if (raw === "OPERATOR" || raw === "RISK_ANALYST" || raw === "APPROVER" || raw === "AUDITOR") {
      return raw;
    }
  } catch {
    // ignore
  }
  return "OPERATOR";
}

export function setActorRole(role: ActorRole): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ROLE_STORAGE_KEY, role);
  } catch {
    // ignore
  }
}

export interface FraudGraphResponse {
  nodes: FraudNode[];
  edges: FraudEdge[];
  cycles: string[][];
  alerts: FraudAlertItem[];
  summary: {
    total_nodes: number;
    total_edges: number;
    circular_rings_count: number;
    smurfing_alerts_count: number;
    mule_clusters_count: number;
    open_alerts_count: number;
    total_exposure_cents: number;
    high_risk_nodes_count: number;
    frozen_accounts_count?: number;
  };
  rules?: FraudRuleConfig;
  generated_at: string;
}

export interface CreditModelMetrics {
  name: string;
  roc_auc: number;
  pr_auc: number;
  ks_stat: number;
  brier_score: number;
}

export interface CreditSummaryResponse {
  portfolio: {
    total_borrowers: number;
    baseline_count: number;
    recent_count: number;
    observed_default_rate_pct: number;
    avg_pd_pct: number;
    weighted_avg_lgd_pct: number;
    total_ead_usd: number;
    total_expected_loss_usd: number;
    expected_loss_rate_bps: number;
  };
  models: {
    scorecard_calibrated: CreditModelMetrics;
    challenger_hgb: CreditModelMetrics;
  };
  psi: {
    value: number;
    status: string;
    baseline_mean_pd_pct: number;
    recent_mean_pd_pct: number;
    buckets: Array<{
      bucket: string;
      baseline_pct: number;
      recent_pct: number;
      psi_contribution: number;
    }>;
  };
  calibration_curve: Array<{
    predicted_pct: number;
    observed_pct: number;
    count: number;
  }>;
  grades: Array<{
    grade: string;
    count: number;
    share_pct: number;
    avg_pd_pct: number;
    total_ead_usd: number;
    total_el_usd: number;
    observed_default_pct: number;
  }>;
  segments: Array<{
    segment: string;
    count: number;
    avg_pd_pct: number;
    lgd_pct: number;
    total_ead_usd: number;
    total_el_usd: number;
  }>;
  top_borrowers: Array<{
    id: string;
    borrower_code: string;
    segment: string;
    country: string;
    cohort: string;
    loan_amount_usd: number;
    dti_ratio: number;
    credit_utilization: number;
    delinquencies_24m: number;
    pd_pct: number;
    lgd_pct: number;
    ead_usd: number;
    expected_loss_usd: number;
    risk_grade: string;
    defaulted: boolean;
  }>;
}

export interface CreditScoreResponse {
  segment: string;
  pd_score: number;
  pd_pct: number;
  challenger_pd_pct: number;
  lgd_rate: number;
  lgd_pct: number;
  ead_usd: number;
  expected_loss_usd: number;
  risk_grade: string;
  decision: string;
  drivers: Array<{
    feature: string;
    label: string;
    value: number;
    contribution_log_odds: number;
    contribution_bps: number;
    direction: "RISK_UP" | "RISK_DOWN";
  }>;
}

export interface WebhookEndpointItem {
  id: string;
  name: string;
  url: string;
  secret_preview: string;
  is_active: boolean;
  simulated_mode: "OK" | "FAIL_503" | "TIMEOUT";
}

export interface WebhookDeliveryItem {
  id: string;
  endpoint_id: string;
  endpoint_name: string;
  event_type: string;
  payload_json: string;
  signature_header: string;
  status: string;
  attempts: number;
  max_attempts: number;
  last_http_status: number | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const role = getActorRole();
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    cache: "no-store",
    headers: {
      "Content-Type": "application/json",
      "X-Actor-Role": role,
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) message = String(errBody.detail);
    } catch {
      // ignore json parse error
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

export async function postTransferRaw(
  payload: {
    source_account_id: string;
    destination_account_id: string;
    amount_cents: number;
    fee_cents: number;
    description: string;
    entry_type?: "TRANSFER" | "SETTLEMENT";
    enforce_risk_gate?: boolean;
  },
  idempotencyKey: string
): Promise<{ status: number; data: TransferResult | Record<string, unknown> | { detail: string }; elapsedMs: number; rateRemaining: string | null }> {
  const start = performance.now();
  const role = getActorRole();
  const res = await fetch(`${API_BASE}/api/transfers`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
      "X-Actor-Role": role,
    },
    body: JSON.stringify(payload),
  });
  const elapsedMs = Math.round(performance.now() - start);
  const data = await res.json();
  return {
    status: res.status,
    data,
    elapsedMs,
    rateRemaining: res.headers.get("X-RateLimit-Remaining"),
  };
}
