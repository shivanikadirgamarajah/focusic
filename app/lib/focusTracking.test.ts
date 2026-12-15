import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addFocusActivityMinutes,
  focusActivityUpdatedEvent,
  formatLocalDateKey,
  readFocusActivity,
} from "../utils/focusActivity";
import { USER_PREFERENCES_UPDATED_EVENT } from "./timer";
import {
  createMusicFocusTracker,
  recordFocusMinutes,
  SECONDS_PER_FOCUS_MINUTE,
  shouldRecordMusicFocus,
  type TimerFocusState,
} from "./focusTracking";

interface FakeBrowserEnv {
  store: Map<string, string>;
  dispatchedEvents: string[];
  eventTarget: EventTarget;
  localStorage: {
    getItem: (key: string) => string | null;
    setItem: (key: string, value: string) => void;
    removeItem: (key: string) => void;
    clear: () => void;
  };
}

function createFakeBrowserEnv(): FakeBrowserEnv {
  const store = new Map<string, string>();
  const dispatchedEvents: string[] = [];
  const eventTarget = new EventTarget();

  const localStorage = {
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
  };

  vi.stubGlobal("window", {
    localStorage,
    addEventListener: eventTarget.addEventListener.bind(eventTarget),
    removeEventListener: eventTarget.removeEventListener.bind(eventTarget),
    dispatchEvent: (event: Event) => {
      dispatchedEvents.push(event.type);
      return eventTarget.dispatchEvent(event);
    },
  });

  return { store, dispatchedEvents, eventTarget, localStorage };
}

function seedPreferences(
  env: FakeBrowserEnv,
  overrides: Record<string, unknown> = {}
) {
  env.localStorage.setItem(
    "userPreferences",
    JSON.stringify({
      name: "Shivani",
      workType: "Coding",
      focusLength: 25,
      breakLength: 5,
      totalFocusTime: 0,
      completed: true,
      ...overrides,
    })
  );
}

function readTotalFocusTime(env: FakeBrowserEnv): number | null {
  const raw = env.localStorage.getItem("userPreferences");
  if (!raw) return null;
  return (JSON.parse(raw) as { totalFocusTime: number }).totalFocusTime;
}

