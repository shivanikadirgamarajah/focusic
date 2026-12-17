"use client";

import { useEffect, useRef, useState } from "react";
import TypedText from "./TypedText";
import {
  createFallbackTracks,
  filterVisibleFocusTracks,
  type FallbackVideo,
  type Track,
} from "@/app/types";
import {
  createTrackFeedRequestController,
  isAbortError,
  type TrackFeedRequestController,
} from "@/app/lib/trackRequests";
import {
  extractYoutubeVideoId,
  isBlockedYoutubeVideo,
  isReelOrShortUrl,
} from "@/app/lib/youtube";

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
  const [searchError, setSearchError] = useState<string | null>(null);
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

    setSearchError(null);

    if (isReelOrShortUrl(queryMood)) {
      setSearchError(
        "Reels and YouTube Shorts are blocked. Try a regular YouTube video (30 seconds or longer) or search by mood."
      );
      return;
    }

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

      const { videos, nextPageToken, blockedReason } = (await ytRes.json()) as {
        videos?: FallbackVideo[];
        nextPageToken?: string | null;
        blockedReason?: string;
      };
      if (!request.isCurrent()) return;

      const eligibleVideos = (Array.isArray(videos) ? videos : []).filter(
        (video) =>
          !isBlockedYoutubeVideo({
            title: video.title,
            displayDuration: video.duration,
          }).blocked
      );

      if (eligibleVideos.length === 0) {
        if (typeof blockedReason === "string" && blockedReason.trim()) {
          setSearchError(blockedReason);
          return;
        }
        setSearchError(
          directVideoId
            ? "That video could not be loaded or is blocked (Reels/Shorts and videos under 30 seconds are not allowed)."
            : "No eligible tracks found (Reels/Shorts and videos under 30 seconds are blocked)."
        );
        return;
      }

      const timestamp = Date.now();
      const tracksToDisplay = filterVisibleFocusTracks(
        createFallbackTracks(eligibleVideos, {
          reason: directVideoId ? "Direct YouTube link" : "From search results",
          timestamp,
        })
      );

      if (tracksToDisplay.length === 0) {
        setSearchError(
          "No eligible tracks found (Reels/Shorts and videos under 30 seconds are blocked)."
        );
        return;
      }

      if (!request.isCurrent()) return;

      onSearch(tracksToDisplay, {
        query: searchQuery,
        nextPageToken: nextPageToken || null,
        mood: queryMood,
        videos: directVideoId ? undefined : eligibleVideos,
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
    <section className="space-y-2">
      <div className="flex gap-3">
        <div className="relative flex-1">
          <input
            value={mood}
            onChange={(e) => {
              setMood(e.target.value);
              if (searchError) {
                setSearchError(null);
              }
            }}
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
      </div>
      {searchError && (
        <p
          role="alert"
          className="rounded-lg border border-amber-700/70 bg-amber-950/50 px-3 py-2 text-sm text-amber-200"
        >
          {searchError}
        </p>
      )}
    </section>
  );
}
