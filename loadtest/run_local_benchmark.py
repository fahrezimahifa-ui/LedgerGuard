from __future__ import annotations

import asyncio
import os
import statistics
import time
import uuid

import httpx

BASE_URL = os.environ.get("LEDGERGUARD_API_URL", "http://127.0.0.1:8001")


async def run_benchmark(total_transfers: int = 100, duplicate_burst: int = 20) -> None:
    print(f"=== LedgerGuard Local Concurrency Benchmark ({BASE_URL}) ===")
    async with httpx.AsyncClient(base_url=BASE_URL, timeout=30.0) as client:
        # Warm health check
        health = (await client.get("/api/health")).json()
        print(f"Engine mode      : {health['engine_mode']} ({health['db_dialect']})")
        print(f"Rate limiter     : {health['rate_limiter_backend']}")

        shared_key = f"bench-dup-{uuid.uuid4().hex[:8]}"
        latencies_ms: list[float] = []

        async def send_one(idx: int) -> int:
            is_dup = idx < duplicate_burst
            src, dst = (
                ("ACC-WALLET-01", "ACC-WALLET-02")
                if idx % 2 == 0
                else ("ACC-WALLET-02", "ACC-WALLET-01")
            )
            key = shared_key if is_dup else f"bench-{idx}-{uuid.uuid4().hex[:8]}"
            payload = {
                "source_account_id": src if not is_dup else "ACC-WALLET-01",
                "destination_account_id": dst if not is_dup else "ACC-WALLET-02",
                "amount_cents": 50_00,
                "fee_cents": 40,
                "description": f"Benchmark transfer #{idx}",
            }
            t0 = time.perf_counter()
            resp = await client.post(
                "/api/transfers",
                json=payload,
                headers={"Idempotency-Key": key},
            )
            latencies_ms.append((time.perf_counter() - t0) * 1000.0)
            return resp.status_code

        total_reqs = total_transfers + duplicate_burst
        t_start = time.perf_counter()
        statuses = await asyncio.gather(*[send_one(i) for i in range(total_reqs)])
        wall_sec = time.perf_counter() - t_start

        dup_statuses = statuses[:duplicate_burst]
        unique_statuses = statuses[duplicate_burst:]
        lat_sorted = sorted(latencies_ms)
        p50 = statistics.median(lat_sorted)
        p95 = lat_sorted[int(len(lat_sorted) * 0.95)]
        p99 = lat_sorted[min(len(lat_sorted) - 1, int(len(lat_sorted) * 0.99))]
        tps = total_reqs / max(wall_sec, 1e-6)

        tb = (await client.get("/api/ledger/trial-balance")).json()

        print(f"Total requests   : {total_reqs} ({total_transfers} unique + {duplicate_burst} duplicate-key)")
        print(f"Wall time        : {wall_sec:.2f} s  ({tps:.1f} req/s)")
        print(f"Latency p50/p95/p99: {p50:.1f} ms / {p95:.1f} ms / {p99:.1f} ms")
        print(f"Duplicate burst  : 201={dup_statuses.count(201)}, 200_replay={dup_statuses.count(200)}")
        print(f"Unique transfers : 201={unique_statuses.count(201)}, 429={unique_statuses.count(429)}, other={sum(1 for s in unique_statuses if s not in (201, 429))}")
        print(f"Post-run audit   : balanced={tb['balanced']} delta_cents={tb['delta_cents']} accounts_mismatched={tb['accounts_mismatched']}")
        print(f"Lines verified   : {tb['line_count']}")

        assert dup_statuses.count(201) == 1, "Duplicate idempotency burst must post exactly once!"
        assert tb["balanced"] is True and tb["delta_cents"] == 0, "Trial balance drift detected!"
        assert tb["accounts_mismatched"] == 0, "Account reconciliation mismatch detected!"
        print("RESULT: PASS (Zero drift, zero deadlocks, exact idempotency)")


if __name__ == "__main__":
    asyncio.run(run_benchmark(total_transfers=80, duplicate_burst=20))
