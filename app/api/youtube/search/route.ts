import { NextResponse } from "next/server";
import { createTtlCache } from "../../../lib/ttlCache";
import {
  decodeHtmlEntities,
  extractYoutubeVideoId,
  formatYoutubeDuration,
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
};

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 150;
const CACHE_CONTROL_HEADER = "public, max-age=180, stale-while-revalidate=300";

const youtubeSearchCache = createTtlCache<CachedYoutubeSearchResponse>({
  ttlMs: SEARCH_CACHE_TTL_MS,
  maxEntries: SEARCH_CACHE_MAX_ENTRIES,
});

type YoutubeSearchItem = {
  id: {
    videoId: string;
  };
  snippet: {
    title: string;
    channelTitle: string;
    liveBroadcastContent?: string;
    thumbnails: {
      medium?: {
        url: string;
      };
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
    channelTitle?: string;
    liveBroadcastContent?: string;
    thumbnails?: {
      medium?: {
        url?: string;
      };
      default?: {
        url?: string;
      };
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
      const directVideos = (directData.items ?? [])
        .filter((item) => Boolean(item.id && item.snippet?.title))
        .map((item) => ({
          videoId: item.id,
          title: decodeHtmlEntities(item.snippet?.title ?? ""),
          channel: decodeHtmlEntities(item.snippet?.channelTitle ?? ""),
          thumbnail:
            item.snippet?.thumbnails?.medium?.url ??
            item.snippet?.thumbnails?.default?.url,
          duration: formatYoutubeDuration(
            item.contentDetails?.duration,
            item.snippet?.liveBroadcastContent
          ),
        }));

      const directPayload: CachedYoutubeSearchResponse = {
        videos: directVideos,
        nextPageToken: null,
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

    const youtubeUrl = new URL("https://www.googleapis.com/youtube/v3/search");

    youtubeUrl.searchParams.set("part", "snippet");
    youtubeUrl.searchParams.set("q", q);
    youtubeUrl.searchParams.set("type", "video");
    youtubeUrl.searchParams.set("maxResults", "12");
    if (pageToken) {
      youtubeUrl.searchParams.set("pageToken", pageToken);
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
          type: response.status === 403 ? "invalid_api_key" : response.status === 401 ? "auth_error" : response.status === 429 ? "quota_exceeded" : "unknown"
        },
        { status: 500 }
      );
    }

    const data = (await response.json()) as YoutubeSearchApiResponse;

    if (!data.items || data.items.length === 0) {
      console.warn("No items returned from YouTube API for query:", q);
      return NextResponse.json({
        videos: [],
        nextPageToken: null
      });
    }

    const validItems = data.items.filter(
      (item) => Boolean(item.id?.videoId && item.snippet)
    );

    if (validItems.length === 0) {
      return NextResponse.json({
        videos: [],
        nextPageToken: data.nextPageToken || null,
      });
    }

    const allLiveBroadcasts = validItems.every(
      (item) => item.snippet.liveBroadcastContent?.toLowerCase() === "live"
    );

    const rawDurationMap = new Map<string, string>();
    let durationsResolved = true;

    if (!allLiveBroadcasts) {
      // Extract video IDs for the second API call to get durations
      const videoIds = validItems.map((item) => item.id.videoId).join(",");

      // Fetch video durations
      const videosUrl = new URL("https://www.googleapis.com/youtube/v3/videos");
      videosUrl.searchParams.set("part", "contentDetails");
      videosUrl.searchParams.set("id", videoIds);
      videosUrl.searchParams.set("key", process.env.YOUTUBE_API_KEY);

      const videosResponse = await fetch(videosUrl);
      durationsResolved = videosResponse.ok;
      const videosData: YoutubeVideosApiResponse = videosResponse.ok
        ? ((await videosResponse.json()) as YoutubeVideosApiResponse)
        : { items: [] };

      // Map raw ISO 8601 duration by videoId for quick lookup
      if (videosData.items) {
        videosData.items.forEach((item) => {
          if (item.contentDetails?.duration) {
            rawDurationMap.set(item.id, item.contentDetails.duration);
          }
        });
      }
    }

    const videos = validItems.map((item) => ({
      videoId: item.id.videoId,
      title: decodeHtmlEntities(item.snippet.title),
      channel: decodeHtmlEntities(item.snippet.channelTitle),
      thumbnail: item.snippet.thumbnails?.medium?.url,
      duration: formatYoutubeDuration(
        rawDurationMap.get(item.id.videoId),
        item.snippet.liveBroadcastContent
      ),
    }));

    const payload: CachedYoutubeSearchResponse = {
      videos,
      nextPageToken: data.nextPageToken || null,
    };

    if (durationsResolved) {
      youtubeSearchCache.set(cacheKey, payload);
    }

    return NextResponse.json(payload, {
      headers: durationsResolved
        ? { "Cache-Control": CACHE_CONTROL_HEADER }
        : undefined,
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
