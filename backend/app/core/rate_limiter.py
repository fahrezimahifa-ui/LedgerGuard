from __future__ import annotations

import asyncio
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass
from typing import Any

try:
    from redis.asyncio import Redis
except ImportError:  # pragma: no cover
    Redis = Any  # type: ignore


# Atomic Redis sliding-window log Lua script (ZREMRANGEBYSCORE + ZCARD + conditional ZADD + PEXPIRE)
SLIDING_WINDOW_LUA = """
local key = KEYS[1]
local now_ms = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]

redis.call('ZREMRANGEBYSCORE', key, 0, now_ms - window_ms)
local current = redis.call('ZCARD', key)

if current < limit then
    redis.call('ZADD', key, now_ms, member)
    redis.call('PEXPIRE', key, window_ms + 1000)
    return {1, limit - current - 1, now_ms + window_ms}
else
    local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
    local reset_ms = now_ms + window_ms
    if #oldest >= 2 then
        reset_ms = tonumber(oldest[2]) + window_ms
    end
    return {0, 0, reset_ms}
end
"""


@dataclass
class RateLimitDecision:
    allowed: bool
    limit: int
    remaining: int
    reset_at_epoch: int
    retry_after_sec: int
    backend: str

    def to_headers(self) -> dict[str, str]:
        headers = {
            "X-RateLimit-Limit": str(self.limit),
            "X-RateLimit-Remaining": str(max(0, self.remaining)),
            "X-RateLimit-Reset": str(self.reset_at_epoch),
        }
        if not self.allowed:
            headers["Retry-After"] = str(max(1, self.retry_after_sec))
        return headers


class SlidingWindowRateLimiter:
    MAX_TRACKED_KEYS = 2000

    def __init__(self, redis_client: Redis | None = None) -> None:
        self._redis = redis_client
        self._buckets: dict[str, deque[float]] = defaultdict(deque)
        self._lock = asyncio.Lock()

    def _evict_if_oversized(self, now: float, window_sec: int) -> None:
        if len(self._buckets) < self.MAX_TRACKED_KEYS:
            return
        cutoff = now - max(window_sec, 60)
        stale = [k for k, q in self._buckets.items() if not q or q[-1] <= cutoff]
        for k in stale:
            self._buckets.pop(k, None)
        while len(self._buckets) >= self.MAX_TRACKED_KEYS:
            oldest_key = next(iter(self._buckets))
            self._buckets.pop(oldest_key, None)

    @property
    def backend_name(self) -> str:
        return "redis-lua" if self._redis is not None else "in-memory-sliding-window"

    def set_redis(self, redis_client: Redis | None) -> None:
        self._redis = redis_client

    async def check(self, key: str, limit: int, window_sec: int) -> RateLimitDecision:
        now_ms = int(time.time() * 1000)
        window_ms = window_sec * 1000

        if self._redis is not None:
            try:
                member = f"{now_ms}-{uuid.uuid4().hex[:8]}"
                res = await self._redis.eval(
                    SLIDING_WINDOW_LUA,
                    1,
                    f"ledgerguard:rl:{key}",
                    now_ms,
                    window_ms,
                    limit,
                    member,
                )
                allowed = int(res[0]) == 1
                remaining = int(res[1])
                reset_ms = int(res[2])
                retry_after = max(1, (reset_ms - now_ms + 999) // 1000) if not allowed else 0
                return RateLimitDecision(
                    allowed=allowed,
                    limit=limit,
                    remaining=remaining,
                    reset_at_epoch=reset_ms // 1000,
                    retry_after_sec=retry_after,
                    backend="redis-lua",
                )
            except Exception:
                # Graceful degradation if Redis temporarily unreachable
                pass

        async with self._lock:
            now = time.time()
            self._evict_if_oversized(now, window_sec)
            dq = self._buckets[key]
            cutoff = now - window_sec
            while dq and dq[0] <= cutoff:
                dq.popleft()

            if len(dq) < limit:
                dq.append(now)
                reset_epoch = int((dq[0] + window_sec) if dq else (now + window_sec))
                return RateLimitDecision(
                    allowed=True,
                    limit=limit,
                    remaining=limit - len(dq),
                    reset_at_epoch=reset_epoch,
                    retry_after_sec=0,
                    backend="in-memory-sliding-window",
                )

            reset_epoch = int(dq[0] + window_sec)
            retry_after = max(1, int(dq[0] + window_sec - now + 0.999))
            return RateLimitDecision(
                allowed=False,
                limit=limit,
                remaining=0,
                reset_at_epoch=reset_epoch,
                retry_after_sec=retry_after,
                backend="in-memory-sliding-window",
            )

    async def status(self, key: str, limit: int, window_sec: int) -> dict[str, Any]:
        if self._redis is not None:
            try:
                now_ms = int(time.time() * 1000)
                await self._redis.zremrangebyscore(f"ledgerguard:rl:{key}", 0, now_ms - window_sec * 1000)
                used = int(await self._redis.zcard(f"ledgerguard:rl:{key}"))
                return {
                    "limit": limit,
                    "used": used,
                    "remaining": max(0, limit - used),
                    "window_sec": window_sec,
                    "backend": "redis-lua",
                }
            except Exception:
                pass

        async with self._lock:
            now = time.time()
            self._evict_if_oversized(now, window_sec)
            dq = self._buckets[key]
            cutoff = now - window_sec
            while dq and dq[0] <= cutoff:
                dq.popleft()
            used = len(dq)
            return {
                "limit": limit,
                "used": used,
                "remaining": max(0, limit - used),
                "window_sec": window_sec,
                "backend": "in-memory-sliding-window",
            }


rate_limiter = SlidingWindowRateLimiter()
