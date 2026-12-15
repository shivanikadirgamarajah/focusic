"use client";

import { useEffect, useRef, useState } from "react";
import TypedText from "./TypedText";
import { createFallbackTracks, type FallbackVideo, type Track } from "@/app/types";
import {
  createTrackFeedRequestController,
  isAbortError,
  type TrackFeedRequestController,
} from "@/app/lib/trackRequests";
import { extractYoutubeVideoId } from "@/app/lib/youtube";

const SEARCH_PLACEHOLDER_STRINGS = [
  "what you are doing",
  "how you are feeling",
  "what vibe you want",
];

interface MusicSearchProps {
  onSearch: (
    tracks: Track[],
    metadata?: {
      query: string;
      nextPageToken: string | null;
      mood?: string;
      videos?: FallbackVideo[];
    }
  ) => void;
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
    if (isLoading || loading) return;

    const queryMood = mood.trim();
    if (!queryMood) return;

    const request = getRequestController().startPrimary();

    // Track search in history
    try {
      const storedHistory = JSON.parse(localStorage.getItem("searchHistory") || "[]");
      const searchHistory = Array.isArray(storedHistory) ? storedHistory : [];
      searchHistory.push(queryMood);
      localStorage.setItem("searchHistory", JSON.stringify(searchHistory.slice(-20)));
    } catch (error) {
      console.warn("Unable to update search history:", error);
    }

    const directVideoId = extractYoutubeVideoId(queryMood);
    const searchQuery = directVideoId ? queryMood : `${queryMood} ambient focus music`;

    setIsLoading(true);
    onSearchStart?.();
    try {
      const ytRes = await fetch(
        `/api/youtube/search?q=${encodeURIComponent(searchQuery)}`,
        { signal: request.signal }
      );
      if (!request.isCurrent()) return;
      if (!ytRes.ok) {
        throw new Error(`YouTube search failed (HTTP ${ytRes.status})`);
      }

      const { videos, nextPageToken } = await ytRes.json();
      if (!request.isCurrent()) return;

      if (!Array.isArray(videos) || videos.length === 0) {
        throw new Error("No tracks found");
      }

      const timestamp = Date.now();
      const tracksToDisplay = createFallbackTracks(videos, {
        reason: directVideoId ? "Direct YouTube link" : "From search results",
        timestamp,
      });

      if (!request.isCurrent()) return;

      onSearch(tracksToDisplay, {
        query: searchQuery,
        nextPageToken: nextPageToken || null,
        mood: queryMood,
        videos: directVideoId ? undefined : videos,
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
          onKeyDown={(e) => e.key === "Enter" && !isLoading && !loading && handleSearch()}
          placeholder=""
          className="w-full rounded-lg px-4 py-3 text-black bg-white placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
        />
        {!mood && (
          <div className="absolute left-4 top-3 text-gray-500 pointer-events-none">
            <TypedText
              strings={SEARCH_PLACEHOLDER_STRINGS}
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
        disabled={isLoading || !mood.trim() || loading}
        className="rounded-lg bg-white px-5 py-3 font-semibold text-black disabled:opacity-50 hover:bg-gray-100 transition"
      >
        {isLoading ? "Loading..." : "Start"}
      </button>
    </section>
  );
}
