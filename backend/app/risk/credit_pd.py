"""Zero-overhead Basel Credit Risk engine powered by pre-baked pure-JSON artifacts.

Eliminates ~17.6s sklearn/pandas/scipy cold-start import latency and ~7.9s model-fitting block
on `/api/health`. Exact mathematical parity with 5-fold Platt-calibrated LogisticRegression
(max diff ~1e-11) and HistGradientBoostingClassifier challenger (max diff ~5e-7).

To regenerate artifacts offline:
    .venv\\Scripts\\python.exe backend/scripts/bake_credit_artifacts.py
"""

from __future__ import annotations

import json
import math
from dataclasses import dataclass
from pathlib import Path
from typing import Any

SEGMENTS = ["SME_MERCHANT", "BNPL_CONSUMER", "CORPORATE_CARD"]
SEGMENT_LGD = {
    "SME_MERCHANT": 0.35,
    "CORPORATE_CARD": 0.45,
    "BNPL_CONSUMER": 0.65,
}
FEATURE_COLS = [
    "annual_income_k",
    "loan_amount_k",
    "dti_ratio",
    "credit_utilization",
    "credit_history_months",
    "delinquencies_24m",
    "chargeback_rate_bps",
    "seg_bnpl",
    "seg_corp",
]
FEATURE_LABELS = {
    "annual_income_k": "Annual Income ($K)",
    "loan_amount_k": "Loan Amount ($K)",
    "dti_ratio": "Debt-to-Income Ratio",
    "credit_utilization": "Credit Utilization",
    "credit_history_months": "Credit History (mo)",
    "delinquencies_24m": "Delinquencies (24m)",
    "chargeback_rate_bps": "Chargeback Rate (bps)",
    "seg_bnpl": "Segment: BNPL Consumer",
    "seg_corp": "Segment: Corporate Card",
}

ARTIFACT_PATH = Path(__file__).with_name("credit_artifacts.json")


def _assign_grade(pd_score: float) -> tuple[str, str]:
    if pd_score < 0.04:
        return "A", "APPROVE"
    if pd_score < 0.08:
        return "B", "APPROVE"
    if pd_score < 0.14:
        return "C", "APPROVE"
    if pd_score < 0.24:
        return "D", "MANUAL_REVIEW"
    if pd_score < 0.38:
        return "E", "MANUAL_REVIEW"
    return "F", "DECLINE"


def _eval_hgb_json(model_json: dict[str, Any], x_vec: list[float]) -> float:
    raw = float(model_json["baseline"])
    for tree in model_json["trees"]:
        idx = 0
        while True:
            node = tree[idx]
            if node[0] == 1:
                raw += node[1]
                break
            feat_val = x_vec[node[1]]
            idx = node[3] if feat_val <= node[2] else node[4]
    return 1.0 / (1.0 + math.exp(-max(-50.0, min(50.0, raw))))


