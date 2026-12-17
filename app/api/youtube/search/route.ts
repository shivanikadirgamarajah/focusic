import { NextResponse } from "next/server";
import { createTtlCache } from "../../../lib/ttlCache";
import {
  decodeHtmlEntities,
  extractYoutubeVideoId,
  formatYoutubeDuration,
  isBlockedYoutubeVideo,
  isReelOrShortUrl,
  shouldProbeYoutubeShort,
  type YoutubeThumbnailsMap,
} from "../../../lib/youtube";

type YoutubeSearchResultVideo = {
  videoId: string;
  title: string;
  channel: string;
  thumbnail?: string;
  duration: string;
};

type CachedYoutubeSearchResponse = {
  videos: YoutubeSearchResultVideo[];
  nextPageToken: string | null;
  blockedReason?: string;
};

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 150;
const SHORT_STATUS_CACHE_TTL_MS = 60 * 60 * 1000;
const SHORT_STATUS_CACHE_MAX_ENTRIES = 1000;
const SHORT_PROBE_TIMEOUT_MS = 2500;
const MAX_EMPTY_PAGE_ADVANCES = 2;
const CACHE_CONTROL_HEADER = "public, max-age=180, stale-while-revalidate=300";

const BLOCKED_REEL_MESSAGE = "Reels and YouTube Shorts are blocked.";
const BLOCKED_DURATION_MESSAGE = "Videos shorter than 30 seconds are blocked.";

const youtubeSearchCache = createTtlCache<CachedYoutubeSearchResponse>({
  ttlMs: SEARCH_CACHE_TTL_MS,
  maxEntries: SEARCH_CACHE_MAX_ENTRIES,
});

const youtubeShortStatusCache = createTtlCache<boolean>({
  ttlMs: SHORT_STATUS_CACHE_TTL_MS,
  maxEntries: SHORT_STATUS_CACHE_MAX_ENTRIES,
});

