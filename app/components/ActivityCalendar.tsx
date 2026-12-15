"use client";

import { useSyncExternalStore } from "react";
import {
  formatLocalDateKey,
  getFocusActivitySnapshot,
  getLocalDateKeySnapshot,
  getServerFocusActivitySnapshot,
  getServerLocalDateKeySnapshot,
  parseLocalDateKey,
  subscribeToFocusActivity,
  subscribeToLocalDateKey,
  type ActivityData,
} from "@/app/utils/focusActivity";

interface CalendarDay {
  date: string;
  label: string;
  count: number;
  isFuture: boolean;
  isToday: boolean;
}

const monthFormatter = new Intl.DateTimeFormat("en-US", { month: "short" });
const dayFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});
const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const placeholderWeekIndices = Array.from({ length: 52 }, (_, index) => index);
const placeholderDayIndices = Array.from({ length: 7 }, (_, index) => index);

function getWeeksData(
  currentDate: Date,
  todayKey: string,
  activityData: ActivityData
): CalendarDay[][] {
  const weeks: CalendarDay[][] = [];
  const startDate = new Date(currentDate);
  startDate.setHours(0, 0, 0, 0);
  startDate.setDate(startDate.getDate() - startDate.getDay() - 51 * 7);
  const today = new Date(currentDate);
  today.setHours(0, 0, 0, 0);

  for (let week = 0; week < 52; week++) {
    const weekDays: CalendarDay[] = [];
    for (let day = 0; day < 7; day++) {
      const date = new Date(startDate);
      date.setDate(date.getDate() + week * 7 + day);
      const dateStr = formatLocalDateKey(date);
      const isFuture = date.getTime() > today.getTime();
      const isToday = dateStr === todayKey;
      const count = isFuture ? 0 : activityData[dateStr] || 0;
      weekDays.push({
        date: dateStr,
        label: dayFormatter.format(date),
        count,
        isFuture,
        isToday,
      });
    }
    weeks.push(weekDays);
  }
  return weeks;
}

function getIntensityColor(count: number): string {
  if (count === 0) return "bg-gray-800";
  if (count <= 15) return "bg-green-900";
  if (count <= 30) return "bg-green-700";
  if (count <= 60) return "bg-green-500";
  return "bg-green-400";
}

export default function ActivityCalendar() {
  const activityData = useSyncExternalStore(
    subscribeToFocusActivity,
    getFocusActivitySnapshot,
    getServerFocusActivitySnapshot
  );
  const todayKey = useSyncExternalStore(
    subscribeToLocalDateKey,
    getLocalDateKeySnapshot,
    getServerLocalDateKeySnapshot
  );

  const currentDate = todayKey ? parseLocalDateKey(todayKey) : null;
  const weeks =
    currentDate && todayKey ? getWeeksData(currentDate, todayKey, activityData) : null;
  const monthLabels = weeks
    ? weeks.map((weekDays, index) => {
        const firstDay = parseLocalDateKey(weekDays[0].date);
        const previousWeek = weeks[index - 1];
        const previousMonth = previousWeek ? previousWeek[0].date.slice(5, 7) : null;
        const currentMonth = weekDays[0].date.slice(5, 7);

        return index === 0 || currentMonth !== previousMonth
          ? monthFormatter.format(firstDay)
          : "";
      })
    : placeholderWeekIndices.map(() => "");
  const todayMinutes = todayKey ? activityData[todayKey] || 0 : 0;

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-xl font-bold text-white mb-4">Focus Activity</h3>
        <p className="text-gray-400 mb-4">
          {currentDate
            ? `Today is ${dayFormatter.format(currentDate)} · ${todayMinutes} minute${todayMinutes !== 1 ? "s" : ""}`
            : "Loading focus activity..."}
        </p>
      </div>

      <div className="overflow-x-auto pb-4">
        <div className="inline-block">
          {/* Month labels */}
          <div className="mb-2 ml-12 grid grid-cols-[repeat(52,0.75rem)] gap-1">
            {monthLabels.map((month, index) => (
              <div key={`${month || "empty"}-${index}`} className="h-4 text-xs font-semibold text-gray-500">
                {month}
              </div>
            ))}
          </div>

          {/* Calendar grid */}
          <div className="flex gap-1">
            {/* Day labels */}
            <div className="flex flex-col gap-1 text-xs text-gray-500 font-semibold">
              {dayLabels.map((day) => (
                <div key={day} className="w-10 h-3 flex items-center">
                  {day.charAt(0)}
                </div>
              ))}
            </div>

            {/* Week columns */}
            <div className="flex gap-1">
              {weeks
                ? weeks.map((weekDays, weekIndex) => (
                    <div key={weekIndex} className="flex flex-col gap-1">
                      {weekDays.map((day, dayIndex) => (
                        <div
                          key={`${weekIndex}-${dayIndex}`}
                          className={`w-3 h-3 rounded-sm ${
                            day.isFuture ? "bg-transparent" : getIntensityColor(day.count)
                          } cursor-pointer transition hover:ring-1 hover:ring-white ${
                            day.isToday ? "ring-2 ring-cyan-300 ring-offset-2 ring-offset-black" : ""
                          }`}
                          title={
                            day.isFuture
                              ? day.label
                              : `${day.isToday ? "Today, " : ""}${day.label}: ${day.count} minute${day.count !== 1 ? "s" : ""}`
                          }
                          aria-label={
                            day.isFuture
                              ? day.label
                              : `${day.isToday ? "Today, " : ""}${day.label}: ${day.count} minute${day.count !== 1 ? "s" : ""}`
                          }
                        />
                      ))}
                    </div>
                  ))
                : placeholderWeekIndices.map((weekIndex) => (
                    <div key={weekIndex} className="flex flex-col gap-1">
                      {placeholderDayIndices.map((dayIndex) => (
                        <div
                          key={`${weekIndex}-${dayIndex}`}
                          className="w-3 h-3 rounded-sm bg-gray-800"
                        />
                      ))}
                    </div>
                  ))}
            </div>
          </div>
        </div>
      </div>

      {/* Legend */}
      <div className="flex items-center gap-4 text-xs text-gray-400">
        <span>Less</span>
        <div className="flex gap-1">
          <div className="w-3 h-3 rounded-sm bg-gray-800"></div>
          <div className="w-3 h-3 rounded-sm bg-green-900"></div>
          <div className="w-3 h-3 rounded-sm bg-green-700"></div>
          <div className="w-3 h-3 rounded-sm bg-green-500"></div>
          <div className="w-3 h-3 rounded-sm bg-green-400"></div>
        </div>
        <span>More</span>
      </div>
    </div>
  );
}
