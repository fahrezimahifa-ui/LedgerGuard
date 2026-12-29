"""Offline script to bake pure-JSON Basel credit artifacts (zero sklearn/pandas import at API boot).

Run once whenever model hyperparameters or portfolio generation seed changes:
    .venv\\Scripts\\python.exe backend/scripts/bake_credit_artifacts.py
"""

from __future__ import annotations

import json
import math
import sys
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "backend"))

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
SEGMENT_LGD = {"SME_MERCHANT": 0.35, "CORPORATE_CARD": 0.45, "BNPL_CONSUMER": 0.65}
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


def _compute_ks(y_true: np.ndarray, y_prob: np.ndarray) -> float:
    fpr, tpr, _ = roc_curve(y_true, y_prob)
    return float(np.max(np.abs(tpr - fpr)))


def _compute_psi(expected: np.ndarray, actual: np.ndarray, bins: int = 10) -> tuple[float, list[dict[str, Any]]]:
    quantiles = np.linspace(0, 1, bins + 1)
    edges = np.unique(np.quantile(expected, quantiles))
    edges[0] = 0.0
    edges[-1] = 1.0
    if len(edges) < 4:
        edges = np.linspace(0.0, 1.0, bins + 1)
    exp_counts, _ = np.histogram(expected, bins=edges)
    act_counts, _ = np.histogram(actual, bins=edges)
    eps = 1e-4
    exp_pct = np.clip(exp_counts / max(1, len(expected)), eps, 1.0)
    act_pct = np.clip(act_counts / max(1, len(actual)), eps, 1.0)
    contributions = (act_pct - exp_pct) * np.log(act_pct / exp_pct)
    buckets = [
        {
            "bucket": f"{edges[i]*100:.0f}%–{edges[i+1]*100:.0f}%",
            "baseline_pct": round(float(exp_pct[i] * 100), 2),
            "recent_pct": round(float(act_pct[i] * 100), 2),
            "psi_contribution": round(float(contributions[i]), 5),
        }
        for i in range(len(edges) - 1)
    ]
    return float(np.sum(contributions)), buckets


def _assign_grade(pd_score: float) -> str:
    if pd_score < 0.04:
        return "A"
    if pd_score < 0.08:
        return "B"
    if pd_score < 0.14:
        return "C"
    if pd_score < 0.24:
        return "D"
    if pd_score < 0.38:
        return "E"
    return "F"


def build_synthetic_portfolio(seed: int = 42, n_baseline: int = 3500, n_recent: int = 1500) -> pd.DataFrame:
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

    df = pd.concat(
        [_gen_cohort(n_baseline, "BASELINE", 0.0), _gen_cohort(n_recent, "RECENT", 1.0)],
        ignore_index=True,
    )
    df["borrower_code"] = [f"BRW-{i + 1:05d}" for i in range(len(df))]
    df["id"] = [f"LN-{i + 1:05d}" for i in range(len(df))]
    return df


def _export_hgb_trees(hgb: HistGradientBoostingClassifier) -> dict[str, Any]:
    """Export HistGradientBoostingClassifier binary trees into compact pure-JSON arrays."""
    baseline = float(np.ravel(hgb._baseline_prediction)[0])
    trees = []
    for stage in hgb._predictors:
        pred = stage[0]
        nodes = pred.nodes
        exported = []
        for n in nodes:
            if n["is_leaf"]:
                exported.append([1, round(float(n["value"]), 6)])
            else:
                exported.append(
                    [
                        0,
                        int(n["feature_idx"]),
                        round(float(n["num_threshold"]), 6),
                        int(n["left"]),
                        int(n["right"]),
                        1 if n["missing_go_to_left"] else 0,
                    ]
                )
        trees.append(exported)
    return {"baseline": round(baseline, 8), "trees": trees}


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


