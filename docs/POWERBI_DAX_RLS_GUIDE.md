# Power BI Semantic Layer, DAX & Row-Level Security (RLS) Guide

`LedgerGuard` exports three clean **Gold-tier CSV marts** directly from `/api/exports/{mart}.csv` (also accessible via the **Integrity & Exports** tab in the console):

1. `gold_ledger_transactions.csv` — immutable double-entry payment, settlement, fee, and fraud-scored journal entries.
2. `gold_credit_portfolio_risk.csv` — 5,000-borrower Basel II/III portfolio scored with `PD`, `LGD`, `EAD`, `Expected Loss`, risk grade (`A–F`), cohort (`BASELINE` / `RECENT`), and observed default indicator.
3. `gold_fraud_alerts.csv` — NetworkX-detected circular laundering rings, smurfing bursts, and shared-device mule hubs.

---

## 1. Recommended Star Schema

Create a small lookup table `dim_country` (`ID`, `US`, `SG`) and `dim_date` (`Date` calendar table spanning transaction dates) and connect relationships as **one-to-many, single direction**:

```text
dim_country[country] (1) ────> (*) gold_credit_portfolio_risk[country]
dim_date[date]       (1) ────> (*) gold_ledger_transactions[tx_date]
```

Disable Power BI auto-date/time (`File -> Options -> Data Load`) to keep the semantic model lean.

---

## 2. Core DAX Measures

Create a dedicated `_Measures` table and add these production-ready measures:

```dax
-- Payment Core & Revenue
Net Settlement Volume =
CALCULATE(
    SUM(gold_ledger_transactions[amount_usd]),
    gold_ledger_transactions[entry_type] IN {"TRANSFER", "SETTLEMENT"}
)

Platform Fee Revenue =
SUM(gold_ledger_transactions[fee_usd])

Fee Take Rate (bps) =
DIVIDE([Platform Fee Revenue], [Net Settlement Volume], 0) * 10000

Flagged Transfer Share % =
DIVIDE(
    CALCULATE(
        COUNTROWS(gold_ledger_transactions),
        gold_ledger_transactions[fraud_flag] = TRUE()
    ),
    COUNTROWS(gold_ledger_transactions),
    0
)

-- Basel Credit Risk Portfolio
Total EAD =
SUM(gold_credit_portfolio_risk[ead_usd])

Total Expected Loss =
SUM(gold_credit_portfolio_risk[expected_loss_usd])

Expected Loss Rate (bps) =
DIVIDE([Total Expected Loss], [Total EAD], 0) * 10000

Weighted Avg PD % =
DIVIDE(
    SUMX(
        gold_credit_portfolio_risk,
        gold_credit_portfolio_risk[pd_score] * gold_credit_portfolio_risk[ead_usd]
    ),
    [Total EAD],
    0
)

Observed Default Rate % =
AVERAGE(gold_credit_portfolio_risk[defaulted])

High-Risk Exposure Share % =
DIVIDE(
    CALCULATE(
        [Total EAD],
        gold_credit_portfolio_risk[risk_grade] IN {"D", "E", "F"}
    ),
    [Total EAD],
    0
)

-- Fraud Graph Operations
Open Fraud Exposure =
CALCULATE(
    SUM(gold_fraud_alerts[total_exposure_usd]),
    gold_fraud_alerts[status] = "OPEN"
)

Critical Ring Alerts =
CALCULATE(
    COUNTROWS(gold_fraud_alerts),
    gold_fraud_alerts[pattern_type] = "CIRCULAR_RING",
    gold_fraud_alerts[severity] = "CRITICAL"
)
```

---

## 3. Row-Level Security (RLS) Roles

In **Modeling -> Manage Roles**, configure regional access controls so underwriting teams only view borrowers within their jurisdiction:

- **Role `Indonesia_Risk_Desk`** on table `dim_country`:
  ```dax
  [country] = "ID"
  ```
- **Role `Singapore_Risk_Desk`** on table `dim_country`:
  ```dax
  [country] = "SG"
  ```
- **Role `US_Risk_Desk`** on table `dim_country`:
  ```dax
  [country] = "US"
  ```
- **Role `Dynamic_Email_Mapping`** (when paired with a `sec_user_country` bridge table containing `user_email` and `country`):
  ```dax
  [country] IN CALCULATETABLE(
      VALUES(sec_user_country[country]),
      sec_user_country[user_email] = USERPRINCIPALNAME()
  )
  ```
- **Role `Global_CRO`**: no filter (full visibility across `ID`, `US`, and `SG`).

Test every role via **Modeling -> View as** before publishing to Power BI Service.
