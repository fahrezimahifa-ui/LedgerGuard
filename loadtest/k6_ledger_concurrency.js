import http from "k6/http";
import { check, sleep } from "k6";
import { Counter } from "k6/metrics";

const BASE_URL = __ENV.API_URL || "http://backend:8000";
const idempotentReplays = new Counter("idempotent_replays");
const blockedOverspends = new Counter("blocked_overspends");

export const options = {
  scenarios: {
    concurrent_transfers: {
      executor: "constant-vus",
      vus: 12,
      duration: "20s",
      exec: "transferFlow",
    },
    idempotency_burst: {
      executor: "per-vu-iterations",
      vus: 5,
      iterations: 4,
      startTime: "5s",
      exec: "idempotencyBurst",
    },
  },
  thresholds: {
    http_req_duration: ["p(95)<350"],
    checks: ["rate>0.98"],
  },
};

const WALLETS = [
  "ACC-WALLET-01",
  "ACC-WALLET-02",
  "ACC-WALLET-03",
  "ACC-WALLET-04",
];
const MERCHANTS = ["ACC-MERCH-KINETIC", "ACC-MERCH-WARUNG", "ACC-MERCH-APEX"];

export function transferFlow() {
  const src = WALLETS[Math.floor(Math.random() * WALLETS.length)];
  const dst =
    Math.random() < 0.6
      ? MERCHANTS[Math.floor(Math.random() * MERCHANTS.length)]
      : WALLETS.filter((w) => w !== src)[0];

  const amt = 10000 + Math.floor(Math.random() * 50000);
  const fee = Math.round(amt * 0.008);
  const key = `k6-${__VU}-${__ITER}-${Date.now()}`;

  const res = http.post(
    `${BASE_URL}/api/transfers`,
    JSON.stringify({
      source_account_id: src,
      destination_account_id: dst,
      amount_cents: amt,
      fee_cents: fee,
      description: `k6 concurrent load ${__VU}-${__ITER}`,
      entry_type: dst.startsWith("ACC-MERCH") ? "SETTLEMENT" : "TRANSFER",
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
    }
  );

  if (res.status === 422) {
    blockedOverspends.add(1);
  }
  check(res, {
    "status is valid (201/200/422/429)": (r) =>
      [200, 201, 422, 429].includes(r.status),
  });
  sleep(0.15);
}

export function idempotencyBurst() {
  const sharedKey = "k6-shared-idempotency-key-v1";
  const res = http.post(
    `${BASE_URL}/api/transfers`,
    JSON.stringify({
      source_account_id: "ACC-WALLET-01",
      destination_account_id: "ACC-WALLET-02",
      amount_cents: 12500,
      fee_cents: 100,
      description: "k6 shared idempotency burst",
    }),
    {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": sharedKey,
      },
    }
  );
  if (res.status === 200) {
    idempotentReplays.add(1);
  }
  check(res, {
    "idempotent burst returns 201 or 200": (r) =>
      r.status === 201 || r.status === 200,
  });
}

export function teardown() {
  const res = http.get(`${BASE_URL}/api/ledger/trial-balance`);
  const tb = JSON.parse(res.body);
  check(res, {
    "trial balance is balanced": () => tb.balanced === true,
    "trial balance delta is exactly 0": () => tb.delta_cents === 0,
    "zero mismatched accounts": () => tb.accounts_mismatched === 0,
  });
}
