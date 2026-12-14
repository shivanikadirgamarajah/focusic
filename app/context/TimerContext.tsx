"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { addFocusActivityMinutes } from "@/app/utils/focusActivity";
import {
  DEFAULT_BREAK_MINUTES,
  DEFAULT_FOCUS_MINUTES,
  USER_PREFERENCES_UPDATED_EVENT,
  getNextSessionState,
  getRemainingSeconds,
  getSessionDurationSeconds,
  parseTimerDurations,
  restoreTimerState,
  type TimerDurations,
  type TimerSessionType,
} from "@/app/lib/timer";

interface TimerContextType {
  timerSeconds: number;
  isRunning: boolean;
  sessionType: TimerSessionType;
  focusMinutes: number;
  breakMinutes: number;
  setTimerSeconds: (seconds: number) => void;
  setIsRunning: (running: boolean) => void;
  setSessionType: (type: TimerSessionType) => void;
  toggleTimer: () => void;
  resetTimer: () => void;
  switchSession: () => void;
}

type WindowWithWebAudio = Window & {
  webkitAudioContext?: typeof AudioContext;
};

function playBeep() {
  if (typeof window === "undefined") return;

  const AudioContextConstructor =
    window.AudioContext || (window as WindowWithWebAudio).webkitAudioContext;
  if (!AudioContextConstructor) return;

  try {
    const audioContext = new AudioContextConstructor();
    const beepDuration = 0.2;
    const beepInterval = 0.3;
    const totalDuration = 3;
    const numBeeps = Math.floor(totalDuration / beepInterval);

    for (let i = 0; i < numBeeps; i++) {
      const startTime = audioContext.currentTime + i * beepInterval;
      const oscillator = audioContext.createOscillator();
      const gainNode = audioContext.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(audioContext.destination);

      oscillator.frequency.value = 800;
      oscillator.type = "sine";

      gainNode.gain.setValueAtTime(0.3, startTime);
      gainNode.gain.exponentialRampToValueAtTime(0.01, startTime + beepDuration);

      oscillator.start(startTime);
      oscillator.stop(startTime + beepDuration);
    }

    window.setTimeout(() => {
      void audioContext.close().catch(() => {});
    }, (totalDuration + 0.5) * 1000);
  } catch (error) {
    console.error("Error playing timer beep:", error);
  }
}

function recordCompletedWorkSession(completedFocusMinutes: number) {
  try {
    const saved = window.localStorage.getItem("userPreferences");
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const currentTotal =
          typeof parsed.totalFocusTime === "number" && Number.isFinite(parsed.totalFocusTime)
            ? parsed.totalFocusTime
            : 0;
        const updatedPreferences = {
          ...parsed,
          totalFocusTime: currentTotal + completedFocusMinutes,
        };
        window.localStorage.setItem("userPreferences", JSON.stringify(updatedPreferences));
        window.dispatchEvent(new Event(USER_PREFERENCES_UPDATED_EVENT));
      }
    }
  } catch (error) {
    console.error("Error updating total focus time:", error);
  }

  try {
    addFocusActivityMinutes(completedFocusMinutes);
  } catch (error) {
    console.error("Error updating focus activity:", error);
  }
}

const TimerContext = createContext<TimerContextType | undefined>(undefined);

