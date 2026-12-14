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
