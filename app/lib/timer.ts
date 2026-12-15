import type { UserPreferences } from "./onboarding";

export type TimerSessionType = "work" | "break";

export interface TimerDurations {
  focusMinutes: number;
  breakMinutes: number;
}

export interface RestoredTimerState {
  timerSeconds: number;
  isRunning: boolean;
  sessionType: TimerSessionType;
}

export const DEFAULT_FOCUS_MINUTES = 25;
export const DEFAULT_BREAK_MINUTES = 5;
export const USER_PREFERENCES_UPDATED_EVENT = "focusic:userPreferencesUpdated";

export function getSessionDurationSeconds(
  sessionType: TimerSessionType,
  durations: TimerDurations
): number {
  return (sessionType === "work" ? durations.focusMinutes : durations.breakMinutes) * 60;
}

export function parseTimerDurations(rawPreferences: string | null): TimerDurations {
  if (!rawPreferences) {
    return {
      focusMinutes: DEFAULT_FOCUS_MINUTES,
      breakMinutes: DEFAULT_BREAK_MINUTES,
    };
  }

  try {
    const parsed = JSON.parse(rawPreferences) as {
      focusLength?: unknown;
      breakLength?: unknown;
    } | null;

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        focusMinutes: DEFAULT_FOCUS_MINUTES,
        breakMinutes: DEFAULT_BREAK_MINUTES,
      };
    }

    const focusMinutes =
      typeof parsed.focusLength === "number" &&
      Number.isFinite(parsed.focusLength) &&
      parsed.focusLength > 0
        ? parsed.focusLength
        : DEFAULT_FOCUS_MINUTES;

    const breakMinutes =
      typeof parsed.breakLength === "number" &&
      Number.isFinite(parsed.breakLength) &&
      parsed.breakLength > 0
        ? parsed.breakLength
        : DEFAULT_BREAK_MINUTES;

    return { focusMinutes, breakMinutes };
  } catch {
    return {
      focusMinutes: DEFAULT_FOCUS_MINUTES,
      breakMinutes: DEFAULT_BREAK_MINUTES,
    };
  }
}

export function restoreTimerState(
  rawTimerState: string | null,
  durations: TimerDurations,
  nowMs: number = Date.now()
): RestoredTimerState {
  const defaultState: RestoredTimerState = {
    sessionType: "work",
    timerSeconds: getSessionDurationSeconds("work", durations),
    isRunning: false,
  };

  if (!rawTimerState) {
    return defaultState;
  }

  try {
    const parsed = JSON.parse(rawTimerState) as {
      timerSeconds?: unknown;
      isRunning?: unknown;
      sessionType?: unknown;
      lastUpdated?: unknown;
    } | null;

    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return defaultState;
    }

    const sessionType: TimerSessionType = parsed.sessionType === "break" ? "break" : "work";
    const fallbackSeconds = getSessionDurationSeconds(sessionType, durations);
    const savedSeconds =
      typeof parsed.timerSeconds === "number" &&
      Number.isFinite(parsed.timerSeconds) &&
      parsed.timerSeconds >= 0
        ? Math.floor(parsed.timerSeconds)
        : fallbackSeconds;

    if (parsed.isRunning === true) {
      const elapsedSeconds =
        typeof parsed.lastUpdated === "number" && Number.isFinite(parsed.lastUpdated)
          ? Math.max(0, Math.floor((nowMs - parsed.lastUpdated) / 1000))
          : 0;

      return {
        sessionType,
        timerSeconds: Math.max(0, savedSeconds - elapsedSeconds),
        isRunning: false,
      };
    }

    return {
      sessionType,
      timerSeconds: savedSeconds,
      isRunning: false,
    };
  } catch {
    return defaultState;
  }
}

export function getRemainingSeconds(endTimeMs: number, nowMs: number = Date.now()): number {
  return Math.max(0, Math.ceil((endTimeMs - nowMs) / 1000));
}

export function getNextSessionState(
  currentSession: TimerSessionType,
  durations: TimerDurations
): { sessionType: TimerSessionType; timerSeconds: number } {
  const sessionType: TimerSessionType = currentSession === "work" ? "break" : "work";
  return {
    sessionType,
    timerSeconds: getSessionDurationSeconds(sessionType, durations),
  };
}

export interface QuickSettingsDurations {
  focusLength: number;
  breakLength: number;
}

export function mergeQuickSettingsPreferences(
  preferences: UserPreferences | null,
  rawStoredPreferences: string | null,
  durations: QuickSettingsDurations
): UserPreferences {
  const defaultPreferences: UserPreferences = {
    name: "",
    workType: "",
    focusLength: DEFAULT_FOCUS_MINUTES,
    breakLength: DEFAULT_BREAK_MINUTES,
    totalFocusTime: 0,
    completed: false,
  };

  let storedObject: Record<string, unknown> | null = null;
  if (rawStoredPreferences) {
    try {
      const parsed = JSON.parse(rawStoredPreferences);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        storedObject = parsed as Record<string, unknown>;
      }
    } catch {
      // Ignore malformed stored preferences and fall back to defaults/prop
    }
  }

  const merged = {
    ...defaultPreferences,
    ...(preferences ?? {}),
    ...(storedObject ?? {}),
  };

  const focusLength =
    typeof durations.focusLength === "number" &&
    Number.isFinite(durations.focusLength) &&
    durations.focusLength > 0
      ? durations.focusLength
      : DEFAULT_FOCUS_MINUTES;

  const breakLength =
    typeof durations.breakLength === "number" &&
    Number.isFinite(durations.breakLength) &&
    durations.breakLength > 0
      ? durations.breakLength
      : DEFAULT_BREAK_MINUTES;

  return {
    ...merged,
    name: typeof merged.name === "string" ? merged.name : "",
    workType: typeof merged.workType === "string" ? merged.workType : "",
    totalFocusTime:
      typeof merged.totalFocusTime === "number" && Number.isFinite(merged.totalFocusTime)
        ? merged.totalFocusTime
        : 0,
    completed: typeof merged.completed === "boolean" ? merged.completed : false,
    focusLength,
    breakLength,
  };
}

export function saveQuickSettingsPreferences(
  preferences: UserPreferences | null,
  durations: QuickSettingsDurations
): UserPreferences {
  let rawStoredPreferences: string | null = null;

  if (typeof window !== "undefined") {
    try {
      rawStoredPreferences = window.localStorage.getItem("userPreferences");
    } catch (error) {
      console.error("Error reading user preferences:", error);
    }
  }

  const updated = mergeQuickSettingsPreferences(
    preferences,
    rawStoredPreferences,
    durations
  );

  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem("userPreferences", JSON.stringify(updated));
    } catch (error) {
      console.error("Error saving user preferences:", error);
    }

    try {
      window.dispatchEvent(new Event(USER_PREFERENCES_UPDATED_EVENT));
    } catch (error) {
      console.error("Error dispatching user preferences update:", error);
    }
  }

  return updated;
}
