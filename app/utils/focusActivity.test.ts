import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  focusActivityUpdatedEvent,
  formatLocalDateKey,
  getFocusActivitySnapshot,
  getLocalDateKeySnapshot,
  getRecentDateKeys,
  getServerFocusActivitySnapshot,
  getServerLocalDateKeySnapshot,
  parseLocalDateKey,
  subscribeToFocusActivity,
  subscribeToLocalDateKey,
} from "./focusActivity";

function createFakeWindow() {
  const store = new Map<string, string>();
  const eventTarget = new EventTarget();

  const fakeWindow = {
    localStorage: {
      getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    },
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: eventTarget.dispatchEvent.bind(eventTarget),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
  };

  return { fakeWindow, store };
}

describe("focusActivity SSR-safe date & snapshot helpers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.unstubAllGlobals();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe("parseLocalDateKey & getRecentDateKeys", () => {
    it("round-trips local date keys at local midnight", () => {
      const parsed = parseLocalDateKey("2026-12-15");
      expect(formatLocalDateKey(parsed)).toBe("2026-12-15");
      expect(parsed.getHours()).toBe(0);
      expect(parsed.getMinutes()).toBe(0);
      expect(parsed.getSeconds()).toBe(0);
    });

    it("returns an empty array when todayKey is null (SSR / hydration)", () => {
      vi.setSystemTime(new Date(2026, 11, 15, 12, 0, 0));
      expect(getRecentDateKeys(7, null)).toEqual([]);
      expect(getRecentDateKeys(30, null)).toEqual([]);
    });

    it("returns an empty array for non-positive day counts", () => {
      expect(getRecentDateKeys(0, "2026-12-15")).toEqual([]);
      expect(getRecentDateKeys(-5, "2026-12-15")).toEqual([]);
    });

    it("computes recent date keys deterministically across year and leap-day boundaries", () => {
      expect(getRecentDateKeys(7, "2026-01-03")).toEqual([
        "2025-12-28",
        "2025-12-29",
        "2025-12-30",
        "2025-12-31",
        "2026-01-01",
        "2026-01-02",
        "2026-01-03",
      ]);

      expect(getRecentDateKeys(4, "2024-03-02")).toEqual([
        "2024-02-28",
        "2024-02-29",
        "2024-03-01",
        "2024-03-02",
      ]);
    });
  });

  describe("local date key store", () => {
    it("returns null on the server snapshot regardless of system time", () => {
      vi.setSystemTime(new Date(2026, 11, 15, 23, 59, 0));
      expect(getServerLocalDateKeySnapshot()).toBeNull();
      expect(getLocalDateKeySnapshot()).toBeNull();

      vi.setSystemTime(new Date(2026, 11, 16, 0, 1, 0));
      expect(getServerLocalDateKeySnapshot()).toBeNull();
      expect(getLocalDateKeySnapshot()).toBeNull();
    });

    it("returns the client local date key when window exists and reflects midnight rollover", () => {
      const { fakeWindow } = createFakeWindow();
      vi.stubGlobal("window", fakeWindow);

      vi.setSystemTime(new Date(2026, 11, 15, 23, 59, 0));
      expect(getLocalDateKeySnapshot()).toBe("2026-12-15");

      vi.advanceTimersByTime(120_000);
      expect(getLocalDateKeySnapshot()).toBe("2026-12-16");
    });

    it("notifies subscribers on focus and every minute, and cleans up on unsubscribe", () => {
      const { fakeWindow } = createFakeWindow();
      vi.stubGlobal("window", fakeWindow);

      const onChange = vi.fn();
      const unsubscribe = subscribeToLocalDateKey(onChange);

      fakeWindow.dispatchEvent(new Event("focus"));
      expect(onChange).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(60_000);
      expect(onChange).toHaveBeenCalledTimes(2);

      unsubscribe();
      fakeWindow.dispatchEvent(new Event("focus"));
      vi.advanceTimersByTime(120_000);
      expect(onChange).toHaveBeenCalledTimes(2);
    });
  });

  describe("focus activity store", () => {
    it("returns a referentially stable empty object on the server", () => {
      const serverA = getServerFocusActivitySnapshot();
      const serverB = getServerFocusActivitySnapshot();
      expect(serverA).toBe(serverB);
      expect(serverA).toEqual({});
      expect(getFocusActivitySnapshot()).toBe(serverA);
    });

    it("caches client snapshots until focusActivity storage changes", () => {
      const { fakeWindow } = createFakeWindow();
      vi.stubGlobal("window", fakeWindow);

      const emptyA = getFocusActivitySnapshot();
      const emptyB = getFocusActivitySnapshot();
      expect(emptyA).toBe(emptyB);
      expect(emptyA).toEqual({});

      fakeWindow.localStorage.setItem(
        "focusActivity",
        JSON.stringify({ "2026-12-15": 45 })
      );

      const populatedA = getFocusActivitySnapshot();
      const populatedB = getFocusActivitySnapshot();
      expect(populatedA).toBe(populatedB);
      expect(populatedA).toEqual({ "2026-12-15": 45 });

      fakeWindow.localStorage.removeItem("focusActivity");
      const cleared = getFocusActivitySnapshot();
      expect(cleared).toEqual({});
    });

    it("ignores non-numeric, negative, and non-finite entries in stored focusActivity", () => {
      const { fakeWindow } = createFakeWindow();
      vi.stubGlobal("window", fakeWindow);

      fakeWindow.localStorage.setItem(
        "focusActivity",
        JSON.stringify({
          "2026-12-15": 30,
          "2026-12-14": "45",
          "2026-12-13": -10,
          "2026-12-12": null,
          "2026-12-11": 0,
        })
      );

      expect(getFocusActivitySnapshot()).toEqual({
        "2026-12-15": 30,
        "2026-12-11": 0,
      });
    });

    it("subscribes to storage, focusActivityUpdated, and focus events", () => {
      const { fakeWindow } = createFakeWindow();
      vi.stubGlobal("window", fakeWindow);

      const onChange = vi.fn();
      const unsubscribe = subscribeToFocusActivity(onChange);

      fakeWindow.dispatchEvent(new Event("storage"));
      fakeWindow.dispatchEvent(new Event(focusActivityUpdatedEvent));
      fakeWindow.dispatchEvent(new Event("focus"));
      expect(onChange).toHaveBeenCalledTimes(3);

      unsubscribe();
      fakeWindow.dispatchEvent(new Event("storage"));
      fakeWindow.dispatchEvent(new Event(focusActivityUpdatedEvent));
      fakeWindow.dispatchEvent(new Event("focus"));
      expect(onChange).toHaveBeenCalledTimes(3);
    });
  });
});
