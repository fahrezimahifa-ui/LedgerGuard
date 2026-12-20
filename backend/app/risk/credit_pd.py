from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score, roc_curve
from sklearn.model_selection import train_test_split
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

SEGMENTS = ["SME_MERCHANT", "BNPL_CONSUMER", "CORPORATE_CARD"]
SEGMENT_LGD = {
    "SME_MERCHANT": 0.35,
    "CORPORATE_CARD": 0.45,
    "BNPL_CONSUMER": 0.65,
}
COUNTRIES = ["ID", "US", "SG"]

NUMERIC_FEATURES = [
    "annual_income_k",
    "loan_amount_k",
    "dti_ratio",
    "credit_utilization",
    "credit_history_months",
    "delinquencies_24m",
    "chargeback_rate_bps",
]
FEATURE_COLS = NUMERIC_FEATURES + ["seg_bnpl", "seg_corp"]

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


def _compute_ks(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    fpr, tpr, _ = roc_curve(y_true, y_prob)
    return float(np.max(np.abs(tpr - fpr)))


def _compute_psi(expected: np.ndarray, actual: np.ndarray, bins: int = 10) -> tuple[float, list[dict[str, Any]]]:
    quantiles = np.linspace(0, 1, bins + 1)
    edges = np.quantile(expected, quantiles)
    edges[0] = 0.0
    edges[-1] = 1.0
    # Ensure strictly increasing cut points
    edges = np.unique(edges)
    if len(edges) < 4:
        edges = np.linspace(0.0, 1.0, bins + 1)

    exp_counts, _ = np.histogram(expected, bins=edges)
    act_counts, _ = np.histogram(actual, bins=edges)

    eps = 1e-4
    exp_pct = np.clip(exp_counts / max(1, len(expected)), eps, 1.0)
    act_pct = np.clip(act_counts / max(1, len(actual)), eps, 1.0)

    contributions = (act_pct - exp_pct) * np.log(act_pct / exp_pct)
    psi_total = float(np.sum(contributions))

    buckets: list[dict[str, Any]] = []
    for i in range(len(edges) - 1):
        buckets.append(
            {
                "bucket": f"{edges[i]*100:.0f}%–{edges[i+1]*100:.0f}%",
                "baseline_pct": round(float(exp_pct[i] * 100), 2),
                "recent_pct": round(float(act_pct[i] * 100), 2),
                "psi_contribution": round(float(contributions[i]), 5),
            }
        )
    return psi_total, buckets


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


def _build_synthetic_portfolio(seed: int = 42, n_baseline: int = 3500, n_recent: int = 1500) -> pd.DataFrame:
    rng = np.random.default_rng(seed)

    def _gen_cohort(n: int, cohort_name: str, stress_shift: float) -> pd.DataFrame:
        segments = rng.choice(SEGMENTS, size=n, p=[0.42, 0.36, 0.22])
        countries = rng.choice(COUNTRIES, size=n, p=[0.48, 0.34, 0.18])

        income = np.where(
            segments == "CORPORATE_CARD",
            rng.lognormal(mean=np.log(140_000), sigma=0.45, size=n),
            np.where(
                segments == "SME_MERCHANT",
                rng.lognormal(mean=np.log(78_000), sigma=0.50, size=n),
                rng.lognormal(mean=np.log(32_000), sigma=0.48, size=n),
            ),
        )
        income = np.clip(income, 8_000, 650_000)

        loan_ratio = rng.uniform(0.08, 0.65, size=n)
        loan_amt = np.clip(income * loan_ratio * np.where(segments == "BNPL_CONSUMER", 0.35, 0.55), 500, 280_000)

        dti = np.clip(rng.normal(0.32 + stress_shift * 0.045, 0.13, size=n), 0.05, 0.85)
        util = np.clip(rng.beta(2.2 + stress_shift * 0.55, 3.4, size=n), 0.02, 0.99)
        hist_mo = np.clip(rng.gamma(shape=3.4, scale=18.0, size=n).astype(int), 3, 240)
        delinq = np.clip(rng.poisson(0.38 + stress_shift * 0.16, size=n), 0, 7)
        cb_bps = np.clip(rng.exponential(scale=36.0 + stress_shift * 9.0, size=n), 0.0, 320.0)

        seg_bnpl = (segments == "BNPL_CONSUMER").astype(float)
        seg_corp = (segments == "CORPORATE_CARD").astype(float)

        # True latent default log-odds calibrated to realistic FinTech portfolio (~11% default rate)
        logit = (
            -2.75
            + 3.15 * (dti - 0.30)
            + 2.40 * (util - 0.38)
            + 0.72 * delinq
            + 0.011 * cb_bps
            - 0.014 * (hist_mo - 42)
            - 0.006 * (income / 1000.0 - 70.0)
            + 0.004 * (loan_amt / 1000.0 - 20.0)
            + 0.52 * seg_bnpl
            - 0.25 * seg_corp
            + rng.normal(0, 0.55, size=n)
        )
        true_pd = 1.0 / (1.0 + np.exp(-logit))
        defaulted = rng.binomial(1, true_pd)

        return pd.DataFrame(
            {
                "cohort": cohort_name,
                "segment": segments,
                "country": countries,
                "annual_income_usd": np.round(income, 2),
                "loan_amount_usd": np.round(loan_amt, 2),
                "annual_income_k": income / 1000.0,
                "loan_amount_k": loan_amt / 1000.0,
                "dti_ratio": np.round(dti, 4),
                "credit_utilization": np.round(util, 4),
                "credit_history_months": hist_mo,
                "delinquencies_24m": delinq,
                "chargeback_rate_bps": np.round(cb_bps, 1),
                "seg_bnpl": seg_bnpl,
                "seg_corp": seg_corp,
                "defaulted": defaulted,
            }
        )

    df_base = _gen_cohort(n_baseline, "BASELINE", stress_shift=0.0)
    df_recent = _gen_cohort(n_recent, "RECENT", stress_shift=1.0)
    df = pd.concat([df_base, df_recent], ignore_index=True)
    df["borrower_code"] = [f"BRW-{i + 1:05d}" for i in range(len(df))]
    df["id"] = [f"LN-{i + 1:05d}" for i in range(len(df))]
    return df


@dataclass
class CreditRiskEngine:
    portfolio_df: pd.DataFrame
    scaler: StandardScaler
    raw_logreg: LogisticRegression
    calibrated_model: CalibratedClassifierCV
    challenger_hgb: HistGradientBoostingClassifier
    summary_payload: dict[str, Any]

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
        row = pd.DataFrame(
            [
                {
                    "annual_income_k": annual_income_usd / 1000.0,
                    "loan_amount_k": loan_amount_usd / 1000.0,
                    "dti_ratio": dti_ratio,
                    "credit_utilization": credit_utilization,
                    "credit_history_months": credit_history_months,
                    "delinquencies_24m": delinquencies_24m,
                    "chargeback_rate_bps": chargeback_rate_bps,
                    "seg_bnpl": 1.0 if seg == "BNPL_CONSUMER" else 0.0,
                    "seg_corp": 1.0 if seg == "CORPORATE_CARD" else 0.0,
                }
            ]
        )

        x_mat = row[FEATURE_COLS]
        pd_score = float(self.calibrated_model.predict_proba(x_mat)[0, 1])
        challenger_pd = float(self.challenger_hgb.predict_proba(x_mat)[0, 1])

        lgd = SEGMENT_LGD[seg]
        ccf = 0.75 + 0.25 * min(1.0, max(0.0, credit_utilization))
        ead = float(loan_amount_usd * ccf)
        expected_loss = float(pd_score * lgd * ead)
        grade, decision = _assign_grade(pd_score)

        # Exact additive log-odds feature attribution from standardized LogisticRegression scorecard
        x_scaled = self.scaler.transform(x_mat)[0]
        coefs = self.raw_logreg.coef_[0]
        drivers: list[dict[str, Any]] = []
        raw_values = x_mat.iloc[0].to_dict()
        for i, col in enumerate(FEATURE_COLS):
            log_odds_contrib = float(x_scaled[i] * coefs[i])
            drivers.append(
                {
                    "feature": col,
                    "label": FEATURE_LABELS[col],
                    "value": round(float(raw_values[col]), 3),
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


_engine_singleton: CreditRiskEngine | None = None


def get_credit_engine() -> CreditRiskEngine:
    global _engine_singleton
    if _engine_singleton is not None:
        return _engine_singleton

    df = _build_synthetic_portfolio(seed=42, n_baseline=3500, n_recent=1500)
    base_mask = df["cohort"] == "BASELINE"
    X_base = df.loc[base_mask, FEATURE_COLS]
    y_base = df.loc[base_mask, "defaulted"].values

    X_train, X_test, y_train, y_test = train_test_split(
        X_base, y_base, test_size=0.25, random_state=42, stratify=y_base
    )

    scaler = StandardScaler().fit(X_train)
    raw_logreg = LogisticRegression(max_iter=500, random_state=42).fit(scaler.transform(X_train), y_train)

    calibrated_pipe = Pipeline(
        [("scaler", StandardScaler()), ("clf", LogisticRegression(max_iter=500, random_state=42))]
    )
    calibrated_model = CalibratedClassifierCV(calibrated_pipe, method="sigmoid", cv=5)
    calibrated_model.fit(X_train, y_train)

    challenger_hgb = HistGradientBoostingClassifier(
        max_depth=4, learning_rate=0.06, max_iter=140, random_state=42
    )
    challenger_hgb.fit(X_train, y_train)

    # Evaluate on held-out baseline test split
    test_prob_log = calibrated_model.predict_proba(X_test)[:, 1]
    test_prob_hgb = challenger_hgb.predict_proba(X_test)[:, 1]

    # Score full 5,000-borrower portfolio
    all_probs = calibrated_model.predict_proba(df[FEATURE_COLS])[:, 1]
    df["pd_score"] = np.round(all_probs, 5)
    df["lgd_rate"] = df["segment"].map(SEGMENT_LGD).astype(float)
    df["ead_usd"] = np.round(df["loan_amount_usd"] * (0.75 + 0.25 * df["credit_utilization"]), 2)
    df["expected_loss_usd"] = np.round(df["pd_score"] * df["lgd_rate"] * df["ead_usd"], 2)
    df["risk_grade"] = [_assign_grade(float(p))[0] for p in all_probs]

    # Calibration curve (10 quantile bins on test split)
    cal_df = pd.DataFrame({"prob": test_prob_log, "actual": y_test})
    cal_df["bin"] = pd.qcut(cal_df["prob"], q=10, duplicates="drop")
    cal_curve = []
    for _, grp in cal_df.groupby("bin", observed=True):
        cal_curve.append(
            {
                "predicted_pct": round(float(grp["prob"].mean() * 100.0), 2),
                "observed_pct": round(float(grp["actual"].mean() * 100.0), 2),
                "count": int(len(grp)),
            }
        )

    # PSI drift between BASELINE and RECENT cohorts
    base_probs = df.loc[df["cohort"] == "BASELINE", "pd_score"].values
    recent_probs = df.loc[df["cohort"] == "RECENT", "pd_score"].values
    psi_total, psi_buckets = _compute_psi(base_probs, recent_probs, bins=10)
    psi_status = "STABLE" if psi_total < 0.10 else ("MONITOR" if psi_total < 0.25 else "DRIFT_ALERT")

    # Risk grade summary
    grade_rows = []
    for g in ["A", "B", "C", "D", "E", "F"]:
        sub = df[df["risk_grade"] == g]
        grade_rows.append(
            {
                "grade": g,
                "count": int(len(sub)),
                "share_pct": round(float(len(sub) / len(df) * 100.0), 1),
                "avg_pd_pct": round(float(sub["pd_score"].mean() * 100.0), 2) if len(sub) else 0.0,
                "total_ead_usd": round(float(sub["ead_usd"].sum()), 2) if len(sub) else 0.0,
                "total_el_usd": round(float(sub["expected_loss_usd"].sum()), 2) if len(sub) else 0.0,
                "observed_default_pct": round(float(sub["defaulted"].mean() * 100.0), 2) if len(sub) else 0.0,
            }
        )

    # Segment summary
    seg_rows = []
    for seg in SEGMENTS:
        sub = df[df["segment"] == seg]
        seg_rows.append(
            {
                "segment": seg,
                "count": int(len(sub)),
                "avg_pd_pct": round(float(sub["pd_score"].mean() * 100.0), 2),
                "lgd_pct": round(SEGMENT_LGD[seg] * 100.0, 1),
                "total_ead_usd": round(float(sub["ead_usd"].sum()), 2),
                "total_el_usd": round(float(sub["expected_loss_usd"].sum()), 2),
            }
        )

    total_ead = float(df["ead_usd"].sum())
    total_el = float(df["expected_loss_usd"].sum())

    summary_payload = {
        "portfolio": {
            "total_borrowers": int(len(df)),
            "baseline_count": int((df["cohort"] == "BASELINE").sum()),
            "recent_count": int((df["cohort"] == "RECENT").sum()),
            "observed_default_rate_pct": round(float(df["defaulted"].mean() * 100.0), 2),
            "avg_pd_pct": round(float(df["pd_score"].mean() * 100.0), 2),
            "weighted_avg_lgd_pct": round(float((df["lgd_rate"] * df["ead_usd"]).sum() / total_ead * 100.0), 1),
            "total_ead_usd": round(total_ead, 2),
            "total_expected_loss_usd": round(total_el, 2),
            "expected_loss_rate_bps": round(total_el / total_ead * 10_000.0, 1),
        },
        "models": {
            "scorecard_calibrated": {
                "name": "Calibrated Logistic Scorecard",
                "roc_auc": round(float(roc_auc_score(y_test, test_prob_log)), 4),
                "pr_auc": round(float(average_precision_score(y_test, test_prob_log)), 4),
                "ks_stat": round(_compute_ks(y_test, test_prob_log), 4),
                "brier_score": round(float(brier_score_loss(y_test, test_prob_log)), 4),
            },
            "challenger_hgb": {
                "name": "HistGradientBoosting Challenger",
                "roc_auc": round(float(roc_auc_score(y_test, test_prob_hgb)), 4),
                "pr_auc": round(float(average_precision_score(y_test, test_prob_hgb)), 4),
                "ks_stat": round(_compute_ks(y_test, test_prob_hgb), 4),
                "brier_score": round(float(brier_score_loss(y_test, test_prob_hgb)), 4),
            },
        },
        "psi": {
            "value": round(psi_total, 4),
            "status": psi_status,
            "baseline_mean_pd_pct": round(float(base_probs.mean() * 100.0), 2),
            "recent_mean_pd_pct": round(float(recent_probs.mean() * 100.0), 2),
            "buckets": psi_buckets,
        },
        "calibration_curve": cal_curve,
        "grades": grade_rows,
        "segments": seg_rows,
    }

    _engine_singleton = CreditRiskEngine(
        portfolio_df=df,
        scaler=scaler,
        raw_logreg=raw_logreg,
        calibrated_model=calibrated_model,
        challenger_hgb=challenger_hgb,
        summary_payload=summary_payload,
    )
    return _engine_singleton
