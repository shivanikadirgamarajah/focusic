import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTtlCache } from "./ttlCache";

describe("createTtlCache", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores and retrieves values until TTL expires", () => {
    const cache = createTtlCache<string>({ ttlMs: 1_000, maxEntries: 10 });
    cache.set("a", "first");

    expect(cache.get("a")).toBe("first");
    expect(cache.size).toBe(1);

    vi.advanceTimersByTime(999);
    expect(cache.get("a")).toBe("first");

    vi.advanceTimersByTime(1);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("evicts least recently used entries when exceeding maxEntries", () => {
    const cache = createTtlCache<number>({ ttlMs: 10_000, maxEntries: 2 });
    cache.set("a", 1);
    cache.set("b", 2);

    // Refresh "a" so "b" becomes the oldest
    expect(cache.get("a")).toBe(1);

    cache.set("c", 3);

    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(1);
    expect(cache.get("c")).toBe(3);
  });

  it("supports delete and clear", () => {
    const cache = createTtlCache<string>({ ttlMs: 10_000, maxEntries: 5 });
    cache.set("a", "1");
    cache.set("b", "2");

    cache.delete("a");
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("b")).toBe("2");

    cache.clear();
    expect(cache.size).toBe(0);
    expect(cache.get("b")).toBeUndefined();
  });
});