describe("Focus tracking helpers", () => {
  let env: FakeBrowserEnv;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 14, 10, 0, 0));
    env = createFakeBrowserEnv();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("recordFocusMinutes", () => {
    it("updates totalFocusTime and focusActivity in lockstep and dispatches both events", () => {
      seedPreferences(env, { totalFocusTime: 10 });
      const date = new Date(2026, 11, 14, 14, 30, 0);
      const dateKey = formatLocalDateKey(date);

      recordFocusMinutes(1, date);

      expect(JSON.parse(env.localStorage.getItem("userPreferences")!)).toEqual({
        name: "Shivani",
        workType: "Coding",
        focusLength: 25,
        breakLength: 5,
        totalFocusTime: 11,
        completed: true,
      });
      expect(readFocusActivity()).toEqual({ [dateKey]: 1 });
      expect(env.dispatchedEvents).toEqual([
        focusActivityUpdatedEvent,
        USER_PREFERENCES_UPDATED_EVENT,
      ]);
    });

    it("ensures both storage keys are already in sync when either update event fires", () => {
      seedPreferences(env, { totalFocusTime: 5 });
      const date = new Date(2026, 11, 14, 14, 30, 0);
      const dateKey = formatLocalDateKey(date);
      const snapshots: Array<{ event: string; total: number | null; activity: number }> = [];

      const captureSnapshot = (event: Event) => {
        snapshots.push({
          event: event.type,
          total: readTotalFocusTime(env),
          activity: readFocusActivity()[dateKey] ?? 0,
        });
      };

      env.eventTarget.addEventListener(focusActivityUpdatedEvent, captureSnapshot);
      env.eventTarget.addEventListener(USER_PREFERENCES_UPDATED_EVENT, captureSnapshot);

      recordFocusMinutes(1, date);

      expect(snapshots).toEqual([
        { event: focusActivityUpdatedEvent, total: 6, activity: 1 },
        { event: USER_PREFERENCES_UPDATED_EVENT, total: 6, activity: 1 },
      ]);
    });

    it("still records focusActivity when userPreferences is absent without creating a partial profile", () => {
      const date = new Date(2026, 11, 14, 14, 30, 0);
      const dateKey = formatLocalDateKey(date);

      recordFocusMinutes(1, date);

      expect(env.localStorage.getItem("userPreferences")).toBeNull();
      expect(readFocusActivity()).toEqual({ [dateKey]: 1 });
      expect(env.dispatchedEvents).toEqual([focusActivityUpdatedEvent]);
    });

    it("recovers safely from corrupted userPreferences or non-finite counters", () => {
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const date = new Date(2026, 11, 14, 14, 30, 0);
      const dateKey = formatLocalDateKey(date);

      env.localStorage.setItem("userPreferences", "{broken-json");
      env.localStorage.setItem("focusActivity", JSON.stringify({ [dateKey]: "bad" }));

      recordFocusMinutes(2, date);

      expect(readFocusActivity()).toEqual({ [dateKey]: 2 });
      expect(consoleErrorSpy).toHaveBeenCalled();

      env.localStorage.setItem(
        "userPreferences",
        JSON.stringify({ name: "Shivani", totalFocusTime: null })
      );
      recordFocusMinutes(3, date);

      expect(readTotalFocusTime(env)).toBe(3);
      expect(readFocusActivity()).toEqual({ [dateKey]: 5 });
    });

    it("ignores non-positive and non-finite minute values", () => {
      seedPreferences(env, { totalFocusTime: 10 });

      recordFocusMinutes(0);
      recordFocusMinutes(-5);
      recordFocusMinutes(Number.NaN);
      recordFocusMinutes(Number.POSITIVE_INFINITY);
      addFocusActivityMinutes(0);
      addFocusActivityMinutes(-1);

      expect(readTotalFocusTime(env)).toBe(10);
      expect(readFocusActivity()).toEqual({});
      expect(env.dispatchedEvents).toEqual([]);
    });

    it("no-ops safely when window is undefined", () => {
      vi.stubGlobal("window", undefined);

      expect(() => recordFocusMinutes(1)).not.toThrow();
      expect(() => addFocusActivityMinutes(1)).not.toThrow();
      expect(readFocusActivity()).toEqual({});
    });
  });

  describe("createMusicFocusTracker", () => {
    it("does not record any premature focus minute on start or before 60 full seconds", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const secondsHistory: number[] = [];
      const tracker = createMusicFocusTracker({
        onSecondsChange: (seconds) => secondsHistory.push(seconds),
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
      });

      tracker.start();
      expect(tracker.isRunning()).toBe(true);
      expect(readTotalFocusTime(env)).toBe(0);
      expect(readFocusActivity()).toEqual({});

      vi.advanceTimersByTime((SECONDS_PER_FOCUS_MINUTE - 1) * 1000);

      expect(tracker.getSeconds()).toBe(59);
      expect(secondsHistory).toHaveLength(59);
      expect(secondsHistory[secondsHistory.length - 1]).toBe(59);
      expect(readTotalFocusTime(env)).toBe(0);
      expect(readFocusActivity()).toEqual({});
      expect(env.dispatchedEvents).toEqual([]);

      tracker.stop();
    });

    it("keeps totalFocusTime and focusActivity identical at 1m, 59m, and 60m", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());
      let displayedSeconds = 0;

      const tracker = createMusicFocusTracker({
        onSecondsChange: (seconds) => {
          displayedSeconds = seconds;
        },
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
      });

      tracker.start();

      // 1 minute
      vi.advanceTimersByTime(60 * 1000);
      expect(displayedSeconds).toBe(60);
      expect(readTotalFocusTime(env)).toBe(1);
      expect(readFocusActivity()).toEqual({ [todayKey]: 1 });

      // 59 minutes total (was 59m vs 1m before fix)
      vi.advanceTimersByTime(58 * 60 * 1000);
      expect(displayedSeconds).toBe(59 * 60);
      expect(readTotalFocusTime(env)).toBe(59);
      expect(readFocusActivity()).toEqual({ [todayKey]: 59 });

      // 60 minutes total (was 60m vs 61m before fix)
      vi.advanceTimersByTime(60 * 1000);
      expect(displayedSeconds).toBe(60 * 60);
      expect(readTotalFocusTime(env)).toBe(60);
      expect(readFocusActivity()).toEqual({ [todayKey]: 60 });

      tracker.stop();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("preserves partial seconds across pause and resume without losing or double-counting minutes", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
      });

      // Listen for 30s then pause
      tracker.start();
      vi.advanceTimersByTime(30 * 1000);
      tracker.stop();

      expect(tracker.getSeconds()).toBe(30);
      expect(tracker.isRunning()).toBe(false);
      expect(readTotalFocusTime(env)).toBe(0);
      expect(readFocusActivity()).toEqual({});

      // Time passing while paused must not count
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(tracker.getSeconds()).toBe(30);
      expect(readTotalFocusTime(env)).toBe(0);
      expect(readFocusActivity()).toEqual({});

      // Resume for 30s to complete the minute
      tracker.start();
      vi.advanceTimersByTime(30 * 1000);

      expect(tracker.getSeconds()).toBe(60);
      expect(readTotalFocusTime(env)).toBe(1);
      expect(readFocusActivity()).toEqual({ [todayKey]: 1 });

      tracker.stop();
    });

    it("does not double-count under React 19 StrictMode effect remounts or duplicate start calls", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());
      const stateUpdates: number[] = [];

      const tracker = createMusicFocusTracker({
        onSecondsChange: (seconds) => {
          // Plain numeric value (not an updater closure with side effects)
          expect(typeof seconds).toBe("number");
          stateUpdates.push(seconds);
        },
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
      });

      // Simulate StrictMode mount -> cleanup -> remount + extra idempotent start
      tracker.start();
      tracker.stop();
      tracker.start();
      tracker.start();

      expect(vi.getTimerCount()).toBe(1);

      vi.advanceTimersByTime(60 * 1000);

      expect(stateUpdates).toHaveLength(60);
      expect(tracker.getSeconds()).toBe(60);
      expect(readTotalFocusTime(env)).toBe(1);
      expect(readFocusActivity()).toEqual({ [todayKey]: 1 });

      tracker.stop();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("records minutes across local midnight to each day accurately", () => {
      vi.setSystemTime(new Date(2026, 11, 14, 23, 58, 30));
      seedPreferences(env, { totalFocusTime: 0 });

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
      });

      tracker.start();

      // 3 minutes: 23:59:30 (Dec 14), 00:00:30 (Dec 15), 00:01:30 (Dec 15)
      vi.advanceTimersByTime(3 * 60 * 1000);

      expect(readTotalFocusTime(env)).toBe(3);
      expect(readFocusActivity()).toEqual({
        "2026-12-14": 1,
        "2026-12-15": 2,
      });

      tracker.stop();
    });
  });

  describe("Pomodoro timer coordination", () => {
    it("only allows music focus recording when no Pomodoro timer is running", () => {
      expect(shouldRecordMusicFocus(undefined)).toBe(true);
      expect(shouldRecordMusicFocus(null)).toBe(true);
      expect(shouldRecordMusicFocus({ isRunning: false, sessionType: "work" })).toBe(true);
      expect(shouldRecordMusicFocus({ isRunning: false, sessionType: "break" })).toBe(true);
      expect(shouldRecordMusicFocus({ isRunning: true, sessionType: "work" })).toBe(false);
      expect(shouldRecordMusicFocus({ isRunning: true, sessionType: "break" })).toBe(false);
    });

    it("logs 25 minutes (not 50) for a 25-minute Pomodoro work session with music playing", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());
      let timerState: TimerFocusState = { isRunning: true, sessionType: "work" };

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
        shouldTrackFocus: () => shouldRecordMusicFocus(timerState),
      });

      tracker.start();
      vi.advanceTimersByTime(25 * 60 * 1000);

      // Music tracked listening seconds, but did not double-count focus minutes
      expect(tracker.getSeconds()).toBe(25 * 60);
      expect(tracker.getFocusSeconds()).toBe(0);
      expect(readTotalFocusTime(env)).toBe(0);
      expect(readFocusActivity()).toEqual({});

      // Completing the Pomodoro work session records 25 minutes once with both keys in sync
      timerState = { isRunning: false, sessionType: "break" };
      const snapshots: Array<{ event: string; total: number | null; activity: number }> = [];
      const captureSnapshot = (event: Event) => {
        snapshots.push({
          event: event.type,
          total: readTotalFocusTime(env),
          activity: readFocusActivity()[todayKey] ?? 0,
        });
      };
      env.eventTarget.addEventListener(focusActivityUpdatedEvent, captureSnapshot);
      env.eventTarget.addEventListener(USER_PREFERENCES_UPDATED_EVENT, captureSnapshot);

      recordFocusMinutes(25);

      expect(readTotalFocusTime(env)).toBe(25);
      expect(readFocusActivity()).toEqual({ [todayKey]: 25 });
      expect(snapshots).toEqual([
        { event: focusActivityUpdatedEvent, total: 25, activity: 25 },
        { event: USER_PREFERENCES_UPDATED_EVENT, total: 25, activity: 25 },
      ]);

      tracker.stop();
    });

    it("does not count music played during a running Pomodoro break session as focus time", () => {
      seedPreferences(env, { totalFocusTime: 25 });
      const todayKey = formatLocalDateKey(new Date());
      env.localStorage.setItem("focusActivity", JSON.stringify({ [todayKey]: 25 }));
      const timerState: TimerFocusState = { isRunning: true, sessionType: "break" };

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
        shouldTrackFocus: () => shouldRecordMusicFocus(timerState),
      });

      tracker.start();
      vi.advanceTimersByTime(5 * 60 * 1000);

      expect(tracker.getSeconds()).toBe(5 * 60);
      expect(tracker.getFocusSeconds()).toBe(0);
      expect(readTotalFocusTime(env)).toBe(25);
      expect(readFocusActivity()).toEqual({ [todayKey]: 25 });
      expect(env.dispatchedEvents).toEqual([]);

      tracker.stop();
    });

    it("preserves partial ambient focus seconds across work and break sessions without double-counting", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());
      let timerState: TimerFocusState = { isRunning: false, sessionType: "work" };

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
        shouldTrackFocus: () => shouldRecordMusicFocus(timerState),
      });

      // 45s of ambient music before starting Pomodoro
      tracker.start();
      vi.advanceTimersByTime(45 * 1000);
      expect(tracker.getFocusSeconds()).toBe(45);
      expect(readTotalFocusTime(env)).toBe(0);

      // 25m work session with music playing
      timerState = { isRunning: true, sessionType: "work" };
      vi.advanceTimersByTime(25 * 60 * 1000);
      recordFocusMinutes(25);
      expect(tracker.getFocusSeconds()).toBe(45);
      expect(readTotalFocusTime(env)).toBe(25);
      expect(readFocusActivity()).toEqual({ [todayKey]: 25 });

      // 5m break session with music playing
      timerState = { isRunning: true, sessionType: "break" };
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(tracker.getFocusSeconds()).toBe(45);
      expect(readTotalFocusTime(env)).toBe(25);
      expect(readFocusActivity()).toEqual({ [todayKey]: 25 });

      // 15s more ambient music after break ends completes the prior 45s minute
      timerState = { isRunning: false, sessionType: "work" };
      vi.advanceTimersByTime(15 * 1000);

      expect(tracker.getSeconds()).toBe(45 + 25 * 60 + 5 * 60 + 15);
      expect(tracker.getFocusSeconds()).toBe(60);
      expect(readTotalFocusTime(env)).toBe(26);
      expect(readFocusActivity()).toEqual({ [todayKey]: 26 });

      tracker.stop();
    });

    it("counts music during a paused work gap without double-counting the resumed work session", () => {
      seedPreferences(env, { totalFocusTime: 0 });
      const todayKey = formatLocalDateKey(new Date());
      let timerState: TimerFocusState = { isRunning: true, sessionType: "work" };

      const tracker = createMusicFocusTracker({
        onSecondsChange: () => {},
        onFocusMinute: (minutes) => recordFocusMinutes(minutes),
        shouldTrackFocus: () => shouldRecordMusicFocus(timerState),
      });

      tracker.start();

      // 10m running work session
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(readTotalFocusTime(env)).toBe(0);

      // 5m paused while music keeps playing
      timerState = { isRunning: false, sessionType: "work" };
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(readTotalFocusTime(env)).toBe(5);
      expect(readFocusActivity()).toEqual({ [todayKey]: 5 });

      // Resume remaining 15m of work session and complete
      timerState = { isRunning: true, sessionType: "work" };
      vi.advanceTimersByTime(15 * 60 * 1000);
      timerState = { isRunning: false, sessionType: "break" };
      recordFocusMinutes(25);

      expect(readTotalFocusTime(env)).toBe(30);
      expect(readFocusActivity()).toEqual({ [todayKey]: 30 });

      tracker.stop();
    });
  });
});
