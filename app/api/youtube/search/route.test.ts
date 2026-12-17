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

  it("immediately blocks direct YouTube Shorts and Reel URLs without calling upstream APIs", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    const shortsRes = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://www.youtube.com/shorts/jfKfPfyJRdk")
      )
    );
    expect(shortsRes.status).toBe(200);
    await expect(shortsRes.json()).resolves.toEqual({
      videos: [],
      nextPageToken: null,
      blockedReason: "Reels and YouTube Shorts are blocked.",
    });

    const reelRes = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://www.instagram.com/reel/Cxyz12345/")
      )
    );
    expect(reelRes.status).toBe(200);
    await expect(reelRes.json()).resolves.toEqual({
      videos: [],
      nextPageToken: null,
      blockedReason: "Reels and YouTube Shorts are blocked.",
    });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("blocks direct video URLs shorter than 30 seconds or identified as YouTube Shorts", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1) Direct watch URL that is 29s long -> blocked without probing /shorts
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "shortDur123",
                snippet: {
                  title: "29 Second Clip",
                  channelTitle: "Quick Clips",
                  liveBroadcastContent: "none",
                },
                contentDetails: { duration: "PT29S" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      // 2) Direct watch URL that is 45s long and actually a Short (HEAD returns 200)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "realShort12",
                snippet: {
                  title: "Calm Rain Loop",
                  channelTitle: "Rain Creator",
                  liveBroadcastContent: "none",
                },
                contentDetails: { duration: "PT45S" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      // 3) Direct watch URL that is exactly 30s and a regular video (HEAD returns 303)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            items: [
              {
                id: "valid30sVid",
                snippet: {
                  title: "30 Second Piano Prelude",
                  channelTitle: "Piano Lab",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/30s.jpg" } },
                },
                contentDetails: { duration: "PT30S" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )
      )
      .mockResolvedValueOnce(
        new Response(null, {
          status: 303,
          headers: { location: "https://www.youtube.com/watch?v=valid30sVid" },
        })
      );

    vi.stubGlobal("fetch", fetchMock);

    const under30Res = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://www.youtube.com/watch?v=shortDur123")
      )
    );
    expect(under30Res.status).toBe(200);
    await expect(under30Res.json()).resolves.toEqual({
      videos: [],
      nextPageToken: null,
      blockedReason: "Videos shorter than 30 seconds are blocked.",
    });

    const hiddenShortRes = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://youtu.be/realShort12")
      )
    );
    expect(hiddenShortRes.status).toBe(200);
    await expect(hiddenShortRes.json()).resolves.toEqual({
      videos: [],
      nextPageToken: null,
      blockedReason: "Reels and YouTube Shorts are blocked.",
    });

    const exact30Res = await GET(
      new Request(
        "http://localhost/api/youtube/search?q=" +
          encodeURIComponent("https://www.youtube.com/watch?v=valid30sVid")
      )
    );
    expect(exact30Res.status).toBe(200);
    await expect(exact30Res.json()).resolves.toEqual({
      nextPageToken: null,
      videos: [
        {
          videoId: "valid30sVid",
          title: "30 Second Piano Prelude",
          channel: "Piano Lab",
          thumbnail: "https://example.com/30s.jpg",
          duration: "0:30",
        },
      ],
    });
  });

  it("filters out reels, shorts, and videos under 30 seconds from search results while keeping valid tracks", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);

      if (url.startsWith("https://www.googleapis.com/youtube/v3/search")) {
        return new Response(
          JSON.stringify({
            nextPageToken: "PAGE_2",
            items: [
              {
                id: { videoId: "under-30s" },
                snippet: {
                  title: "25s Focus Clip",
                  channelTitle: "Clip Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/u30.jpg" } },
                },
              },
              {
                id: { videoId: "zero-sec" },
                snippet: {
                  title: "Zero Sec Clip",
                  channelTitle: "Clip Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/z0.jpg" } },
                },
              },
              {
                id: { videoId: "title-short" },
                snippet: {
                  title: "Peaceful Rain #shorts",
                  channelTitle: "Shorts Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/ts.jpg" } },
                },
              },
              {
                id: { videoId: "desc-reel" },
                snippet: {
                  title: "Cozy Night",
                  channelTitle: "Reel Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/dr.jpg" } },
                },
              },
              {
                id: { videoId: "tagged-short" },
                snippet: {
                  title: "Lo-Fi Study Loop",
                  channelTitle: "Tag Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/tag.jpg" } },
                },
              },
              {
                id: { videoId: "untagged-short" },
                snippet: {
                  title: "Rain on Window",
                  channelTitle: "Vertical Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/us.jpg" } },
                },
              },
              {
                id: { videoId: "regular-45s" },
                snippet: {
                  title: "45s Piano Interlude",
                  channelTitle: "Piano Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/r45.jpg" } },
                },
              },
              {
                id: { videoId: "probe-fail-open" },
                snippet: {
                  title: "1 Min Ambient Sketch",
                  channelTitle: "Ambient Ch",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/pfo.jpg" } },
                },
              },
              {
                id: { videoId: "long-seo-mix" },
                snippet: {
                  title: "Reel-to-Reel 1 Hour Ambient Study",
                  channelTitle: "Deep Mixes",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/long.jpg" } },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.startsWith("https://www.googleapis.com/youtube/v3/videos")) {
        return new Response(
          JSON.stringify({
            items: [
              { id: "under-30s", contentDetails: { duration: "PT25S" } },
              { id: "zero-sec", contentDetails: { duration: "PT0S" } },
              { id: "title-short", contentDetails: { duration: "PT45S" } },
              {
                id: "desc-reel",
                snippet: { description: "Follow for more #reels!" },
                contentDetails: { duration: "PT55S" },
              },
              {
                id: "tagged-short",
                snippet: { tags: ["lofi", "YouTube Shorts"] },
                contentDetails: { duration: "PT1M20S" },
              },
              { id: "untagged-short", contentDetails: { duration: "PT50S" } },
              { id: "regular-45s", contentDetails: { duration: "PT45S" } },
              { id: "probe-fail-open", contentDetails: { duration: "PT1M" } },
              {
                id: "long-seo-mix",
                snippet: {
                  description: "Full hour mix #shorts",
                  tags: ["shorts", "ambient"],
                },
                contentDetails: { duration: "PT1H" },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url === "https://www.youtube.com/shorts/untagged-short" && init?.method === "HEAD") {
        return new Response(null, { status: 200 });
      }
      if (url === "https://www.youtube.com/shorts/regular-45s" && init?.method === "HEAD") {
        return new Response(null, {
          status: 303,
          headers: { location: "https://www.youtube.com/watch?v=regular-45s" },
        });
      }
      if (url === "https://www.youtube.com/shorts/probe-fail-open" && init?.method === "HEAD") {
        return new Response(null, { status: 429 });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      new Request("http://localhost/api/youtube/search?q=filter+mix+test")
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      nextPageToken: "PAGE_2",
      videos: [
        {
          videoId: "regular-45s",
          title: "45s Piano Interlude",
          channel: "Piano Ch",
          thumbnail: "https://example.com/r45.jpg",
          duration: "0:45",
        },
        {
          videoId: "probe-fail-open",
          title: "1 Min Ambient Sketch",
          channel: "Ambient Ch",
          thumbnail: "https://example.com/pfo.jpg",
          duration: "1:00",
        },
        {
          videoId: "long-seo-mix",
          title: "Reel-to-Reel 1 Hour Ambient Study",
          channel: "Deep Mixes",
          thumbnail: "https://example.com/long.jpg",
          duration: "1:00:00",
        },
      ],
    });

    // Long 1-hour mix must NOT trigger a /shorts HEAD probe
    const probedUrls = fetchMock.mock.calls
      .map(([callUrl]) => String(callUrl))
      .filter((u) => u.startsWith("https://www.youtube.com/shorts/"));
    expect(probedUrls).not.toContain("https://www.youtube.com/shorts/long-seo-mix");
    expect(probedUrls).not.toContain("https://www.youtube.com/shorts/under-30s");
  });

  it("advances to the next search page automatically when a page contains only blocked reels or sub-30s clips", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));

      if (url.pathname === "/youtube/v3/search") {
        if (!url.searchParams.get("pageToken")) {
          return new Response(
            JSON.stringify({
              nextPageToken: "PAGE_WITH_VALID",
              items: [
                {
                  id: { videoId: "only-short-1" },
                  snippet: {
                    title: "Quick Beat #shorts",
                    channelTitle: "Shorts Ch",
                    liveBroadcastContent: "none",
                  },
                },
                {
                  id: { videoId: "only-tiny-1" },
                  snippet: {
                    title: "15s Sample",
                    channelTitle: "Tiny Ch",
                    liveBroadcastContent: "none",
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({
            nextPageToken: "PAGE_3",
            items: [
              {
                id: { videoId: "good-page2-1" },
                snippet: {
                  title: "Deep Focus Synth Mix",
                  channelTitle: "Focus Lab",
                  liveBroadcastContent: "none",
                  thumbnails: { medium: { url: "https://example.com/good2.jpg" } },
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.pathname === "/youtube/v3/videos") {
        const ids = url.searchParams.get("id");
        if (ids?.includes("only-short-1")) {
          return new Response(
            JSON.stringify({
              items: [
                { id: "only-short-1", contentDetails: { duration: "PT40S" } },
                { id: "only-tiny-1", contentDetails: { duration: "PT15S" } },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify({
            items: [
              { id: "good-page2-1", contentDetails: { duration: "PT35M" } },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      throw new Error(`Unexpected URL: ${url.toString()}`);
    });

    vi.stubGlobal("fetch", fetchMock);

    const response = await GET(
      new Request("http://localhost/api/youtube/search?q=all+shorts+page+one")
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      nextPageToken: "PAGE_3",
      videos: [
        {
          videoId: "good-page2-1",
          title: "Deep Focus Synth Mix",
          channel: "Focus Lab",
          thumbnail: "https://example.com/good2.jpg",
          duration: "35:00",
        },
      ],
    });
  });
});
