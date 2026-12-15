import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "./route";

describe("GET /api/youtube/search", () => {
  const originalYoutubeApiKey = process.env.YOUTUBE_API_KEY;

  beforeEach(() => {
    process.env.YOUTUBE_API_KEY = "test-youtube-api-key";
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    if (originalYoutubeApiKey === undefined) {
      delete process.env.YOUTUBE_API_KEY;
    } else {
      process.env.YOUTUBE_API_KEY = originalYoutubeApiKey;
    }
  });

  it("handles out-of-range HTML entities without failing with HTTP 500 and formats >=24h and live durations", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            nextPageToken: "NEXT_TOKEN",
            items: [
              {
                id: { videoId: "vid-entity" },
                snippet: {
                  title: "Lofi &amp; Rain &#39;Mix&#39; &#99999999; &#x110000; &constructor;",
                  channelTitle: "Focus&#39;s Radio &#x1F3B5; &#55296;",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/1.jpg" } },
                },
              },
              {
                id: { videoId: "vid-26h" },
                snippet: {
                  title: "26 Hour Ambient Stream",
                  channelTitle: "Deep Ambient",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/2.jpg" } },
                },
              },
              {
                id: { videoId: "vid-live-p0d" },
                snippet: {
                  title: "24/7 Lofi Study Radio",
                  channelTitle: "Lofi Girl",
                  thumbnails: { medium: { url: "https://example.com/3.jpg" } },
                },
              },
              {
                id: { videoId: "vid-live-flag" },
                snippet: {
                  title: "Live Synthwave Beats",
                  channelTitle: "Synth Radio",
                  liveBroadcastContent: "live",
                  thumbnails: { medium: { url: "https://example.com/4.jpg" } },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              { id: "vid-entity", contentDetails: { duration: "PT12M5S" } },
              { id: "vid-26h", contentDetails: { duration: "P1DT2H" } },
              { id: "vid-live-p0d", contentDetails: { duration: "P0D" } },
              { id: "vid-live-flag", contentDetails: { duration: "PT0S" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      );

    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      new Request("http://localhost/api/youtube/search?q=ambient+study")
    );

    const searchRequestUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(searchRequestUrl.searchParams.get("maxResults")).toBe("12");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      nextPageToken: "NEXT_TOKEN",
      videos: [
        {
          videoId: "vid-entity",
          title: "Lofi & Rain 'Mix' &#99999999; &#x110000; &constructor;",
          channel: "Focus's Radio 🎵 &#55296;",
          thumbnail: "https://example.com/1.jpg",
          duration: "12:05",
        },
        {
          videoId: "vid-26h",
          title: "26 Hour Ambient Stream",
          channel: "Deep Ambient",
          thumbnail: "https://example.com/2.jpg",
          duration: "26:00:00",
        },
        {
          videoId: "vid-live-p0d",
          title: "24/7 Lofi Study Radio",
          channel: "Lofi Girl",
          thumbnail: "https://example.com/3.jpg",
          duration: "LIVE",
        },
        {
          videoId: "vid-live-flag",
          title: "Live Synthwave Beats",
          channel: "Synth Radio",
          thumbnail: "https://example.com/4.jpg",
          duration: "LIVE",
        },
      ],
    });
  });

  it("still marks live broadcasts as LIVE when the video details request fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                id: { videoId: "live-1" },
                snippet: {
                  title: "24/7 Chill Stream",
                  channelTitle: "Chill Radio",
                  liveBroadcastContent: "live",
                  thumbnails: { medium: { url: "https://example.com/live.jpg" } },
                },
              },
              {
                id: { videoId: "vod-1" },
                snippet: {
                  title: "Regular Track",
                  channelTitle: "Ambient Lab",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/vod.jpg" } },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response("Upstream error", { status: 503 }));

    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      new Request("http://localhost/api/youtube/search?q=chill")
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      nextPageToken: null,
      videos: [
        {
          videoId: "live-1",
          title: "24/7 Chill Stream",
          channel: "Chill Radio",
          thumbnail: "https://example.com/live.jpg",
          duration: "LIVE",
        },
        {
          videoId: "vod-1",
          title: "Regular Track",
          channel: "Ambient Lab",
          thumbnail: "https://example.com/vod.jpg",
          duration: "0:00",
        },
      ],
    });
  });

  it("looks up a direct YouTube video URL via the videos endpoint instead of keyword search", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: "jfKfPfyJRdk",
              snippet: {
                title: "lofi hip hop radio &#x1F4DA;",
                channelTitle: "Lofi Girl",
                liveBroadcastContent: "live",
                thumbnails: { medium: { url: "https://example.com/lofi.jpg" } },
              },
              contentDetails: { duration: "P0D" },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://youtu.be/jfKfPfyJRdk?si=test")
      )
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const requestedUrl = String(fetchMock.mock.calls[0]?.[0]);
    expect(requestedUrl).toContain("https://www.googleapis.com/youtube/v3/videos");
    expect(requestedUrl).toContain("id=jfKfPfyJRdk");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      nextPageToken: null,
      videos: [
        {
          videoId: "jfKfPfyJRdk",
          title: "lofi hip hop radio 📚",
          channel: "Lofi Girl",
          thumbnail: "https://example.com/lofi.jpg",
          duration: "LIVE",
        },
      ],
    });
  });

  it("caches repeat search responses and skips the durations API call when all results are live", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          items: [
            {
              id: { videoId: "live-only-1" },
              snippet: {
                title: "24/7 Deep Focus Live",
                channelTitle: "Focus Live",
                liveBroadcastContent: "live",
                thumbnails: { medium: { url: "https://example.com/live-only.jpg" } },
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    vi.stubGlobal("fetch", fetchMock);

    const first = await GET(
      new Request("http://localhost/api/youtube/search?q=live+focus+stream")
    );
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toContain("max-age=");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Repeat query with different casing should be served from cache with no upstream calls
    const second = await GET(
      new Request("http://localhost/api/youtube/search?q=Live+Focus+Stream")
    );
    expect(second.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(second.json()).resolves.toEqual({
      nextPageToken: null,
      videos: [
        {
          videoId: "live-only-1",
          title: "24/7 Deep Focus Live",
          channel: "Focus Live",
          thumbnail: "https://example.com/live-only.jpg",
          duration: "LIVE",
        },
      ],
    });
  });
});
