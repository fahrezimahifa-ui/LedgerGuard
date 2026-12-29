# LedgerGuard: Architecture, Mathematical Foundations & Design Decisions

This handbook documents the engineering architecture, concurrency invariants, cryptographic webhook protocol, graph anomaly algorithms, Basel II/III credit risk math, and **12 Architecture Decision Records (ADRs)** behind **LedgerGuard**.

---

## 1. System Architecture

```mermaid
flowchart LR
    UI["Next.js 15 Ops Console\n(Porcelain Light Mode,\nTypeScript, Recharts, SVG Graph)"]
    API["FastAPI Async Core\n(Ledger, Fraud, Credit, Webhooks)"]
    RL["Sliding-Window Rate Limiter\n(Redis Lua / Memory Fallback)"]
    PG[("PostgreSQL 16 (Prod/CI)\nSQLite WAL (Local Dev)\nInteger Cents Double-Entry")]
    Q["Async Event Queue & DLQ\n(Redis List / asyncio.Queue)"]
    FG["NetworkX Fraud Graph\n(Cycles, Smurfing, Mule Hubs)"]
    CR["Basel Credit Risk Engine\n(Calibrated Logistic + HGB,\nPD/LGD/EAD, PSI Drift)"]
    WH["HMAC-SHA256 Webhook\nDispatcher & Simulator"]

    UI --> API
    API --> RL
    API --> PG
    API --> Q
    Q --> WH
    PG --> FG
    CR --> API
```

---

## 2. Double-Entry ACID Locking & Deadlock-Free Concurrency

Every transfer between wallets or merchants executes strictly inside a single database transaction with **lexicographical canonical account locking**. If Thread 1 requests `A -> B` and Thread 2 simultaneously requests `B -> A`, both acquire row locks in exact sorted order (`A`, then `B`, plus `ACC-FEE-REV` when `fee_cents > 0`), mathematically eliminating AB-BA lock-order deadlocks.

```mermaid
sequenceDiagram
    participant C1 as Client 1 (A -> B)
    participant C2 as Client 2 (B -> A)
    participant API as FastAPI Ledger
    participant DB as Postgres / SQLite WAL

    C1->>API: POST /api/transfers (Idempotency-Key: k1)
    C2->>API: POST /api/transfers (Idempotency-Key: k2)
    API->>DB: Lookup IdempotencyRecord (exact replay -> 200, mismatch -> 409)
    API->>DB: SELECT accounts WHERE id IN (sorted([A,B,FEE])) ORDER BY id ASC FOR UPDATE
    Note over DB: Both transactions lock A before B (no deadlock!)
    API->>API: Verify balance_cents >= amount + fee & sum(DR) == sum(CR)
    API->>DB: Insert JournalEntry + LedgerLines + IdempotencyRecord & COMMIT
    API-->>C1: 201 Created
    API-->>C2: 201 Created
```

### Double-Entry Conservation Invariant

All monetary values are stored as signed 64-bit integer minor units (USD cents). For every journal entry $j$ with lines $\mathcal{L}_j$:

$$\sum_{l \in \mathcal{L}_j,\, \text{dir}(l)=\text{DEBIT}} \text{amount\_cents}(l) \;=\; \sum_{l \in \mathcal{L}_j,\, \text{dir}(l)=\text{CREDIT}} \text{amount\_cents}(l)$$

Across the entire ledger, the global trial balance delta must always remain exactly zero:

$$\Delta = \sum_{l \in \mathcal{L}_{\text{all}}} \mathbf{1}_{[\text{DR}]}(l)\,a_l \;-\; \sum_{l \in \mathcal{L}_{\text{all}}} \mathbf{1}_{[\text{CR}]}(l)\,a_l = 0$$

And every account's materialized `balance_cents` must match its derived historical posting sum:

$$B_{\text{mat}}(i) = \sum_{l:\,\text{acc}(l)=i,\,\text{CR}} a_l - \sum_{l:\,\text{acc}(l)=i,\,\text{DR}} a_l$$