def main() -> None:
    df = build_synthetic_portfolio(seed=42, n_baseline=3500, n_recent=1500)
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

    test_prob_log = calibrated_model.predict_proba(X_test)[:, 1]
    test_prob_hgb = challenger_hgb.predict_proba(X_test)[:, 1]

    all_probs = calibrated_model.predict_proba(df[FEATURE_COLS])[:, 1]
    df["pd_score"] = np.round(all_probs, 5)
    df["lgd_rate"] = df["segment"].map(SEGMENT_LGD).astype(float)
    df["ead_usd"] = np.round(df["loan_amount_usd"] * (0.75 + 0.25 * df["credit_utilization"]), 2)
    df["expected_loss_usd"] = np.round(df["pd_score"] * df["lgd_rate"] * df["ead_usd"], 2)
    df["risk_grade"] = [_assign_grade(float(p)) for p in all_probs]

    cal_df = pd.DataFrame({"prob": test_prob_log, "actual": y_test})
    cal_df["bin"] = pd.qcut(cal_df["prob"], q=10, duplicates="drop")
    cal_curve = [
        {
            "predicted_pct": round(float(grp["prob"].mean() * 100.0), 2),
            "observed_pct": round(float(grp["actual"].mean() * 100.0), 2),
            "count": int(len(grp)),
        }
        for _, grp in cal_df.groupby("bin", observed=True)
    ]

    base_probs = df.loc[df["cohort"] == "BASELINE", "pd_score"].values
    recent_probs = df.loc[df["cohort"] == "RECENT", "pd_score"].values
    psi_total, psi_buckets = _compute_psi(base_probs, recent_probs, bins=10)
    psi_status = "STABLE" if psi_total < 0.10 else ("MONITOR" if psi_total < 0.25 else "DRIFT_ALERT")

    grade_rows = [
        {
            "grade": g,
            "count": int(len(sub := df[df["risk_grade"] == g])),
            "share_pct": round(float(len(sub) / len(df) * 100.0), 1),
            "avg_pd_pct": round(float(sub["pd_score"].mean() * 100.0), 2) if len(sub) else 0.0,
            "total_ead_usd": round(float(sub["ead_usd"].sum()), 2) if len(sub) else 0.0,
            "total_el_usd": round(float(sub["expected_loss_usd"].sum()), 2) if len(sub) else 0.0,
            "observed_default_pct": round(float(sub["defaulted"].mean() * 100.0), 2) if len(sub) else 0.0,
        }
        for g in ["A", "B", "C", "D", "E", "F"]
    ]
    seg_rows = [
        {
            "segment": seg,
            "count": int(len(sub := df[df["segment"] == seg])),
            "avg_pd_pct": round(float(sub["pd_score"].mean() * 100.0), 2),
            "lgd_pct": round(SEGMENT_LGD[seg] * 100.0, 1),
            "total_ead_usd": round(float(sub["ead_usd"].sum()), 2),
            "total_el_usd": round(float(sub["expected_loss_usd"].sum()), 2),
        }
        for seg in SEGMENTS
    ]
    total_ead = float(df["ead_usd"].sum())
    total_el = float(df["expected_loss_usd"].sum())

    # Export exact 5-fold Platt sigmoid parameters
    platt_folds = []
    for cc in calibrated_model.calibrated_classifiers_:
        est = cc.estimator
        sc = est.named_steps["scaler"]
        clf = est.named_steps["clf"]
        cal = cc.calibrators[0]
        platt_folds.append(
            {
                "mean": [round(float(v), 10) for v in sc.mean_],
                "scale": [round(float(v), 10) for v in sc.scale_],
                "coef": [round(float(v), 10) for v in clf.coef_[0]],
                "intercept": round(float(clf.intercept_[0]), 10),
                "a": round(float(cal.a_), 10),
                "b": round(float(cal.b_), 10),
            }
        )

    hgb_json = _export_hgb_trees(challenger_hgb)

    # Parity verification against sklearn on sample rows
    max_log_diff = 0.0
    max_hgb_diff = 0.0
    for i in range(25):
        xv = [float(v) for v in X_test.iloc[i].values]
        sk_log = float(test_prob_log[i])
        fold_probs = []
        for f in platt_folds:
            z = f["intercept"] + sum(((xv[j] - f["mean"][j]) / f["scale"][j]) * f["coef"][j] for j in range(len(xv)))
            # sklearn _SigmoidCalibration takes decision_function z -> expit(-(a * z + b))
            cal_p = 1.0 / (1.0 + math.exp(max(-50.0, min(50.0, f["a"] * z + f["b"]))))
            fold_probs.append(cal_p)
        pure_log = sum(fold_probs) / len(fold_probs)
        max_log_diff = max(max_log_diff, abs(sk_log - pure_log))

        sk_hgb = float(test_prob_hgb[i])
        pure_hgb = _eval_hgb_json(hgb_json, xv)
        max_hgb_diff = max(max_hgb_diff, abs(sk_hgb - pure_hgb))

    print(f"Parity check: max_log_diff={max_log_diff:.2e}, max_hgb_diff={max_hgb_diff:.2e}")
    assert max_log_diff < 1e-5, f"Platt sigmoid parity mismatch: {max_log_diff}"
    assert max_hgb_diff < 1e-4, f"HGB tree parity mismatch: {max_hgb_diff}"

    # Compact histogram of borrower PD scores for live Policy Cutoff / Macro Stress simulator
    pd_arr = df["pd_score"].to_numpy(dtype=float)
    ead_arr = df["ead_usd"].to_numpy(dtype=float)
    lgd_arr = df["lgd_rate"].to_numpy(dtype=float)
    def_arr = df["defaulted"].to_numpy(dtype=int)
    # 50 crisp quantile/uniform PD bins [0..1] (2% steps)
    policy_bins = []
    for k in range(50):
        lo, hi = k * 0.02, (k + 1) * 0.02
        mask = (pd_arr >= lo) & (pd_arr < (hi if k < 49 else 1.01))
        if np.any(mask):
            policy_bins.append(
                {
                    "pd_mid": round((lo + hi) / 2.0, 3),
                    "count": int(mask.sum()),
                    "defaults": int(def_arr[mask].sum()),
                    "ead_usd": round(float(ead_arr[mask].sum()), 2),
                    "el_usd": round(float((pd_arr[mask] * lgd_arr[mask] * ead_arr[mask]).sum()), 2),
                }
            )

    out_path = REPO_ROOT / "backend" / "app" / "risk" / "credit_artifacts.json"
    artifact = {
        "schema_version": 2,
        "feature_cols": FEATURE_COLS,
        "raw_logreg": {
            "mean": [round(float(v), 10) for v in scaler.mean_],
            "scale": [round(float(v), 10) for v in scaler.scale_],
            "coef": [round(float(v), 10) for v in raw_logreg.coef_[0]],
            "intercept": round(float(raw_logreg.intercept_[0]), 10),
        },
        "platt_folds": platt_folds,
        "hgb_challenger": hgb_json,
        "policy_bins": policy_bins,
        "summary_payload": {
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
        },
    }
    out_path.write_text(json.dumps(artifact, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {out_path} ({out_path.stat().st_size:,} bytes)")


if __name__ == "__main__":
    main()
