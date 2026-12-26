"""Bounded process-local caches and call budgets for public provider APIs.

These objects coordinate callers within one backend process only. Multiple workers
have independent state; use shared infrastructure before scaling across workers.
"""

import asyncio
import math
import threading
import time
from collections import OrderedDict, deque
from typing import Any, Awaitable, Callable, Hashable


class TtlCache:
    def __init__(self, ttl_seconds: float, max_entries: int, clock: Callable[[], float] = time.monotonic):
        if ttl_seconds <= 0 or max_entries < 1:
            raise ValueError("TTL and max_entries must be positive.")
        self._ttl = ttl_seconds
        self._max_entries = max_entries
        self._clock = clock
        self._entries: OrderedDict[Hashable, tuple[float, Any]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, key: Hashable) -> Any | None:
        with self._lock:
            entry = self._entries.get(key)
            if entry is None:
                return None
            if self._clock() >= entry[0]:
                del self._entries[key]
                return None
            self._entries.move_to_end(key)
            return entry[1]

    def put(self, key: Hashable, value: Any) -> None:
        with self._lock:
            self._entries[key] = (self._clock() + self._ttl, value)
            self._entries.move_to_end(key)
            while len(self._entries) > self._max_entries:
                self._entries.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()


class CallBudget:
    """Process-local sliding-window caps, with per-user fairness and a 429 pause."""

    def __init__(
        self,
        limit: int,
        window_seconds: float,
        user_limit: int = 20,
        max_user_buckets: int = 1024,
        clock: Callable[[], float] = time.monotonic,
    ):
        self._limit = limit
        self._window = window_seconds
        self._user_limit = user_limit
        self._max_user_buckets = max_user_buckets
        self._clock = clock
        self._calls: deque[float] = deque()
        self._user_calls: OrderedDict[Hashable, deque[float]] = OrderedDict()
        self._paused_until = 0.0
        self._lock = threading.Lock()

    def _prune(self, calls: deque[float], now: float) -> None:
        while calls and now - calls[0] >= self._window:
            calls.popleft()

    def _wait_for(self, calls: deque[float], now: float) -> int:
        return max(1, math.ceil(self._window - (now - calls[0])))

    def acquire(self, user_id: Hashable | None = None) -> int:
        """Record an outbound call and return 0, or return seconds to wait."""
        with self._lock:
            now = self._clock()
            self._prune(self._calls, now)
            if now < self._paused_until:
                return max(1, math.ceil(self._paused_until - now))
            if len(self._calls) >= self._limit:
                return self._wait_for(self._calls, now)

            user_calls = None
            if user_id is not None and self._user_limit > 0:
                user_calls = self._user_calls.get(user_id)
                if user_calls is not None:
                    self._prune(user_calls, now)
                    if not user_calls:
                        del self._user_calls[user_id]
                        user_calls = None
                if user_calls is not None and len(user_calls) >= self._user_limit:
                    return self._wait_for(user_calls, now)
                if user_calls is None:
                    user_calls = deque()
                    self._user_calls[user_id] = user_calls
                self._user_calls.move_to_end(user_id)
                while len(self._user_calls) > self._max_user_buckets:
                    self._user_calls.popitem(last=False)

            self._calls.append(now)
            if user_calls is not None:
                user_calls.append(now)
            return 0

    def pause(self, seconds: float) -> None:
        with self._lock:
            self._paused_until = max(self._paused_until, self._clock() + seconds)

    def reset(self) -> None:
        with self._lock:
            self._calls.clear()
            self._user_calls.clear()
            self._paused_until = 0.0


class AsyncFeedCache:
    """One-result process-local cache; concurrent misses share one fetch."""

    def __init__(self, ttl_seconds: float, degraded_ttl_seconds: float, clock: Callable[[], float] = time.monotonic):
        if ttl_seconds <= 0 or degraded_ttl_seconds <= 0:
            raise ValueError("Cache TTLs must be positive.")
        self._ttl = ttl_seconds
        self._degraded_ttl = degraded_ttl_seconds
        self._clock = clock
        self._value: dict[str, Any] | None = None
        self._expires = 0.0
        self._lock = asyncio.Lock()

    async def get(self, fetch: Callable[[], Awaitable[dict[str, Any]]]) -> dict[str, Any]:
        async with self._lock:
            if self._value is not None and self._clock() < self._expires:
                return {**self._value, "cache_status": "HIT"}
            value = await fetch()
            healthy = value.get("status") in {"READY", "SUCCESS_NO_NEW_DATA"}
            self._value = value
            self._expires = self._clock() + (self._ttl if healthy else self._degraded_ttl)
            return {**value, "cache_status": "MISS"}