export function TimerProvider({ children }: { children: ReactNode }) {
  const [focusMinutes, setFocusMinutes] = useState(DEFAULT_FOCUS_MINUTES);
  const [breakMinutes, setBreakMinutes] = useState(DEFAULT_BREAK_MINUTES);
  const [timerSeconds, setTimerSecondsState] = useState(DEFAULT_FOCUS_MINUTES * 60);
  const [isRunning, setIsRunningState] = useState(false);
  const [sessionType, setSessionTypeState] = useState<TimerSessionType>("work");
  const [initialized, setInitialized] = useState(false);

  const durationsRef = useRef<TimerDurations>({
    focusMinutes: DEFAULT_FOCUS_MINUTES,
    breakMinutes: DEFAULT_BREAK_MINUTES,
  });
  const timerSecondsRef = useRef(DEFAULT_FOCUS_MINUTES * 60);
  const isRunningRef = useRef(false);
  const sessionTypeRef = useRef<TimerSessionType>("work");
  const endTimeRef = useRef<number | null>(null);
  const initializedRef = useRef(false);

  const setTimerSeconds = useCallback((seconds: number) => {
    const clamped = Math.max(0, Math.floor(seconds));
    timerSecondsRef.current = clamped;
    if (isRunningRef.current) {
      endTimeRef.current = Date.now() + clamped * 1000;
    }
    setTimerSecondsState(clamped);
  }, []);

  const setIsRunning = useCallback((running: boolean) => {
    if (running) {
      let secondsToRun = timerSecondsRef.current;
      if (secondsToRun <= 0) {
        secondsToRun = getSessionDurationSeconds(sessionTypeRef.current, durationsRef.current);
        timerSecondsRef.current = secondsToRun;
        setTimerSecondsState(secondsToRun);
      }

      endTimeRef.current = Date.now() + secondsToRun * 1000;
      isRunningRef.current = true;
      setIsRunningState(true);
    } else {
      if (endTimeRef.current !== null) {
        const remaining = getRemainingSeconds(endTimeRef.current, Date.now());
        timerSecondsRef.current = remaining;
        setTimerSecondsState(remaining);
      }

      endTimeRef.current = null;
      isRunningRef.current = false;
      setIsRunningState(false);
    }
  }, []);

  const setSessionType = useCallback((type: TimerSessionType) => {
    sessionTypeRef.current = type;
    setSessionTypeState(type);
  }, []);

  const toggleTimer = useCallback(() => {
    setIsRunning(!isRunningRef.current);
  }, [setIsRunning]);

  const resetTimer = useCallback(() => {
    const fullSeconds = getSessionDurationSeconds(sessionTypeRef.current, durationsRef.current);
    endTimeRef.current = null;
    isRunningRef.current = false;
    timerSecondsRef.current = fullSeconds;

    setIsRunningState(false);
    setTimerSecondsState(fullSeconds);
  }, []);

  const switchSession = useCallback(() => {
    const next = getNextSessionState(sessionTypeRef.current, durationsRef.current);
    endTimeRef.current = null;
    isRunningRef.current = false;
    sessionTypeRef.current = next.sessionType;
    timerSecondsRef.current = next.timerSeconds;

    setIsRunningState(false);
    setSessionTypeState(next.sessionType);
    setTimerSecondsState(next.timerSeconds);
  }, []);

  const completeSession = useCallback(() => {
    const completedSession = sessionTypeRef.current;
    const durations = durationsRef.current;
    const next = getNextSessionState(completedSession, durations);

    endTimeRef.current = null;
    isRunningRef.current = false;
    sessionTypeRef.current = next.sessionType;
    timerSecondsRef.current = next.timerSeconds;

    setIsRunningState(false);
    setSessionTypeState(next.sessionType);
    setTimerSecondsState(next.timerSeconds);

    if (completedSession === "work") {
      recordCompletedWorkSession(durations.focusMinutes);
    }

    playBeep();
    window.setTimeout(() => {
      window.alert(`${completedSession} session complete! Time for a ${next.sessionType}!`);
    }, 0);
  }, []);

  const syncDurationsFromStorage = useCallback(() => {
    if (!initializedRef.current) return;

    const nextDurations = parseTimerDurations(window.localStorage.getItem("userPreferences"));
    const prevDurations = durationsRef.current;

    if (
      nextDurations.focusMinutes === prevDurations.focusMinutes &&
      nextDurations.breakMinutes === prevDurations.breakMinutes
    ) {
      return;
    }

    durationsRef.current = nextDurations;
    setFocusMinutes(nextDurations.focusMinutes);
    setBreakMinutes(nextDurations.breakMinutes);

    const nextSeconds = getSessionDurationSeconds(sessionTypeRef.current, nextDurations);
    endTimeRef.current = null;
    isRunningRef.current = false;
    timerSecondsRef.current = nextSeconds;

    setIsRunningState(false);
    setTimerSecondsState(nextSeconds);
  }, []);

  // Restore timer state and configured durations once on mount
  useEffect(() => {
    const restoreTimer = window.setTimeout(() => {
      const durations = parseTimerDurations(window.localStorage.getItem("userPreferences"));
      const restored = restoreTimerState(
        window.localStorage.getItem("timerState"),
        durations,
        Date.now()
      );

      durationsRef.current = durations;
      sessionTypeRef.current = restored.sessionType;
      timerSecondsRef.current = restored.timerSeconds;
      isRunningRef.current = restored.isRunning;
      endTimeRef.current = null;
      initializedRef.current = true;

      setFocusMinutes(durations.focusMinutes);
      setBreakMinutes(durations.breakMinutes);
      setSessionTypeState(restored.sessionType);
      setTimerSecondsState(restored.timerSeconds);
      setIsRunningState(restored.isRunning);
      setInitialized(true);
    }, 0);

    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === "userPreferences") {
        syncDurationsFromStorage();
      }
    };

    window.addEventListener(USER_PREFERENCES_UPDATED_EVENT, syncDurationsFromStorage);
    window.addEventListener("storage", handleStorage);

    return () => {
      window.clearTimeout(restoreTimer);
      window.removeEventListener(USER_PREFERENCES_UPDATED_EVENT, syncDurationsFromStorage);
      window.removeEventListener("storage", handleStorage);
    };
  }, [syncDurationsFromStorage]);

  // Run countdown globally so it continues across route navigations
  useEffect(() => {
    if (!isRunning) return;

    if (endTimeRef.current === null) {
      endTimeRef.current = Date.now() + timerSecondsRef.current * 1000;
    }

    const tick = () => {
      if (!isRunningRef.current || endTimeRef.current === null) return;

      const remaining = getRemainingSeconds(endTimeRef.current, Date.now());

      if (remaining <= 0) {
        completeSession();
        return;
      }

      if (remaining !== timerSecondsRef.current) {
        timerSecondsRef.current = remaining;
        setTimerSecondsState(remaining);
      }
    };

    const interval = window.setInterval(tick, 250);
    const handleVisibilityChange = () => {
      if (!document.hidden) {
        tick();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isRunning, completeSession]);

  // Persist timer state to localStorage whenever it changes
  useEffect(() => {
    if (!initialized) return;

    try {
      window.localStorage.setItem(
        "timerState",
        JSON.stringify({
          timerSeconds,
          isRunning,
          sessionType,
          lastUpdated: Date.now(),
        })
      );
    } catch (error) {
      console.error("Error saving timer state:", error);
    }
  }, [timerSeconds, isRunning, sessionType, initialized]);

  return (
    <TimerContext.Provider
      value={{
        timerSeconds,
        isRunning,
        sessionType,
        focusMinutes,
        breakMinutes,
        setTimerSeconds,
        setIsRunning,
        setSessionType,
        toggleTimer,
        resetTimer,
        switchSession,
      }}
    >
      {children}
    </TimerContext.Provider>
  );
}

export function useTimer() {
  const context = useContext(TimerContext);
  if (!context) {
    throw new Error("useTimer must be used within TimerProvider");
  }
  return context;
}
