"use client";

import { useEffect, useRef, useState } from "react";
import TypedText from "./TypedText";
import { Track } from "@/app/types";
import {
  createTrackFeedRequestController,
  isAbortError,
  type TrackFeedRequestController,
} from "@/app/lib/trackRequests";

interface MusicSearchProps {
  onSearch: (tracks: Track[], metadata?: { query: string; nextPageToken: string | null }) => void;
  onSearchStart?: () => void;
  onSearchEnd?: () => void;
  loading?: boolean;
}


export default function MusicSearch({
  onSearch,
  onSearchStart,
  onSearchEnd,
  loading = false,
}: MusicSearchProps) {
  const [mood, setMood] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const requestControllerRef = useRef<TrackFeedRequestController | null>(null);

  function getRequestController(): TrackFeedRequestController {
    if (!requestControllerRef.current) {
      requestControllerRef.current = createTrackFeedRequestController();
    }
    return requestControllerRef.current;
  }

  useEffect(() => {
    const controller = getRequestController();
    return () => {
      controller.cancelAll();
    };
  }, []);

  async function handleSearch() {
    if (!mood) return;

    const queryMood = mood;
    const request = getRequestController().startPrimary();

    // Track search in history
    const searchHistory = JSON.parse(localStorage.getItem("searchHistory") || "[]");
    searchHistory.push(queryMood);
    localStorage.setItem("searchHistory", JSON.stringify(searchHistory.slice(-20))); // Keep last 20

    setIsLoading(true);
    onSearchStart?.();
    try {
      const ytRes = await fetch(
        `/api/youtube/search?q=${encodeURIComponent(queryMood + " ambient focus music")}`,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;

      const { videos, nextPageToken } = await ytRes.json();
      if (!request.isCurrent()) return;

      if (!Array.isArray(videos) || videos.length === 0) {
        throw new Error("No tracks found");
      }

      const aiRes = await fetch("/api/ai/classify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mood: queryMood, tracks: videos }),
        signal: request.signal,
      });
      if (!request.isCurrent()) return;

      console.log("AI response status:", aiRes.status);

      const aiData = await aiRes.json();
      if (!request.isCurrent()) return;

      console.log("AI response data:", aiData);

      if (!aiData.result) {
        throw new Error("No Fresult in AI response");
      }

      const classifiedTracks = JSON.parse(aiData.result);
      console.log("Classified tracks:", classifiedTracks);
      const durationMap: Record<string, string> = {};
      videos.forEach((video: Track) => {
        if (video.duration) {
          durationMap[video.videoId] = video.duration;
        }
      });
      const tracksWithDurations = classifiedTracks.map((track: Track) => ({
        ...track,
        duration: durationMap[track.videoId] || track.duration,
      }));

      if (!request.isCurrent()) return;

      onSearch(tracksWithDurations, {
        query: `${queryMood} ambient focus music`,
        nextPageToken: nextPageToken || null,
      });
    } catch (error) {
      if (!request.isCurrent() || isAbortError(error)) {
        return;
      }
      console.error(error);
      alert("Something went wrong getting recommendations.");
    } finally {
      if (request.finish()) {
        setIsLoading(false);
        onSearchEnd?.();
      }
    }
  }

  return (
    <section className="flex gap-3">
      <div className="relative flex-1">
        <input
          value={mood}
          onChange={(e) => setMood(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleSearch()}
          placeholder=""
          className="w-full rounded-lg px-4 py-3 text-black bg-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        {!mood && (
          <div className="absolute left-4 top-3 text-gray-500 pointer-events-none">
            <TypedText
              strings={[
                "what you are doing",
                "how you are feeling",
                "what vibe you want"
              ]}
              typeSpeed={30}
              backSpeed={20}
              backDelay={1500}
              loop={true}
              showCursor={true}
            />
          </div>
        )}
      </div>
      <button
        onClick={handleSearch}
        disabled={isLoading || !mood || loading}
        className="rounded-lg bg-white px-5 py-3 font-semibold text-black disabled:opacity-50 hover:bg-gray-100 transition"
      >
        {isLoading ? "Loading..." : "Start"}
      </button>
    </section>
  );
}
