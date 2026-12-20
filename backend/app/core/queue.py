from __future__ import annotations

import asyncio
import json
from typing import Any

try:
    from redis.asyncio import Redis
except ImportError:  # pragma: no cover
    Redis = Any  # type: ignore

QUEUE_KEY = "ledgerguard:events"
DLQ_KEY = "ledgerguard:dlq"


class EventQueue:
    def __init__(self, redis_client: Redis | None = None) -> None:
        self._redis = redis_client
        self._memory_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._memory_dlq: list[dict[str, Any]] = []

    @property
    def backend_name(self) -> str:
        return "redis-list" if self._redis is not None else "asyncio-queue"

    def set_redis(self, redis_client: Redis | None) -> None:
        self._redis = redis_client

    async def enqueue(self, item: dict[str, Any]) -> None:
        if self._redis is not None:
            try:
                await self._redis.lpush(QUEUE_KEY, json.dumps(item))
                return
            except Exception:
                pass
        await self._memory_queue.put(item)

    async def dequeue(self, timeout_sec: float = 1.0) -> dict[str, Any] | None:
        if self._redis is not None:
            try:
                res = await self._redis.brpop(QUEUE_KEY, timeout=int(max(1, timeout_sec)))
                if res is not None:
                    _, raw = res
                    return json.loads(raw)
                return None
            except Exception:
                pass

        try:
            return await asyncio.wait_for(self._memory_queue.get(), timeout=timeout_sec)
        except asyncio.TimeoutError:
            return None

    async def push_dlq(self, item: dict[str, Any]) -> None:
        if self._redis is not None:
            try:
                await self._redis.lpush(DLQ_KEY, json.dumps(item))
                return
            except Exception:
                pass
        self._memory_dlq.append(item)

    async def depth(self) -> dict[str, Any]:
        if self._redis is not None:
            try:
                q_len = int(await self._redis.llen(QUEUE_KEY))
                dlq_len = int(await self._redis.llen(DLQ_KEY))
                return {"pending": q_len, "dlq": dlq_len, "backend": "redis-list"}
            except Exception:
                pass
        return {
            "pending": self._memory_queue.qsize(),
            "dlq": len(self._memory_dlq),
            "backend": "asyncio-queue",
        }


event_queue = EventQueue()
