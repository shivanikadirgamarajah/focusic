import { describe, it, expect } from "vitest";
import {
  DEFAULT_BREAK_MINUTES,
  DEFAULT_FOCUS_MINUTES,
  getNextSessionState,
  getRemainingSeconds,
  parseTimerDurations,
  restoreTimerState,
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
});