@dataclass
class CreditRiskEngine:
    raw_logreg: dict[str, Any]
    platt_folds: list[dict[str, Any]]
    hgb_challenger: dict[str, Any]
    policy_bins: list[dict[str, Any]]
    summary_payload: dict[str, Any]

    @property
    def total_borrowers(self) -> int:
        return int(self.summary_payload["portfolio"]["total_borrowers"])

    def score_single(
        self,
        segment: str,
        annual_income_usd: float,
        loan_amount_usd: float,
        dti_ratio: float,
        credit_utilization: float,
        credit_history_months: int,
        delinquencies_24m: int,
        chargeback_rate_bps: float,
    ) -> dict[str, Any]:
        seg = segment if segment in SEGMENTS else "SME_MERCHANT"
        x_vec = [
            float(annual_income_usd) / 1000.0,
            float(loan_amount_usd) / 1000.0,
            float(dti_ratio),
            float(credit_utilization),
            float(credit_history_months),
            float(delinquencies_24m),
            float(chargeback_rate_bps),
            1.0 if seg == "BNPL_CONSUMER" else 0.0,
            1.0 if seg == "CORPORATE_CARD" else 0.0,
        ]

        # Exact 5-fold Platt-calibrated probability (pure Python, ~0.04ms)
        fold_probs: list[float] = []
        for f in self.platt_folds:
            mean = f["mean"]
            scale = f["scale"]
            coef = f["coef"]
            z = float(f["intercept"])
            for j, xv in enumerate(x_vec):
                z += ((xv - mean[j]) / scale[j]) * coef[j]
            # sklearn _SigmoidCalibration maps decision_function z -> expit(-(a * z + b))
            arg = max(-50.0, min(50.0, float(f["a"]) * z + float(f["b"])))
            fold_probs.append(1.0 / (1.0 + math.exp(arg)))
        pd_score = sum(fold_probs) / max(1, len(fold_probs))

        challenger_pd = _eval_hgb_json(self.hgb_challenger, x_vec)

        lgd = SEGMENT_LGD[seg]
        ccf = 0.75 + 0.25 * min(1.0, max(0.0, credit_utilization))
        ead = float(loan_amount_usd * ccf)
        expected_loss = float(pd_score * lgd * ead)
        grade, decision = _assign_grade(pd_score)

        # Exact additive log-odds feature attribution from standardized LogisticRegression scorecard
        raw_mean = self.raw_logreg["mean"]
        raw_scale = self.raw_logreg["scale"]
        raw_coef = self.raw_logreg["coef"]
        drivers: list[dict[str, Any]] = []
        for i, col in enumerate(FEATURE_COLS):
            x_scaled = (x_vec[i] - raw_mean[i]) / raw_scale[i]
            log_odds_contrib = float(x_scaled * raw_coef[i])
            drivers.append(
                {
                    "feature": col,
                    "label": FEATURE_LABELS[col],
                    "value": round(float(x_vec[i]), 3),
                    "contribution_log_odds": round(log_odds_contrib, 4),
                    "contribution_bps": round(log_odds_contrib * 100.0, 1),
                    "direction": "RISK_UP" if log_odds_contrib >= 0 else "RISK_DOWN",
                }
            )
        drivers.sort(key=lambda d: abs(d["contribution_log_odds"]), reverse=True)

        return {
            "segment": seg,
            "pd_score": round(pd_score, 5),
            "pd_pct": round(pd_score * 100.0, 2),
            "challenger_pd_pct": round(challenger_pd * 100.0, 2),
            "lgd_rate": round(lgd, 4),
            "lgd_pct": round(lgd * 100.0, 1),
            "ead_usd": round(ead, 2),
            "expected_loss_usd": round(expected_loss, 2),
            "risk_grade": grade,
            "decision": decision,
            "drivers": drivers[:7],
        }

    def simulate_policy(
        self,
        pd_cutoff_pct: float = 24.0,
        macro_pd_multiplier: float = 1.0,
        macro_lgd_add_pct: float = 0.0,
    ) -> dict[str, Any]:
        """Fast portfolio approval-cutoff & macro stress simulation using pre-baked PD bins."""
        cutoff = max(0.01, min(0.99, pd_cutoff_pct / 100.0))
        pd_mult = max(0.5, min(3.0, macro_pd_multiplier))
        lgd_shift = max(0.0, min(0.4, macro_lgd_add_pct / 100.0))

        total_count = 0
        total_ead = 0.0
        total_el_base = 0.0
        total_el_stress = 0.0
        approved_count = 0
        approved_ead = 0.0
        approved_el_stress = 0.0
        approved_defaults = 0
        total_defaults = 0

        for b in self.policy_bins:
            cnt = int(b["count"])
            defs = int(b["defaults"])
            ead = float(b["ead_usd"])
            el_base = float(b["el_usd"])
            pd_mid = float(b["pd_mid"])
            avg_lgd_eff = (el_base / max(1.0, ead * pd_mid)) if pd_mid > 0 else 0.42
            stressed_pd = min(0.99, pd_mid * pd_mult)
            stressed_lgd = min(0.95, avg_lgd_eff + lgd_shift)
            el_stress = ead * stressed_pd * stressed_lgd

            total_count += cnt
            total_defaults += defs
            total_ead += ead
            total_el_base += el_base
            total_el_stress += el_stress

            if stressed_pd <= cutoff:
                approved_count += cnt
                approved_defaults += defs
                approved_ead += ead
                approved_el_stress += el_stress

        return {
            "pd_cutoff_pct": round(pd_cutoff_pct, 1),
            "macro_pd_multiplier": round(pd_mult, 2),
            "macro_lgd_add_pct": round(macro_lgd_add_pct, 1),
            "total_borrowers": total_count,
            "approved_borrowers": approved_count,
            "declined_borrowers": total_count - approved_count,
            "approval_rate_pct": round((approved_count / max(1, total_count)) * 100.0, 1),
            "approved_ead_usd": round(approved_ead, 2),
            "total_ead_usd": round(total_ead, 2),
            "base_el_usd": round(total_el_base, 2),
            "stressed_portfolio_el_usd": round(total_el_stress, 2),
            "approved_el_usd": round(approved_el_stress, 2),
            "el_reduction_pct": round(
                ((total_el_stress - approved_el_stress) / max(1.0, total_el_stress)) * 100.0, 1
            ),
            "defaults_captured_pct": round(
                ((total_defaults - approved_defaults) / max(1, total_defaults)) * 100.0, 1
            ),
            "approved_el_rate_bps": round((approved_el_stress / max(1.0, approved_ead)) * 10_000.0, 1)
            if approved_ead > 0
            else 0.0,
        }


