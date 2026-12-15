"use client";

import { useEffect, useRef, useState } from "react";
import TypedText from "./TypedText";
import { createFallbackTracks, Track } from "@/app/types";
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

      let tracksToDisplay: Track[];
      if (directVideoId) {
        tracksToDisplay = createFallbackTracks(videos, {
          reason: "Direct YouTube link",
          timestamp: Date.now(),
        });
      } else {
        try {
          const aiRes = await fetch("/api/ai/classify", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mood: queryMood, tracks: videos }),
            signal: request.signal,
          });
          if (!request.isCurrent()) return;
          if (!aiRes.ok) {
            throw new Error(`Classify API returned ${aiRes.status}`);
          }

          const aiData = await aiRes.json();
          if (!request.isCurrent()) return;

          if (!aiData.result) {
            throw new Error("Classify API returned no result");
          }

          const classifiedTracks = JSON.parse(aiData.result) as Track[];
          if (!Array.isArray(classifiedTracks) || classifiedTracks.length === 0) {
            throw new Error("Classify API returned no tracks");
          }

          const durationMap: Record<string, string> = {};
          videos.forEach((video: Track) => {
            if (video.duration) {
              durationMap[video.videoId] = video.duration;
            }
          });
          tracksToDisplay = classifiedTracks
            .map((track) => ({
              ...track,
              duration: durationMap[track.videoId] || track.duration,
            }))
            .sort((a, b) => (b.focusScore || 0) - (a.focusScore || 0));
        } catch (classifyError) {
          if (!request.isCurrent() || isAbortError(classifyError)) {
            return;
          }
          console.warn("Classify API error, using fallback:", classifyError);
          tracksToDisplay = createFallbackTracks(videos, {
            reason: "From search results",
            timestamp: Date.now(),
          });
        }
      }

      if (!request.isCurrent()) return;

      onSearch(tracksToDisplay, {
        query: searchQuery,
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
