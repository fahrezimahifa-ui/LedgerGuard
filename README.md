# LedgerGuard

**Double-Entry ACID Payment Core, Real-Time Fraud Graph Engine, Calibrated Basel PD/LGD Credit Risk Workbench & HMAC Webhook Operations Platform**

![LedgerGuard Overview and Double-Entry Ledger](docs/screenshots/overview-ledger.png)

`LedgerGuard` is an end-to-end, cross-domain FinTech systems & risk engineering platform combining **OLTP Distributed Backend Engineering (`FastAPI + PostgreSQL 16 + Redis 7`)**, **Zero-ML-Dependency Fraud & Credit Risk Engines (`pure-Python PageRank/Brandes/DFS graph + pure-JSON calibrated Logistic/HGB inference`)**, and a **Crisp Light-Mode Operations Console (`Next.js 15 + TypeScript + Tailwind v4 + custom inline SVG charts + kinetic motion`)**.

Designed as the architectural counterpart to [`FinPulse-OS`](https://github.com/fahrezimahifa-ui/FinPulse-OS) (dark-mode OLAP quantitative research terminal), `LedgerGuard` proves transactional integrity, deadlock-free concurrency, cryptographic webhook reliability, and banking-grade credit risk governance.

> **Deep-Dive Handbook:** Read [**docs/ARCHITECTURE_AND_THEORY.md**](docs/ARCHITECTURE_AND_THEORY.md) for the complete system architecture, 5 Mermaid diagrams, LaTeX math (conservation invariants, Redis Lua sliding window, PageRank, KS, Brier, PSI, Basel `EL = PD × LGD × EAD`), **12 Architecture Decision Records (ADRs)**, and honest limitations. For BI semantic modeling, see [**docs/POWERBI_DAX_RLS_GUIDE.md**](docs/POWERBI_DAX_RLS_GUIDE.md).

---

## Architecture

```mermaid
flowchart LR
    UI["Next.js 15 Ops Console\n(Porcelain Light Mode,\nTypeScript, Custom SVG Charts)"]
    API["FastAPI Async Core\n(Ledger, Fraud, Credit, Webhooks)"]
    RL["Sliding-Window Rate Limiter\n(Redis Lua / Memory Fallback)"]
    PG[("PostgreSQL 16 (Prod/CI)\nSQLite WAL (Local Dev)\nInteger Cents Double-Entry")]
    Q["Async Event Queue & DLQ\n(Redis List / asyncio.Queue)"]
    FG["Pure-Python Fraud Graph\n(PageRank, Brandes, Cycles, Mule Hubs)"]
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

### Key Layers
- **Double-Entry ACID Ledger Core (`backend/app/core/ledger.py`):** Signed 64-bit integer minor units (`BIGINT` cents, zero floating-point drift), canonical lexicographical locking order (eliminating AB-BA deadlocks), PostgreSQL `SELECT ... FOR UPDATE` row locking (with SQLite WAL fallback for zero-dependency local dev), atomic `Idempotency-Key` persistence (`201 Created`, `200 OK` replay, `409 Conflict` on tampered payload), and live full Trial Balance reconciliation (`ΣDR == ΣCR`, `Δ = $0.00`).
- **Redis Lua Rate Limiter, Async Queue & HMAC Webhooks (`backend/app/core/`):** Atomic Sorted-Set sliding-window Lua script with `X-RateLimit-*` headers and `429 Retry-After`, async queue + exponential retry + Dead-Letter Queue (DLQ), constant-time `hmac.compare_digest` HMAC-SHA256 signature verification, and 1-click DLQ replay with refreshed timestamps.
- **Fraud Graph Anomaly Engine (`backend/app/risk/fraud_graph.py`):** Zero-dependency pure-Python directed weighted graph engine over live posted transfers detecting **circular laundering rings** (canonical bounded DFS, length 3–5), **smurfing/structuring bursts** (`$800–$999` sub-threshold splits), and **shared-device mule fan-in hubs** using exact weighted Power-Iteration PageRank and Brandes betweenness centrality with write-versioned read caching (zero `networkx`/`scipy`/`numpy` runtime imports).
- **Basel II/III Credit Risk & Drift Workbench (`backend/app/risk/credit_pd.py`):** 5,000-borrower portfolio (`3,500` baseline + `1,500` stressed recent cohort), Platt-calibrated `LogisticRegression` scorecard benchmarked against `HistGradientBoostingClassifier`, served via pre-baked pure-JSON artifacts (`backend/app/risk/credit_artifacts.json`, `60.5 KB`, zero `sklearn`/`pandas` runtime imports), decile calibration reliability curve, Population Stability Index (`PSI`), policy cutoff & macro stress simulator (`POST /api/credit/policy-simulate`), collateral-adjusted `LGD`, `EAD`, `Expected Loss`, real-time underwriting scorer, and ledger-linked loan origination (`POST /api/credit/originate`).
- **Closed-Loop Governance, Holds & Operations (`backend/app/api/routes_v2.py`):** Pre-posting risk gate returning `202` for escrow holds (`ACC-ESCROW` two-phase release/reverse) or Maker-Checker approvals (`>= $25,000` with `Maker != Checker` enforcement), account freeze/unfreeze (`423 Locked`), live SQL running statements, bank clearing CSV reconciliation, configurable fraud rule thresholds, SAR `.md`/`.json` export, immutable audit trail, webhook endpoint CRUD + secret rotation + async exponential backoff retries, and in-process SSE event streaming (`GET /api/stream`).
- **Porcelain Light-Mode FinTech Console (`frontend/`):** Stripe/Mercury-inspired Next.js 15 console across 7 synchronized URL-addressable views (`?tab=`) with zero Recharts dependencies, `USD` / `IDR` FX display toggle (`15,850 IDR/USD`), `Cmd+K` command palette, inline `?` metric explainers, Role Switcher demo toggle (`Operator` / `Risk Analyst` / `Approver`), SSE live status, Chaos & Simulation Lab slide-over drawer (housing the 20-tx ACID burst, 15-req rate-limit probe, and ring injector), interactive SVG network graph with SAR export, live underwriting sliders, HMAC tamper verifier, and 1-click Power BI Gold CSV exports.

---

## Console Showcase

| Accounts, Statements & CSV Reconciliation | Transaction Risk & Mule Graph |
| :---: | :---: |
| ![Accounts and GL](docs/screenshots/accounts-gl.png) | ![Fraud Graph](docs/screenshots/fraud-graph.png) |

| Basel Credit Risk & Policy Stress | Maker-Checker Approvals & Escrow Holds |
| :---: | :---: |
| ![Basel Credit Risk](docs/screenshots/credit-risk.png) | ![Approvals and Holds](docs/screenshots/approvals-holds.png) |

| Webhooks, HMAC Verifier & Rate Limiter | Integrity Audit & Power BI Exports |
| :---: | :---: |
| ![Webhooks and Rate Limits](docs/screenshots/webhooks-ops.png) | ![Integrity and BI Exports](docs/screenshots/integrity-exports.png) |

---

## v2.0 Frontier Upgrade Summary *(2026-12-29, `feat/v2-frontier`)*

| Metric | v1.0.0 Baseline | v2.0 Frontier | Change |
| :--- | :---: | :---: | :---: |
| **Runtime ML / Graph Deps** | `sklearn` + `pandas` + `networkx` + `scipy` + `numpy` | **Zero runtime ML/graph deps** (pure-JSON credit `60.5 KB` + pure-Python PageRank/Brandes/DFS) | `~400 MB` lighter image; `app.api.routes` import `2.8×` faster (`1,621 ms -> 574 ms`) |
| **`GET /api/fraud/graph` (cold / warm)** | `~622 ms` cold (`nx.pagerank` lazy `scipy`) | **`17.5 ms` cold / `3.84 ms` warm** (`2.0 KB` gzip) | **`35.5×`** faster cold, zero `scipy` spike |
| **`GET /api/overview` / `/api/credit/summary`** | `26.4 ms` / `13.9 ms` | **`2.95 ms` / `2.95 ms` warm** (versioned snapshot + GZip) | **`4.7×–8.9×`** faster; `~80%` smaller payloads |
| **Frontend Chart Bundle & Motion** | `recharts` (`+40` pkgs / `394 KB`) | Custom interactive inline SVG + gliding tooltips, custom `KineticSlider`, gliding nav pill | Removed `recharts`, `0` vulnerabilities |
| **Next.js Production `/` Route** | `~16 kB` (`119 kB` w/ 5 tabs) | `22.7 kB` (`126 kB` First Load JS w/ 7 tabs + SSE + `⌘K` + Lab + kinetic motion) | Visited tabs stay mounted (`0 ms` re-switches) |
| **Desktop / Tablet / Mobile CLS** | `0.0084` / `0.0340` / `0.0868` | **`0.0001` / `0.0001` / `0.0002`** | Up to **`434×`** cleaner (near-zero shift) |
| **SQLite WAL & Pragmas** | `4.2 MB` WAL growth | `0 B` (`wal_checkpoint(TRUNCATE)` + `mmap_size=64MB`, `cache_size=32MB`, `temp_store=MEMORY`) | Clean zero-bloat startup |
| **Automated Test Suite (`pytest`)** | `11/11` | **`22/22`** | Double coverage w/ closed-loop v2 invariants |
| **Production Browser Errors** | — | **`0` console / `0` page / `0` failed requests** | Verified via `next start` Playwright QA (both reduced & live motion) |

> **Honest Notes:** The Role Switcher (`Operator` / `Risk Analyst` / `Approver`) passes `X-Actor-Role` for interactive Maker-Checker workflow demonstration rather than enforcing external JWT/SSO authentication. Offline credit artifact re-baking (`backend/scripts/bake_credit_artifacts.py`) uses `backend/requirements-offline.txt` and is never required at runtime.

---

## Verified Metrics *(2026-12-20 / v2.0 2026-12-29)*

- **Automated Test Suite (`pytest -v`):** **`22/22` passed** (trial balance conservation, idempotency replay & 409 conflict, insufficient-funds guard, 30-way parallel bidirectional concurrency with zero deadlocks, fraud graph read-only safety & detection of all 3 typologies, live ring injection, pure-JSON credit parity & monotonic risk scoring, policy stress simulation, HMAC replay-window `300s` enforcement & DLQ replay, sliding-window 429 enforcement, escrow hold release/reverse, Maker-Checker `Maker != Checker` `403`, account freeze `423`, CSV reconciliation, webhook CRUD, SAR export, and Gold CSV exports).
- **Docker `k6` Load Test (`PostgreSQL 16 + Redis 7`, `docker compose --profile loadtest run --rm k6`):** **`999` requests in `20.2 s` (`49.5 req/s`, `p95 = 251.85 ms`)**, **`100.00%` checks (`1001/1001`)**, **`19/19` idempotent replays** (`1× 201`, `19× 200` via `pg_advisory_xact_lock`), **`0` `500` / unique-constraint errors**, post-run audit **`balanced=True`, `delta_cents=0`, `accounts_mismatched=0`**.
- **Local Concurrency Benchmark (`loadtest/run_local_benchmark.py`):** **`100` concurrent requests** (`80` unique bidirectional swaps + `20` identical-key duplicates) completed in **`2.12 s` (`47.1 req/s`)**, exact duplicate handling (`1× 201`, `19× 200 replay`), `80/80` unique swaps posted, post-run audit **`balanced=True`, `delta_cents=0`, `accounts_mismatched=0`**.
- **Fraud Graph Snapshot:** `17` non-system accounts, `19` directed edges, `1` 4-hop circular laundering ring, `1` smurfing structuring burst, `1` shared-device mule hub cluster (`$84,905.00` total flagged exposure).
- **Basel Credit Portfolio (`5,000` loans):** Calibrated Scorecard **`ROC-AUC 0.7993`**, **`PR-AUC 0.4419`**, **`KS 48.55%`**, **`Brier 0.1098`** (vs HGB Challenger `ROC-AUC 0.7721`), **`PSI 0.1630` (`MONITOR`)** (`15.58% -> 22.22%` cohort shift), **`$68.67M` EAD**, **`$3.95M` Expected Loss (`574.6 bps`)**.

---

## Side-by-Side Port Map (Zero Conflict with `FinPulse-OS`)

| Service | `FinPulse-OS` | `LedgerGuard` |
| :--- | :---: | :---: |
| **Next.js Frontend** | `http://localhost:3000` | `http://localhost:3001` |
| **FastAPI Backend** | `http://127.0.0.1:8000` | `http://127.0.0.1:8001` |
| **PostgreSQL (host)** | — | `localhost:5433` |
| **Redis (host)** | — | `localhost:6380` |

Both projects can run simultaneously locally or via Docker Compose with zero port or volume collisions.

---

## Quickstart

### Option A — Local Development (Zero External Services)
```bash
# 1. Python environment & FastAPI backend (SQLite WAL + in-memory sliding window fallback)
python -m venv .venv
.\.venv\Scripts\Activate.ps1            # macOS/Linux: source .venv/bin/activate
pip install -r backend/requirements.txt

cd backend && python -m pytest -v && cd ..
uvicorn app.main:app --app-dir backend --reload --port 8001

# 2. Next.js Ops Console (http://localhost:3001)
cd frontend && npm install && npm run dev

# 3. Run local concurrency benchmark (with backend running)
python loadtest/run_local_benchmark.py
```

### Option B — Full Production Stack (PostgreSQL 16 + Redis 7 + Docker Compose + k6)
```bash
# Start Postgres 16, Redis 7, FastAPI backend, and Next.js console
docker compose up --build -d

# Run k6 distributed concurrency & idempotency load test
docker compose --profile loadtest run --rm k6
```

### Option C — Cloud Deployment (Render + Vercel)
1. **Backend (Render):** Create a **New -> Blueprint** pointing to this repo. Render reads [`render.yaml`](render.yaml) and builds [`Dockerfile.backend`](Dockerfile.backend). Optionally attach managed Postgres and Redis via `LEDGERGUARD_DATABASE_URL` and `LEDGERGUARD_REDIS_URL`.
2. **Frontend (Vercel):** Import the repo with Root Directory set to `frontend/` and set `NEXT_PUBLIC_API_URL` to your Render API URL.

---

## Core API Endpoints

| Endpoint | Description |
| :--- | :--- |
| `GET /api/health` | Runtime mode, DB dialect, rate-limiter/queue backends, and trial-balance status |
| `GET /api/overview` | Executive KPI rollup, trial balance proof, rate-limit headroom, and queue depth |
| `GET /api/accounts` | System GL, customer wallet, and merchant accounts with balances and risk metadata |
| `GET /api/ledger/entries` | Paginated journal entries with expandable Debit/Credit legs |
| `GET /api/ledger/trial-balance` | Full line-by-line double-entry & per-account reconciliation proof |
| `POST /api/transfers` | Rate-limited atomic transfer with `Idempotency-Key` (`201`, `200` replay, `409`, `422`, `429`) |
| `GET /api/fraud/graph` | Pure-Python graph nodes, edges, PageRank, betweenness, cycle traces, and alerts |
| `POST /api/fraud/simulate-ring` | Injects a live 3-hop circular ring through the real ACID ledger and rescans |
| `GET /api/credit/summary` | Model metrics, decile calibration curve, PSI drift buckets, and risk-grade exposures |
| `POST /api/credit/score` | Real-time borrower PD/LGD/EAD scoring with additive log-odds feature drivers |
| `GET /api/webhooks/deliveries` | Outbound delivery log with HMAC signatures, retries, and DLQ status |
| `POST /api/webhooks/deliveries/{id}/replay` | Re-sign with fresh timestamp and re-deliver a DLQ/failed webhook |
| `POST /api/webhooks/verify-signature` | Constant-time HMAC-SHA256 payload verification |
| `POST /api/rate-limit/probe` | Dedicated burst-test endpoint (`10 req / 15s`) returning `429 Retry-After` |
| `GET /api/exports/{mart}.csv` | Downloadable Gold BI CSV marts (`ledger_transactions`, `credit_portfolio_risk`, `fraud_alerts` backed by SQL tables) |
| `GET /api/stream` | Server-Sent Events (`SSE`) live stream for ledger, hold, approval, and fraud mutations |
| `POST /api/accounts` / `GET /api/accounts/{id}/statement` | Create & fund accounts via balanced treasury entry and inspect running balances |
| `POST /api/accounts/{id}/freeze` / `unfreeze` | Enforce or lift compliance freeze (`HTTP 423 Locked` on transfer attempts) |
| `GET /api/holds` / `POST /api/holds/{id}/release\|reverse` | Two-phase `ACC-ESCROW` holds with balanced release or reversal |
| `GET /api/approvals` / `POST /api/approvals/{id}/approve\|reject` | Maker-Checker queue enforcing `Maker != Checker` (`HTTP 403`) |
| `GET /api/audit-events` | Immutable audit trail of freezes, rules, approvals, holds, and SAR actions |
| `POST /api/fraud/rescan` / `GET\|PUT /api/fraud/rules` | Explicit fraud graph rescan (keeps `GET /api/fraud/graph` read-only) & live rule tuning |
| `PATCH /api/fraud/cases/{id}` / `GET /api/fraud/cases/{id}/sar` | Case triage status updates and SAR export (`.json` / `.md`) |
| `POST /api/credit/policy-simulate` / `POST /api/credit/originate` | Portfolio PD cutoff / macro stress simulator & ledger-linked loan origination |
| `GET /api/credit/borrowers` | Searchable SQL-backed borrower portfolio (`q=`, `grade=`) |
| `POST /api/reconciliation/csv` | Bank clearing CSV matcher (`matched`, `mismatched`, `missing_in_ledger`) |
| `POST\|DELETE /api/webhooks/endpoints` & `/rotate-secret` | Webhook endpoint CRUD and HMAC signing secret rotation |

### Optional Cross-App & Hardening Env Vars
- `NEXT_PUBLIC_FINPULSE_URL`, `NEXT_PUBLIC_RESEARCHOPS_URL` — optional header links to sibling Triple Threat apps (degrades cleanly when unset).
- `LEDGERGUARD_TRUST_PROXY_HEADERS` (`false` default; `true` in `docker/entrypoint.sh` behind reverse proxy).

---

## License

All Rights Reserved — View & Evaluation Only. See [`LICENSE`](LICENSE), [`NOTICE`](NOTICE), and [`CITATION.cff`](CITATION.cff).

Copyright (c) 2026 Fahrezi Baihaki Mahifa. Publicly readable for viewing and evaluation only; copying, redeploying, redistributing, or claiming authorship requires written permission. Earlier commits originally published under the MIT License remain subject to those terms only for those historical snapshots.