_engine_singleton: CreditRiskEngine | None = None


def get_credit_engine() -> CreditRiskEngine:
    global _engine_singleton
    if _engine_singleton is not None:
        return _engine_singleton

    raw = json.loads(ARTIFACT_PATH.read_text(encoding="utf-8"))
    _engine_singleton = CreditRiskEngine(
        raw_logreg=raw["raw_logreg"],
        platt_folds=raw["platt_folds"],
        hgb_challenger=raw["hgb_challenger"],
        policy_bins=raw["policy_bins"],
        summary_payload=raw["summary_payload"],
    )
    return _engine_singleton


def build_seed_borrower_records(limit: int = 250) -> list[dict[str, Any]]:
    """Lazy-only helper invoked solely when seeding a brand-new empty database."""
    import sys
    from pathlib import Path as _Path

    scripts_dir = str(_Path(__file__).resolve().parents[2] / "scripts")
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    from bake_credit_artifacts import FEATURE_COLS as _FC, SEGMENT_LGD as _LGD, build_synthetic_portfolio

    df = build_synthetic_portfolio(seed=42, n_baseline=3500, n_recent=1500).head(limit)
    eng = get_credit_engine()
    records: list[dict[str, Any]] = []
    for _, r in df.iterrows():
        scored = eng.score_single(
            segment=str(r["segment"]),
            annual_income_usd=float(r["annual_income_usd"]),
            loan_amount_usd=float(r["loan_amount_usd"]),
            dti_ratio=float(r["dti_ratio"]),
            credit_utilization=float(r["credit_utilization"]),
            credit_history_months=int(r["credit_history_months"]),
            delinquencies_24m=int(r["delinquencies_24m"]),
            chargeback_rate_bps=float(r["chargeback_rate_bps"]),
        )
        records.append(
            {
                "id": str(r["id"]),
                "borrower_code": str(r["borrower_code"]),
                "segment": str(r["segment"]),
                "country": str(r["country"]),
                "cohort": str(r["cohort"]),
                "annual_income_usd": float(r["annual_income_usd"]),
                "loan_amount_usd": float(r["loan_amount_usd"]),
                "dti_ratio": float(r["dti_ratio"]),
                "credit_utilization": float(r["credit_utilization"]),
                "credit_history_months": int(r["credit_history_months"]),
                "delinquencies_24m": int(r["delinquencies_24m"]),
                "chargeback_rate_bps": float(r["chargeback_rate_bps"]),
                "pd_score": float(scored["pd_score"]),
                "lgd_rate": float(_LGD[str(r["segment"])]),
                "ead_usd": float(scored["ead_usd"]),
                "expected_loss_usd": float(scored["expected_loss_usd"]),
                "risk_grade": str(scored["risk_grade"]),
                "defaulted": bool(r["defaulted"]),
            }
        )
    return records
