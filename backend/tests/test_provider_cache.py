import asyncio

from app.services.provider_cache import AsyncFeedCache, CallBudget, TtlCache


class Clock:
    now = 0.0

    def __call__(self):
        return self.now


def test_ttl_cache_expires_and_stays_bounded():
    clock = Clock()
    cache = TtlCache(ttl_seconds=10, max_entries=2, clock=clock)
    for key in "abc":
        cache.put(key, key)
    assert cache.get("a") is None and cache.get("c") == "c"
    clock.now = 10
    assert cache.get("c") is None


def test_call_budget_limits_recovers_and_caps_each_user():
    clock = Clock()
    budget = CallBudget(limit=3, window_seconds=60, user_limit=1, clock=clock)
    assert budget.acquire(user_id=1) == 0
    assert budget.acquire(user_id=1) > 0
    assert budget.acquire(user_id=2) == 0
    assert budget.acquire(user_id=3) == 0
    assert budget.acquire(user_id=4) > 0
    clock.now = 60
    assert budget.acquire(user_id=1) == 0
    budget.pause(30)
    assert budget.acquire(user_id=2) > 0


def test_feed_cache_coalesces_misses_and_uses_degraded_and_normal_ttls():
    clock = Clock()
    cache = AsyncFeedCache(ttl_seconds=240, degraded_ttl_seconds=60, clock=clock)
    statuses = iter(["PARTIAL", "READY", "READY"])
    calls = []

    async def fetch():
        calls.append(clock.now)
        return {"status": next(statuses), "fetched_at": f"t{clock.now}"}

    async def scenario():
        first = await asyncio.gather(cache.get(fetch), cache.get(fetch))
        assert sorted(result["cache_status"] for result in first) == ["HIT", "MISS"]
        assert {result["fetched_at"] for result in first} == {"t0.0"}
        assert (await cache.get(fetch))["cache_status"] == "HIT"
        clock.now = 59
        assert (await cache.get(fetch))["fetched_at"] == "t0.0"
        clock.now = 60
        healthy = await cache.get(fetch)
        assert healthy["cache_status"] == "MISS" and healthy["fetched_at"] == "t60"
        clock.now = 299
        assert (await cache.get(fetch))["cache_status"] == "HIT"
        clock.now = 300
        assert (await cache.get(fetch))["cache_status"] == "MISS"

    asyncio.run(scenario())
    assert calls == [0.0, 60, 300]
