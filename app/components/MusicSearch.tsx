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
      <div className="group relative isolate flex gap-3">
        {/* Soft ambient glow */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -inset-10 rounded-xl bg-gradient-to-r from-blue-400/60 via-sky-200/40 to-indigo-400/60 opacity-25 blur-md transform-gpu"
        />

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
            className="relative z-10 w-full rounded-lg bg-white px-4 py-3 text-black placeholder-gray-500 shadow-[0_0_24px_rgba(147,197,253,0.35)] transition duration-300 focus:outline-none focus:ring-2 focus:ring-blue-400/80 focus:shadow-[0_0_32px_rgba(96,165,250,0.65)]"
          />
          {!mood && (
            <div className="pointer-events-none absolute left-4 top-3 z-20 text-gray-500">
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
          className="relative z-10 rounded-lg bg-white px-5 py-3 font-semibold text-black shadow-[0_0_20px_rgba(129,140,248,0.28)] transition hover:bg-gray-100 disabled:bg-neutral-500 disabled:text-black/80 disabled:hover:bg-neutral-500"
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