*Note on accounting convention:* Customer wallets and merchant balances are modeled as platform **liability** accounts (bank-ledger convention). A `CREDIT` increases what the platform owes the wallet holder; a `DEBIT` reduces it.

---

## 3. Redis Atomic Sliding-Window Rate Limiter

Rather than using non-atomic `GET` + `INCR` counters (which suffer from boundary bursts and race conditions), `LedgerGuard` executes a single atomic **Redis Lua script** backed by a Sorted Set (`ZSET`):

1. `ZREMRANGEBYSCORE key 0 (now_ms - window_ms)` removes expired timestamps.
2. `ZCARD key` counts active requests inside the rolling window $[t - W, t]$.
3. If `count < limit`, insert unique member `now_ms-rand` via `ZADD` and refresh `PEXPIRE`; otherwise return HTTP `429` with exact `Retry-After`.

When `LEDGERGUARD_REDIS_URL` is unset in zero-dependency local development, an `asyncio.Lock`-guarded `deque` reproduces the exact sliding-window semantics and response headers (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`).

---

## 4. Webhook HMAC-SHA256 Signing & DLQ State Machine

```mermaid
stateDiagram-v2
    [*] --> PENDING : Event created & signed
    PENDING --> DELIVERED : HTTP 2xx
    PENDING --> RETRYING : 5xx / Timeout (attempt < 3)
    RETRYING --> DELIVERED : HTTP 2xx
    RETRYING --> RETRYING : Exponential backoff (0.5s, 1s)
    RETRYING --> DLQ : attempts == max_attempts (3)
    DLQ --> PENDING : Operator Replay (fresh timestamp + HMAC)
```

Every outbound webhook signs the timestamped envelope using **HMAC-SHA256**:

$$\text{sig} = \text{HMAC-SHA256}\big(K_{\text{secret}},\; t \mathbin{\Vert} \text{"."} \mathbin{\Vert} \text{payload\_json}\big)$$

The header `X-LedgerGuard-Signature: t=<unix>,v1=<hex>` is verified in **constant time** (`hmac.compare_digest`) to eliminate timing side-channel leaks.

---

## 5. Fraud Graph Anomaly Engine (`NetworkX`)

```mermaid
flowchart TD
    J["Posted Journal Entries\n(excl. Treasury & Fee GL)"] --> G["Directed Weighted Graph\nG = (V, E, w)"]
    G --> C["Simple Cycle Enumeration\nlength 3–5 (Laundering Rings)"]
    G --> S["Structuring Burst Scan\n>=4 transfers in [$800, $999]"]
    G --> M["Device Fingerprint Clustering\n>=3 accounts sharing device_id"]
    G --> P["PageRank & Betweenness Centrality"]
    C --> SC["Node Risk Score (0–100)\n& FraudAlert Persistence"]
    S --> SC
    M --> SC
    P --> SC
```

PageRank models fund-concentration centrality over directed payment flows:

$$\text{PR}(v) = \frac{1 - d}{|V|} + d \sum_{u \in N^-(v)} \text{PR}(u)\,\frac{w_{u \to v}}{\sum_{k \in N^+(u)} w_{u \to k}}, \quad d = 0.85$$

Three complementary AML typologies are evaluated simultaneously:
1. **Circular Laundering Rings:** Closed loops of length 3–5 (`nx.simple_cycles(G, length_bound=5)`), canonically rotated to eliminate duplicate permutations.
2. **Smurfing / Structuring Bursts:** Repeated outgoing transfers clustered just under a $1,000 reporting threshold (`$800–$999`).
3. **Shared-Device Mule Hubs:** Multiple distinct accounts sharing an identical non-clean `device_fingerprint` funneling funds into a single cashout hub.

---

## 6. Basel II/III Credit Risk Scoring & PSI Drift

```mermaid
flowchart LR
    P["5,000-Borrower Portfolio\n(3,500 Baseline + 1,500 Recent)"] --> T["Train/Test Split\n(Baseline Only, Stratified)"]
    T --> L["Calibrated Logistic Scorecard\n(StandardScaler + Platt Sigmoid)"]
    T --> H["HistGradientBoosting\nChallenger Model"]
    L --> M["Evaluation:\nROC-AUC, PR-AUC, KS, Brier,\n10-Bin Calibration Curve"]
    L --> D["PSI Drift Monitor\n(Baseline vs Recent Cohort)"]
    L --> EL["Basel Expected Loss:\nEL = PD × LGD × EAD"]
```

### Core Quantitative Formulas

- **Basel Expected Loss:**
  $$\text{EL} = \text{PD} \times \text{LGD}_{\text{segment}} \times \text{EAD}, \quad \text{EAD} = \text{Loan} \times (0.75 + 0.25 \cdot \text{Utilization})$$
  Collateral-adjusted segment LGDs: `SME_MERCHANT = 35%`, `CORPORATE_CARD = 45%`, `BNPL_CONSUMER = 65%`.

- **Kolmogorov–Smirnov (KS) Statistic:**
  $$\text{KS} = \max_{\tau} \big|\text{TPR}(\tau) - \text{FPR}(\tau)\big|$$

- **Brier Score (Probability Calibration):**
  $$\text{BS} = \frac{1}{N} \sum_{i=1}^{N} (\hat{p}_i - y_i)^2$$

- **Population Stability Index (PSI):**
  $$\text{PSI} = \sum_{b=1}^{B} \left(a_b - e_b\right) \ln\!\left(\frac{a_b}{e_b}\right)$$
  Standard banking governance thresholds: `< 0.10` Stable, `0.10–0.25` Monitor, `> 0.25` Drift Alert.

- **Exact Additive Log-Odds Feature Attribution:** Because the primary scorecard is a standardized logistic model, each borrower's decision decomposes cleanly without opaque approximations: $\phi_j = z_j \cdot \beta_j$.

---

## 7. Architecture Decision Records (ADRs)

| ADR | Decision | Rejected Alternative | Rationale |
| :--- | :--- | :--- | :--- |
| **ADR-01** | Integer minor units (`BIGINT` cents) | `FLOAT` / `DOUBLE` | Eliminates IEEE-754 rounding drift (`0.1 + 0.2 != 0.3`). |
| **ADR-02** | Lexicographical account locking order | Locking `source` then `dest` | Mathematically prevents AB-BA deadlocks during concurrent bidirectional swaps. |
| **ADR-03** | Persist `IdempotencyRecord` in same DB tx | Redis-only idempotency cache | Guarantees atomicity even if cache restarts or evicts mid-flight. |
| **ADR-04** | Canonical SHA-256 request hash check | Returning cached response blindly | Rejects accidental/malicious key reuse with modified amounts (`409 Conflict`). |
| **ADR-05** | Dual-mode DB (Postgres `FOR UPDATE` + SQLite WAL) | Postgres-only hard failure | Real Postgres 16 in Docker/CI/Cloud while keeping instant local & demo startup. |
| **ADR-06** | Redis Lua sorted-set sliding window | `GET` + `INCR` fixed window | Atomic execution with zero boundary-burst loopholes. |
| **ADR-07** | Constant-time `hmac.compare_digest` | Plain `==` string equality | Prevents timing side-channel signature recovery. |
| **ADR-08** | Fresh Unix timestamp on DLQ replay | Reusing expired original header | Ensures recovered downstream receivers accept legitimate replays without disabling replay-window checks. |
| **ADR-09** | Internal webhook loopback simulator | External third-party mock sites | Enables deterministic offline retry/DLQ/replay verification in UI and pytest. |
| **ADR-10** | Server-side deterministic SVG graph layout | Random client force-simulation | Zero layout jitter, instant crisp render, `0.00` CLS on desktop and mobile. |
| **ADR-11** | Calibrated Logistic + HGB Challenger (Scikit-Learn) | Heavy C++/MSVC-dependent libraries | Zero build failures on Windows Python 3.13, transparent additive log-odds explanations, banking-standard interpretability. |
| **ADR-12** | Porcelain light-mode Ops Console | Dark neon terminal | Intentional aesthetic contrast alongside dark-mode `FinPulse-OS`, matching Stripe/Mercury clearinghouse ergonomics. |

---

## 8. Honest Limitations

- **Single-Currency Ledger Settlement:** Native posting currency is USD cents; the `USD/IDR` header toggle performs deterministic FX display conversion (`15,850 IDR/USD`) rather than multi-currency FX spot hedging.
- **Synthetic Credit Portfolio:** Borrower loan records are procedurally generated with realistic credit correlations and controlled cohort drift; real production deployment requires replacing the generator with bureau/core-banking extracts and periodic recalibration.
- **Local Single-Node Lock:** Under the SQLite WAL fallback, async writes serialize via an in-process `asyncio.Lock`. Multi-worker horizontal scaling requires PostgreSQL (`FOR UPDATE`) and Redis (`REDIS_URL`), both wired in `docker-compose.yml` and `.github/workflows/ci.yml`.
- **In-Process Fraud Rescan:** For demonstration clarity, fraud graph detection scans on demand over the active relational ledger; high-volume production rails should stream events to an incremental graph store or OLAP replica.
- **Role Switcher Auth Boundary:** In v2.0, the `X-Actor-Role` header supports interactive Maker-Checker workflow demos (`Operator` / `Risk Analyst` / `Approver`) without an external OIDC/JWT identity provider.

---

## 9. v2.0 Frontier Upgrade Summary *(2026-12-29)*

- **Zero-ML Runtime Inference (`credit_artifacts.json`):** `backend/scripts/bake_credit_artifacts.py` pre-bakes exact Platt-calibrated Logistic and HistGradientBoosting model parameters into `60,496 bytes` of pure JSON (`max_log_diff = 1.13e-11`, `max_hgb_diff = 5.17e-07`), removing `sklearn` and `pandas` from runtime startup. Cold boot `/api/health` dropped from `7,901.1 ms` to `3,595.1 ms` (**2.2×** faster), while `nx.pagerank` lazily imports `numpy`/`scipy` only on the first fraud graph scan (`~625 ms` warm-disk cold import, `~40 ms` warm).
- **Closed-Loop Accounting & Compliance (`routes_v2.py`):** Added `ACC-ESCROW` two-phase holds (release/reverse), Maker-Checker approval queue (`>= $25,000` with `Maker != Checker` `403`), account freeze/unfreeze (`423`), immutable `AuditEvent` log, configurable `FraudRuleConfig`, read-only `GET /api/fraud/graph` + explicit `POST /api/fraud/rescan`, HMAC default `tolerance_sec=300`, `trust_proxy_headers=False` default, SQLite `PRAGMA wal_checkpoint(TRUNCATE)` on startup (`4.2 MB -> 0 B`), bank clearing CSV reconciliation, SAR `.md`/`.json` export, policy cutoff & macro stress simulation, SQL-backed `credit_portfolio_risk.csv` export, webhook CRUD + secret rotation + async retry polling, and `GET /api/stream` SSE broker.
- **Lightweight Porcelain UI (Zero Recharts):** Uninstalled `recharts` (`-40` packages / `394 KB`) and built bespoke inline SVG charts (`DriversSvg`, `CalibrationSvg`, `PsiDriftSvg`). Production `next build` serves `/` at `21.6 kB` (`125 kB` First Load JS), **desktop CLS `0.0001`**, tablet CLS `0.0015` (vs `0.0340`), mobile CLS `0.0033` (vs `0.0868`), zero console/page/network errors. Added `Cmd+K` palette, `?` metric explainers, URL `?tab=` deep-linking, and tucked chaos/stress harnesses into the `LabDrawer`.
- **Verification:** `22/22 pytest` passed (`backend/tests/test_v2_frontier.py` covers all closed-loop invariants). Split-origin CSP `connect-src` fixed in `frontend/next.config.ts`; single-container Docker proxy fixed via `INTERNAL_API_PROXY_URL="http://127.0.0.1:8000"` in `Dockerfile.vercel` and `LEDGERGUARD_TRUST_PROXY_HEADERS="true"` in `docker/entrypoint.sh`.
