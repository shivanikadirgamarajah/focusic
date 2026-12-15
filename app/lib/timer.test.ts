import { afterEach, describe, it, expect, vi } from "vitest";
import type { UserPreferences } from "./onboarding";
import {
  DEFAULT_BREAK_MINUTES,
  DEFAULT_FOCUS_MINUTES,
  USER_PREFERENCES_UPDATED_EVENT,
  getNextSessionState,
  getRemainingSeconds,
  mergeQuickSettingsPreferences,
  parseTimerDurations,
  restoreTimerState,
  saveQuickSettingsPreferences,
} from "./timer";

describe("Timer helpers", () => {
  describe("parseTimerDurations", () => {
    it("returns defaults when preferences are missing or invalid", () => {
      expect(parseTimerDurations(null)).toEqual({
        focusMinutes: DEFAULT_FOCUS_MINUTES,
        breakMinutes: DEFAULT_BREAK_MINUTES,
      });
      expect(parseTimerDurations("{not-json")).toEqual({
        focusMinutes: DEFAULT_FOCUS_MINUTES,
        breakMinutes: DEFAULT_BREAK_MINUTES,
      });
      expect(parseTimerDurations(JSON.stringify({ focusLength: -5, breakLength: 0 }))).toEqual({
        focusMinutes: DEFAULT_FOCUS_MINUTES,
        breakMinutes: DEFAULT_BREAK_MINUTES,
      });
    });

    it("parses valid custom focus and break lengths", () => {
      expect(
        parseTimerDurations(JSON.stringify({ focusLength: 45, breakLength: 10 }))
      ).toEqual({
        focusMinutes: 45,
        breakMinutes: 10,
      });
    });
  });

  describe("restoreTimerState", () => {
    const customDurations = { focusMinutes: 45, breakMinutes: 10 };

    it("uses configured work duration when no saved timer state exists", () => {
      expect(restoreTimerState(null, customDurations, 10_000)).toEqual({
        sessionType: "work",
        timerSeconds: 45 * 60,
        isRunning: false,
      });
    });

    it("preserves paused timerSeconds without resetting to full focus length", () => {
      const saved = JSON.stringify({
        sessionType: "work",
        timerSeconds: 1234,
        isRunning: false,
        lastUpdated: 1_000,
      });

      expect(restoreTimerState(saved, customDurations, 50_000)).toEqual({
        sessionType: "work",
        timerSeconds: 1234,
        isRunning: false,
      });
    });

    it("subtracts elapsed time and reopens paused when saved state was running", () => {
      const saved = JSON.stringify({
        sessionType: "break",
        timerSeconds: 300,
        isRunning: true,
        lastUpdated: 10_000,
      });

      expect(restoreTimerState(saved, customDurations, 75_000)).toEqual({
        sessionType: "break",
        timerSeconds: 235,
        isRunning: false,
      });
    });

    it("clamps restored timerSeconds at zero if elapsed time exceeds remaining time", () => {
      const saved = JSON.stringify({
        sessionType: "work",
        timerSeconds: 30,
        isRunning: true,
        lastUpdated: 1_000,
      });

      expect(restoreTimerState(saved, customDurations, 120_000)).toEqual({
        sessionType: "work",
        timerSeconds: 0,
        isRunning: false,
      });
    });

    it("falls back safely when saved timerState is corrupted JSON", () => {
      expect(restoreTimerState("{broken", customDurations, 10_000)).toEqual({
        sessionType: "work",
        timerSeconds: 45 * 60,
        isRunning: false,
      });
    });
  });

  describe("getRemainingSeconds", () => {
    it("rounds up remaining milliseconds and never goes below zero", () => {
      expect(getRemainingSeconds(10_000, 7_000)).toBe(3);
      expect(getRemainingSeconds(10_000, 7_100)).toBe(3);
      expect(getRemainingSeconds(10_000, 10_000)).toBe(0);
      expect(getRemainingSeconds(10_000, 12_500)).toBe(0);
    });
  });

  describe("getNextSessionState", () => {
    it("alternates between work and break using configured durations", () => {
      const durations = { focusMinutes: 40, breakMinutes: 8 };

      expect(getNextSessionState("work", durations)).toEqual({
        sessionType: "break",
        timerSeconds: 8 * 60,
      });
      expect(getNextSessionState("break", durations)).toEqual({
        sessionType: "work",
        timerSeconds: 40 * 60,
      });
    });
  });

  describe("mergeQuickSettingsPreferences", () => {
    const existingPreferences: UserPreferences = {
      name: "Shivani",
      workType: "Coding",
      focusLength: 25,
      breakLength: 5,
      totalFocusTime: 40,
      completed: true,
    };

    it("builds default preferences with updated durations when preferences and storage are null", () => {
      expect(
        mergeQuickSettingsPreferences(null, null, {
          focusLength: 45,
          breakLength: 10,
        })
      ).toEqual({
        name: "",
        workType: "",
        focusLength: 45,
        breakLength: 10,
        totalFocusTime: 0,
        completed: false,
      });
    });

    it("recovers stored preferences when preferences prop is null", () => {
      expect(
        mergeQuickSettingsPreferences(
          null,
          JSON.stringify(existingPreferences),
          { focusLength: 50, breakLength: 12 }
        )
      ).toEqual({
        ...existingPreferences,
        focusLength: 50,
        breakLength: 12,
      });
    });

    it("preserves newer stored fields such as totalFocusTime while updating durations", () => {
      const newerStored = {
        ...existingPreferences,
        totalFocusTime: 95,
      };

      expect(
        mergeQuickSettingsPreferences(
          existingPreferences,
          JSON.stringify(newerStored),
          { focusLength: 35, breakLength: 7 }
        )
      ).toEqual({
        ...newerStored,
        focusLength: 35,
        breakLength: 7,
      });
    });

    it("falls back safely when stored JSON is malformed or not an object", () => {
      expect(
        mergeQuickSettingsPreferences(existingPreferences, "{not-json", {
          focusLength: 30,
          breakLength: 6,
        })
      ).toEqual({
        ...existingPreferences,
        focusLength: 30,
        breakLength: 6,
      });

      expect(
        mergeQuickSettingsPreferences(null, "[]", {
          focusLength: 30,
          breakLength: 6,
        })
      ).toEqual({
        name: "",
        workType: "",
        focusLength: 30,
        breakLength: 6,
        totalFocusTime: 0,
        completed: false,
      });
    });
  });

  describe("saveQuickSettingsPreferences", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    function stubBrowserWindow(initialStored?: string) {
      const store = new Map<string, string>();
      if (initialStored !== undefined) {
        store.set("userPreferences", initialStored);
      }
      const dispatchedEvents: string[] = [];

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
        dispatchEvent: (event: Event) => {
          dispatchedEvents.push(event.type);
          return true;
        },
      });

      return { store, dispatchedEvents, localStorage };
    }

    it("saves and dispatches update event even when preferences prop is null", () => {
      const { store, dispatchedEvents } = stubBrowserWindow();

      const updated = saveQuickSettingsPreferences(null, {
        focusLength: 40,
        breakLength: 8,
      });

      expect(updated).toEqual({
        name: "",
        workType: "",
        focusLength: 40,
        breakLength: 8,
        totalFocusTime: 0,
        completed: false,
      });
      expect(JSON.parse(store.get("userPreferences")!)).toEqual(updated);
      expect(dispatchedEvents).toEqual([USER_PREFERENCES_UPDATED_EVENT]);
    });

    it("preserves existing stored preferences when preferences prop is null", () => {
      const stored: UserPreferences = {
        name: "Ada",
        workType: "Studying",
        focusLength: 25,
        breakLength: 5,
        totalFocusTime: 120,
        completed: true,
      };
      const { store, dispatchedEvents } = stubBrowserWindow(JSON.stringify(stored));

      const updated = saveQuickSettingsPreferences(null, {
        focusLength: 50,
        breakLength: 10,
      });

      expect(updated).toEqual({
        ...stored,
        focusLength: 50,
        breakLength: 10,
      });
      expect(JSON.parse(store.get("userPreferences")!)).toEqual(updated);
      expect(dispatchedEvents).toEqual([USER_PREFERENCES_UPDATED_EVENT]);
    });

    it("still returns updated preferences and dispatches event if localStorage.setItem throws", () => {
      const dispatchedEvents: string[] = [];
      const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      vi.stubGlobal("window", {
        localStorage: {
          getItem: () => null,
          setItem: () => {
            throw new Error("QuotaExceededError");
          },
        },
        dispatchEvent: (event: Event) => {
          dispatchedEvents.push(event.type);
          return true;
        },
      });

      const updated = saveQuickSettingsPreferences(null, {
        focusLength: 30,
        breakLength: 6,
      });

      expect(updated.focusLength).toBe(30);
      expect(updated.breakLength).toBe(6);
      expect(dispatchedEvents).toEqual([USER_PREFERENCES_UPDATED_EVENT]);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });
});