async function isYoutubeShortVideo(videoId: string): Promise<boolean> {
  const cached = youtubeShortStatusCache.get(videoId);
  if (cached !== undefined) {
    return cached;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), SHORT_PROBE_TIMEOUT_MS);

  try {
    const response = await fetch(
      `https://www.youtube.com/shorts/${encodeURIComponent(videoId)}`,
      {
        method: "HEAD",
        redirect: "manual",
        signal: controller.signal,
      }
    );

    if (response.status === 200) {
      youtubeShortStatusCache.set(videoId, true);
      return true;
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location")?.toLowerCase() ?? "";
      const isChallengeOrConsent =
        location.includes("consent.") ||
        location.includes("/sorry") ||
        location.includes("accounts.google.com");
      if (!isChallengeOrConsent) {
        youtubeShortStatusCache.set(videoId, false);
      }
      return false;
    }

    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

type YoutubeThumbnail = {
  url?: string;
  width?: number;
  height?: number;
};

type YoutubeSearchItem = {
  id: {
    videoId: string;
  };
  snippet: {
    title: string;
    description?: string;
    channelTitle: string;
    liveBroadcastContent?: string;
    thumbnails: YoutubeThumbnailsMap & {
      medium?: YoutubeThumbnail;
      default?: YoutubeThumbnail;
    };
  };
};

type YoutubeSearchApiResponse = {
  items?: YoutubeSearchItem[];
  nextPageToken?: string;
};

type YoutubeVideoDetailsItem = {
  id: string;
  snippet?: {
    title?: string;
    description?: string;
    tags?: string[];
    channelTitle?: string;
    liveBroadcastContent?: string;
    thumbnails?: YoutubeThumbnailsMap & {
      medium?: YoutubeThumbnail;
      default?: YoutubeThumbnail;
    };
  };
  contentDetails?: {
    duration?: string;
  };
};

type YoutubeVideosApiResponse = {
  items?: YoutubeVideoDetailsItem[];
};

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q") || "ambient focus music";
  const pageToken = searchParams.get("pageToken");

  try {
    if (!pageToken && isReelOrShortUrl(q)) {
      return NextResponse.json({
        videos: [],
        nextPageToken: null,
        blockedReason: BLOCKED_REEL_MESSAGE,
      });
    }

    if (!process.env.YOUTUBE_API_KEY) {
      console.error("YOUTUBE_API_KEY is not set");
      return NextResponse.json(
        { error: "YouTube API key is not configured", details: "YOUTUBE_API_KEY environment variable is missing" },
        { status: 500 }
      );
    }

    console.log("Searching YouTube for:", q);

    const directVideoId = !pageToken ? extractYoutubeVideoId(q) : null;
    const cacheKey = directVideoId
      ? `direct:${directVideoId}`
      : `search:${q.trim().toLowerCase()}:${pageToken ?? ""}`;

    const cached = youtubeSearchCache.get(cacheKey);
    if (cached) {
      return NextResponse.json(cached, {
        headers: { "Cache-Control": CACHE_CONTROL_HEADER },
      });
    }

    if (directVideoId) {
      const directUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      directUrl.searchParams.set("part", "snippet,contentDetails");
      directUrl.searchParams.set("id", directVideoId);
      directUrl.searchParams.set("key", process.env.YOUTUBE_API_KEY);

      const directResponse = await fetch(directUrl);
      if (!directResponse.ok) {
        const errorData = await directResponse.text();
        let errorDetails = errorData;
        try {
          const parsed = JSON.parse(errorData);
          errorDetails = parsed.error?.message || JSON.stringify(parsed);
        } catch {
          // Keep errorData as-is if not JSON
        }

        return NextResponse.json(
          {
            error: "Failed to fetch YouTube videos",
            details: errorDetails,
            status: directResponse.status,
            type:
              directResponse.status === 403
                ? "invalid_api_key"
                : directResponse.status === 401
                  ? "auth_error"
                  : directResponse.status === 429
                    ? "quota_exceeded"
                    : "unknown",
          },
          { status: 500 }
        );
      }

      const directData = (await directResponse.json()) as YoutubeVideosApiResponse;
      const directVideos: YoutubeSearchResultVideo[] = [];
      let blockedReason: string | undefined;

      for (const item of directData.items ?? []) {
        if (!item.id || !item.snippet?.title) {
          continue;
        }

        const title = decodeHtmlEntities(item.snippet.title);
        const rawDuration = item.contentDetails?.duration;
        const liveBroadcastContent = item.snippet.liveBroadcastContent;

        const blockCheck = isBlockedYoutubeVideo({
          title,
          description: item.snippet.description,
          tags: item.snippet.tags,
          isoDuration: rawDuration,
          liveBroadcastContent,
          thumbnails: item.snippet.thumbnails,
        });

        if (blockCheck.blocked) {
          blockedReason =
            blockCheck.reason === "short_duration"
              ? BLOCKED_DURATION_MESSAGE
              : BLOCKED_REEL_MESSAGE;
          continue;
        }

        if (
          shouldProbeYoutubeShort(rawDuration, liveBroadcastContent) &&
          (await isYoutubeShortVideo(item.id))
        ) {
          blockedReason = BLOCKED_REEL_MESSAGE;
          continue;
        }

        directVideos.push({
          videoId: item.id,
          title,
          channel: decodeHtmlEntities(item.snippet.channelTitle ?? ""),
          thumbnail:
            item.snippet.thumbnails?.medium?.url ??
            item.snippet.thumbnails?.default?.url,
          duration: formatYoutubeDuration(rawDuration, liveBroadcastContent),
        });
      }

      const directPayload: CachedYoutubeSearchResponse = {
        videos: directVideos,
        nextPageToken: null,
        ...(directVideos.length === 0 && blockedReason ? { blockedReason } : {}),
      };
      if (directVideos.length > 0) {
        youtubeSearchCache.set(cacheKey, directPayload);
      }

      return NextResponse.json(directPayload, {
        headers:
          directVideos.length > 0
            ? { "Cache-Control": CACHE_CONTROL_HEADER }
            : undefined,
      });
    }

    let currentPageToken = pageToken;
    let finalVideos: YoutubeSearchResultVideo[] = [];
    let finalNextPageToken: string | null = null;
    let finalDurationsResolved = true;

    for (let pageAttempt = 0; pageAttempt <= MAX_EMPTY_PAGE_ADVANCES; pageAttempt += 1) {
      const youtubeUrl = new URL("https://www.googleapis.com/youtube/v3/search");

      youtubeUrl.searchParams.set("part", "snippet");
      youtubeUrl.searchParams.set("q", q);
      youtubeUrl.searchParams.set("type", "video");
      youtubeUrl.searchParams.set("maxResults", "12");
      if (currentPageToken) {
        youtubeUrl.searchParams.set("pageToken", currentPageToken);
      }
      youtubeUrl.searchParams.set("key", process.env.YOUTUBE_API_KEY);

      const response = await fetch(youtubeUrl);

      if (!response.ok) {
        const errorData = await response.text();
        console.error("YouTube API error:", {
          status: response.status,
          statusText: response.statusText,
          body: errorData.slice(0, 1000),
        });

        let errorDetails = errorData;
        try {
          const parsed = JSON.parse(errorData);
          errorDetails = parsed.error?.message || JSON.stringify(parsed);
        } catch {
          // Keep errorData as-is if not JSON
        }

        // Log the full error for debugging
        console.log("Full YouTube error response:", errorDetails);

        return NextResponse.json(
          {
            error: "Failed to fetch YouTube videos",
            details: errorDetails,
            status: response.status,
            type:
              response.status === 403
                ? "invalid_api_key"
                : response.status === 401
                  ? "auth_error"
                  : response.status === 429
                    ? "quota_exceeded"
                    : "unknown",
          },
          { status: 500 }
        );
      }

      const data = (await response.json()) as YoutubeSearchApiResponse;

      if (!data.items || data.items.length === 0) {
        if (pageAttempt === 0) {
          console.warn("No items returned from YouTube API for query:", q);
        }
        finalVideos = [];
        finalNextPageToken = null;
        break;
      }

      const validItems = data.items.filter(
        (item) => Boolean(item.id?.videoId && item.snippet)
      );

      if (validItems.length === 0) {
        finalVideos = [];
        finalNextPageToken = data.nextPageToken || null;
        break;
      }

      const allLiveBroadcasts = validItems.every(
        (item) => item.snippet.liveBroadcastContent?.toLowerCase() === "live"
      );

      const detailsById = new Map<string, YoutubeVideoDetailsItem>();
      let durationsResolved = true;

      if (!allLiveBroadcasts) {
        // Extract video IDs for the second API call to get durations and full metadata
        const videoIds = validItems.map((item) => item.id.videoId).join(",");

        const videosUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
        videosUrl.searchParams.set("part", "snippet,contentDetails");
        videosUrl.searchParams.set("id", videoIds);
        videosUrl.searchParams.set("key", process.env.YOUTUBE_API_KEY);

        const videosResponse = await fetch(videosUrl);
        durationsResolved = videosResponse.ok;
        const videosData: YoutubeVideosApiResponse = videosResponse.ok
          ? ((await videosResponse.json()) as YoutubeVideosApiResponse)
          : { items: [] };

        if (videosData.items) {
          videosData.items.forEach((item) => {
            if (item.id) {
              detailsById.set(item.id, item);
            }
          });
        }
      }

      const candidates = validItems
        .map((item) => {
          const details = detailsById.get(item.id.videoId);
          const rawDuration = details?.contentDetails?.duration;
          const liveBroadcastContent =
            details?.snippet?.liveBroadcastContent ??
            item.snippet.liveBroadcastContent;
          const title = decodeHtmlEntities(
            details?.snippet?.title ?? item.snippet.title
          );
          const channel = decodeHtmlEntities(
            details?.snippet?.channelTitle ?? item.snippet.channelTitle
          );
          const description =
            details?.snippet?.description ?? item.snippet.description;
          const tags = details?.snippet?.tags;
          const thumbnails =
            details?.snippet?.thumbnails ?? item.snippet.thumbnails;

          return {
            videoId: item.id.videoId,
            title,
            channel,
            description,
            tags,
            thumbnails,
            thumbnail:
              item.snippet.thumbnails?.medium?.url ??
              details?.snippet?.thumbnails?.medium?.url ??
              item.snippet.thumbnails?.default?.url ??
              details?.snippet?.thumbnails?.default?.url,
            rawDuration,
            liveBroadcastContent,
          };
        })
        .filter((candidate) => {
          return !isBlockedYoutubeVideo({
            title: candidate.title,
            description: candidate.description,
            tags: candidate.tags,
            isoDuration: candidate.rawDuration,
            liveBroadcastContent: candidate.liveBroadcastContent,
            thumbnails: candidate.thumbnails,
          }).blocked;
        });

      const shortCheckResults = await Promise.all(
        candidates.map(async (candidate) => {
          if (
            !shouldProbeYoutubeShort(
              candidate.rawDuration,
              candidate.liveBroadcastContent
            )
          ) {
            return false;
          }
          return isYoutubeShortVideo(candidate.videoId);
        })
      );

      const videos: YoutubeSearchResultVideo[] = candidates
        .filter((_, index) => !shortCheckResults[index])
        .map((candidate) => ({
          videoId: candidate.videoId,
          title: candidate.title,
          channel: candidate.channel,
          thumbnail: candidate.thumbnail,
          duration: formatYoutubeDuration(
            candidate.rawDuration,
            candidate.liveBroadcastContent
          ),
        }));

      finalDurationsResolved = durationsResolved;

      if (videos.length > 0) {
        finalVideos = videos;
        finalNextPageToken = data.nextPageToken || null;
        break;
      }

      const incomingNextPageToken = data.nextPageToken || null;
      if (
        incomingNextPageToken &&
        incomingNextPageToken !== currentPageToken &&
        pageAttempt < MAX_EMPTY_PAGE_ADVANCES
      ) {
        currentPageToken = incomingNextPageToken;
        continue;
      }

      finalVideos = [];
      finalNextPageToken = null;
      break;
    }

    const payload: CachedYoutubeSearchResponse = {
      videos: finalVideos,
      nextPageToken: finalNextPageToken,
    };

    const shouldCache = finalDurationsResolved && finalVideos.length > 0;
    if (shouldCache) {
      youtubeSearchCache.set(cacheKey, payload);
    }

    return NextResponse.json(payload, {
      headers: shouldCache ? { "Cache-Control": CACHE_CONTROL_HEADER } : undefined,
    });
  } catch (error) {
    console.error("YouTube search error:", error);
    const errorMessage = error instanceof Error ? error.message : String(error);
    return NextResponse.json(
      { 
        error: "Failed to search YouTube", 
        details: errorMessage,
        type: errorMessage.includes("API") ? "api_error" : errorMessage.includes("network") ? "network_error" : "unknown"
      },
      { status: 500 }
    );
  }
}
