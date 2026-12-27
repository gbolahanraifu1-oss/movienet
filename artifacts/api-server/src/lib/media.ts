/** media.ts v2.5 — series VPS http OK; honest errors; aoneroom+mongo */
/**
 * Proxy to scraper VPS — split by source:
 *   movie  → MOVIE_API_BASE / SCRAPER_API_URL / NKIRI_API_URL
 *   series → SERIES_API_BASE (fallback: movie base)
 *   anime  → ANIME_API_BASE  (fallback: movie base)
 *   sports → movie base (no Mongo)
 *
 * Media flow for movie/series/anime:
 *   1) Mongo cache hit → return stream/download immediately
 *   2) else VPS scrape /api/download
 *
 * Stream modes from cache/VPS:
 *   - hls / normal → player "normal" path
 *   - direct (mp4/mkv) → used heavily for anime when file URL is stored
 *
 * Do NOT force http→https (Spaceify HTTP :port must stay http).
 */
const DEFAULT_API = "https://movienetapi.hidenplay.net";

function stripSlash(u: string): string {
  return String(u || "").trim().replace(/\/$/, "");
}

function envBase(...keys: string[]): string {
  for (const k of keys) {
    const v = process.env[k];
    if (v && String(v).trim()) return stripSlash(v);
  }
  return "";
}

/** Preserve scheme; only add https if scheme missing */
function normalizeApiBase(raw: string, fallback = DEFAULT_API): string {
  let u = stripSlash(raw);
  if (!u) return stripSlash(fallback) || DEFAULT_API;
  // rewrite legacy hidencloud → default movie host
  u = u
    .replace(/https?:\/\/pat\.hidencloud\.com:?\d*/gi, DEFAULT_API)
    .replace(/https?:\/\/[^/]*hidencloud\.com:?\d*/gi, DEFAULT_API);
  if (!/^https?:\/\//i.test(u)) {
    u = "https://" + u.replace(/^\/+/, "");
  }
  return stripSlash(u) || DEFAULT_API;
}

function movieBase(): string {
  return normalizeApiBase(
    envBase(
      "MOVIE_API_BASE",
      "SCRAPER_API_URL",
      "NKIRI_API_URL",
      "VPS_BASE",
      "VITE_MOVIE_API_BASE"
    ) || DEFAULT_API
  );
}

function seriesBase(): string {
  const s = envBase(
    "SERIES_API_BASE",
    "SERIES_VPS_BASE",
    "VITE_SERIES_API_BASE"
  );
  return s ? normalizeApiBase(s, movieBase()) : movieBase();
}

function animeBase(): string {
  const s = envBase(
    "ANIME_API_BASE",
    "ANIME_VPS_BASE",
    "VITE_ANIME_API_BASE"
  );
  return s ? normalizeApiBase(s, movieBase()) : movieBase();
}

function scraperFor(source: string): string {
  if (source === "series") {
    const b = seriesBase();
    if (!b) console.warn("[media] SERIES_API_BASE empty — falling back");
    return b;
  }
  if (source === "anime") return animeBase();
  return movieBase();
}


async function fetchVpsJson(url: string, ms = 55000): Promise<{ ok: boolean; status: number; data: any; error?: string }> {
  try {
    const r: any = await fetch(url, { signal: AbortSignal.timeout(ms) } as any);
    const data = await r.json().catch(() => ({}));
    return { ok: !!r.ok, status: Number(r.status) || 0, data };
  } catch (e: any) {
    return {
      ok: false,
      status: 0,
      data: {},
      error: e?.name === "TimeoutError" || /abort/i.test(String(e?.message))
        ? "vps_timeout"
        : String(e?.message || "vps_unreachable"),
    };
  }
}

const SECRET =
  process.env.SCRAPER_API_SECRET ||
  process.env.NKIRI_API_SECRET ||
  process.env.STREAM_API_SECRET ||
  process.env.API_SECRET ||
  process.env.VPS_SECRET ||
  "";

type FetchRes = {
  ok: boolean;
  status: number;
  json: () => Promise<any>;
};

function isAoneroomCdn(url: string): boolean {
  return /hakunaymatata\.com|aoneroom\.com|videodownloader\.site/i.test(url);
}

/** Correct Referer so CDN does not 403/429 as anonymous browser */
function cdnReferer(url: string, fallback?: string): string {
  if (isAoneroomCdn(url)) return "https://videodownloader.site/";
  if (fallback && /^https?:\/\//i.test(fallback)) return fallback;
  return "https://videodownloader.site/";
}

function normalizeSource(raw: string | null | undefined): string {
  const s = String(raw || "movie").toLowerCase().trim();
  if (s === "anime" || s === "animepahe") return "anime";
  if (s === "sports" || s === "sport") return "sports";
  // series only — o2tvseries removed from active path
  if (s === "series" || s === "tv" || s === "tvseries") return "series";
  // movie providers all map to movie channel (aoneroom / nkiri / netnaija / 9jarock)
  if (
    s === "nkiri" ||
    s === "netnaija" ||
    s === "aoneroom" ||
    s === "moviebox" ||
    s === "fz" ||
    s === "fzmovies" ||
    s === "9jarock" ||
    s === "njarock" ||
    s === "movie"
  ) {
    return "movie";
  }
  return "movie";
}

function normalizePayload(data: any, fallbackTitle = ""): Record<string, any> {
  const download =
    data?.downloadInfo?.url ||
    data?.download ||
    data?.sources?.[0]?.url ||
    data?.downloadwellaUrl ||
    data?.pageUrl ||
    data?.redirectUrl ||
    data?.moviePageUrl ||
    null;
  const landing =
    data?.downloadwellaUrl ||
    data?.pageUrl ||
    data?.redirectUrl ||
    data?.moviePageUrl ||
    null;
  const isLanding =
    !!landing &&
    (!data?.download || /downloadwella|thenkiri|netnaija|thefzmovies/i.test(String(download || landing)));
  let stream = data?.stream || null;
  if (stream && typeof stream === "object" && !stream.url && download) {
    stream = { ...stream, url: download };
  }
  if (
    !stream &&
    download &&
    (data?.mode === "hls" || data?.type === "hls" || /\.m3u8(\?|$)/i.test(String(download)))
  ) {
    stream = {
      mode: "hls",
      url: download,
      referer: data?.referer || "https://iptv-org.github.io/",
      source: data?.source,
    };
  }
  if (!stream && download && /\.(mp4|mkv|webm)(\?|$)/i.test(String(download))) {
    stream = {
      mode: "direct",
      url: download,
      referer: data?.stream?.referer || data?.referer || "https://thenkiri.com/",
      source: data?.source,
    };
  }
  // Non-HLS, non-file URL → normal stream (movies/series player path)
  if (!stream && download) {
    stream = {
      mode: data?.mode || "normal",
      url: download,
      referer: data?.referer || null,
      source: data?.source,
    };
  }
  const resolvedMode =
    (stream && stream.mode) || data?.mode || (download ? "normal" : null);
  return {
    success: true,
    ok: true,
    title: data?.title || fallbackTitle,
    source: data?.source || null,
    type: data?.type || null,
    mode: resolvedMode,
    download,
    landing: landing || null,
    isLanding: !!isLanding,
    downloadInfo: data?.downloadInfo || (download ? { url: download } : null),
    stream,
    sources: data?.sources || (download ? [{ url: download }] : []),
    referer: data?.referer || stream?.referer || null,
    episode: data?.episode,
    season: data?.season,
    cached: data?.cached,
    mongo: data?.mongo,
    message: data?.message,
  };
}


async function logMediaHit(entry: Record<string, any>) {
  try {
    const { logMediaRequest } = await import("./mongoCache.js");
    await logMediaRequest(entry);
  } catch {
    /* optional */
  }
}


/** Live aoneroom resolve via movie VPS — returns CDN urls only (never host website). */
async function resolveAoneroomFromVps(opts: {
  title?: string;
  subjectId?: string;
  detailPath?: string;
  season?: string | number;
  episode?: string | number;
  subjectType?: string | number;
}): Promise<any> {
  // 1) Prefer direct aoneroom API on this server (works when movie VPS is offline)
  //    Uses Mongo subjectId/detailPath when provided, else title search.
  try {
    const { resolveAoneroomDirect } = await import("./aoneroomResolve.js");
    const direct = await resolveAoneroomDirect({
      ...opts,
      title: String(opts.title || opts.subjectId || ""),
    });
    if (direct?.success && (direct.download || (direct.qualities && direct.qualities.length))) {
      return direct;
    }
    // keep going to VPS if direct miss (optional)
  } catch (e: any) {
    // fall through to VPS
  }

  // 2) Fallback: movie VPS proxy
  const base = movieBase();
  if (!base) {
    throw new Error("aoneroom direct failed and movie VPS not configured");
  }
  const q = new URLSearchParams();
  if (opts.title) q.set("title", String(opts.title));
  if (opts.subjectId) q.set("subjectId", String(opts.subjectId));
  if (opts.detailPath) q.set("detailPath", String(opts.detailPath));
  if (opts.season != null && opts.season !== "") q.set("season", String(opts.season));
  if (opts.episode != null && opts.episode !== "") q.set("episode", String(opts.episode));
  if (opts.subjectType != null && opts.subjectType !== "") {
    q.set("subjectType", String(opts.subjectType));
  }
  if (SECRET) q.set("secret", SECRET);
  const url = `${base}/aoneroom/resolve?${q.toString()}`;
  const r: any = await fetch(url, { signal: AbortSignal.timeout(35000) } as any);
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok && !j?.ok) {
    throw new Error(j?.error || `aoneroom resolve ${r.status}`);
  }
  return j;
}

export function registerMedia(app: any): void {

  /**
   * GET /api/media/resolve
   * Live aoneroom qualities + captions (CDN only). Used by Download UI picker.
   * Query: title|q, season, episode, subjectId, detailPath
   */
  app.get("/api/media/resolve", async (req: any, res: any): Promise<void> => {
    try {
      const title = String(req.query?.title || req.query?.q || "").trim();
      const subjectId = String(req.query?.subjectId || "").trim();
      const detailPath = String(req.query?.detailPath || "").trim();
      const season = req.query?.season ?? req.query?.se;
      const episode = req.query?.episode ?? req.query?.ep;
      const provider = String(req.query?.provider || "aoneroom").toLowerCase();
      const src = normalizeSource(req.query?.source || "movie");
      if (!title && !(subjectId && detailPath)) {
        res.status(400).json({ ok: false, error: "title or subjectId+detailPath required" });
        return;
      }
      // Prefer ids from mongo if title-only
      let sid = subjectId;
      let dpath = detailPath;
      if (title && (!sid || !dpath)) {
        try {
          const { findCachedMedia } = await import("./mongoCache.js");
          const hit = await findCachedMedia({
            title,
            source: src === "series" || src === "tv" ? "series" : "movie",
            season: String(season || "1"),
            episode: String(episode || "1"),
          });
          const d = hit?.data || {};
          sid = sid || String(d.subjectId || "") || "";
          dpath = dpath || String(d.detailPath || "") || "";
        } catch {
          /* optional */
        }
      }
      if (provider && provider !== "aoneroom" && provider !== "moviebox") {
        // Non-aoneroom: fall through to classic VPS /api/download via /api/media
        const base = scraperFor(src === "series" ? "series" : "movie");
        const params = new URLSearchParams();
        params.set("q", title || sid);
        params.set("source", src === "series" ? "series" : "movie");
        params.set("provider", provider);
        if (season != null) params.set("season", String(season));
        if (episode != null) params.set("episode", String(episode));
        if (SECRET) params.set("secret", SECRET);
        const r: any = await fetch(`${base}/api/download?${params}`, {
          signal: AbortSignal.timeout(55000),
        } as any);
        const data: any = await r.json().catch(() => ({}));
        const dl =
          data?.download || data?.downloadInfo?.url || data?.sources?.[0]?.url;
        res.json({
          ok: !!dl,
          success: !!dl,
          error: dl ? null : data?.error || "not found",
          download: dl || null,
          qualities: dl
            ? [{ resolution: 480, format: "MP4", url: dl, size: 0 }]
            : [],
          captions: [],
          provider,
          source: src,
        });
        return;
      }
      const out = await resolveAoneroomFromVps({
        title: title || undefined,
        subjectId: sid || undefined,
        detailPath: dpath || undefined,
        season,
        episode,
        subjectType: src === "series" ? 2 : 1,
      });
      // Never expose third-party website — only CDN file urls
      const qualities = Array.isArray(out?.qualities) ? out.qualities : [];
      const captions = Array.isArray(out?.captions) ? out.captions : [];
      const preferred = out?.preferred || qualities.find((x: any) => x.resolution === 480) || qualities[0] || null;
      // Remember ids in mongo (no expiring mp4 stored as permanent)
      if (out?.subjectId && out?.detailPath && title) {
        try {
          const { rememberAoneroomMeta } = await import("./mongoCache.js");
          void rememberAoneroomMeta({
            title,
            source: "movie",
            subjectId: out.subjectId,
            detailPath: out.detailPath,
            season,
            episode,
            cover: out?.meta?.cover?.url || out?.meta?.cover,
            matchedTitle: out?.meta?.matchedTitle,
          });
        } catch {
          /* optional until function deployed */
        }
      }
      void logMediaHit({
        q: title,
        source: "movie",
        path: "aoneroom_resolve",
        success: !!out?.ok,
        download: qualities.length > 0,
      });
      res.json({
        ok: !!out?.ok,
        error: out?.error || null,
        subjectId: out?.subjectId || sid || null,
        detailPath: out?.detailPath || dpath || null,
        qualities,
        captions,
        preferred,
        meta: out?.meta || null,
        // convenience for old clients: preferred as download
        success: !!preferred?.url,
        download: preferred?.url || null,
        title: out?.meta?.matchedTitle || title,
        source: "aoneroom",
        proxyDownload: preferred?.url
          ? `/api/proxy-download?url=${encodeURIComponent(preferred.url)}&filename=${encodeURIComponent(
              String(out?.meta?.matchedTitle || title || "video").replace(/[^\w.\-]+/g, "_").slice(0, 80) + ".mp4"
            )}`
          : null,
      });
    } catch (e: any) {
      res.status(502).json({ ok: false, success: false, error: e?.message || "resolve failed", qualities: [], captions: [] });
    }
  });

  app.get("/api/media", async (req: any, res: any): Promise<void> => {
    const q = String(req.query?.q || "").trim();
    const source = normalizeSource(
      req.query?.source || req.query?.category || "movie"
    );
    const episode = String(req.query?.episode || req.query?.ep || "1");
    const season = String(req.query?.season || "1");
    const tmdb = String(req.query?.tmdb || req.query?.id || "").trim();
    const base = scraperFor(source);

    if (!q && !tmdb) {
      res.status(400).json({ success: false, error: "Missing q or tmdb" });
      return;
    }

    // Mongo fast path — movies / series / anime only (sports stays VPS-only)
    if (source !== "sports" && q) {
      try {
        const { findCachedMedia } = await import("./mongoCache.js");
        const hit = await findCachedMedia({
          title: q,
          source,
          season,
          episode,
        });
        if (hit) {
          let dl = hit.download || (hit.data as any)?.download || null;
          let epPage =
            (hit.data as any)?.episodeUrl ||
            (hit.data as any)?.pageUrl ||
            (hit.data as any)?.cacheDownload ||
            null;
          const isTvSeriesPage = (u: string) =>
            /tvseries\.in|episode\.php\?fileid=/i.test(String(u || ""));
          // Stale or page-only links: ask series VPS for a fresh direct
          if (
            (source === "series" || source === "tv") &&
            (isTvSeriesPage(String(dl || "")) ||
              isTvSeriesPage(String(epPage || "")) ||
              !dl ||
              /tvseries\.in/i.test(String(dl)))
          ) {
            try {
              const sbase = scraperFor("series");
              if (sbase) {
                const params = new URLSearchParams();
                params.set("q", q);
                params.set("source", "series");
                params.set("season", String(season || "1"));
                params.set("episode", String(episode || "1"));
                params.set("mode", "download");
                if (epPage) params.set("episodeUrl", String(epPage));
                if (SECRET) params.set("secret", SECRET);
                const rr: any = await fetch(`${sbase}/api/download?${params}`, {
                  signal: AbortSignal.timeout(50000),
                } as any);
                const jd: any = await rr.json().catch(() => ({}));
                const fresh =
                  jd?.download ||
                  jd?.downloadInfo?.url ||
                  jd?.sources?.[0]?.url ||
                  null;
                if (fresh && !isTvSeriesPage(String(fresh))) {
                  dl = fresh;
                } else if (jd?.episodeUrl) {
                  epPage = jd.episodeUrl;
                }
              }
            } catch (re: any) {
              console.warn("[media] series refresh", re?.message || re);
            }
          }
          const payload = normalizePayload(
            {
              success: true,
              ...(hit.data || {}),
              download: dl,
              episodeUrl: epPage,
              stream: hit.stream,
              mode: hit.mode || (isTvSeriesPage(String(dl || "")) ? "redirect" : "direct"),
              cached: true,
              mongo: true,
              source: hit.source || "tvseries",
            },
            q
          );
          (payload as any).mongo = true;
          (payload as any).cached = true;
          if (payload.download && typeof payload.download === "string" && !isTvSeriesPage(payload.download)) {
            const fn = String(payload.title || q || "video")
              .replace(/[^\w.\-]+/g, "_")
              .slice(0, 80);
            (payload as any).proxyDownload =
              `/api/proxy-download?url=${encodeURIComponent(payload.download)}&filename=${encodeURIComponent(fn + ".mp4")}`;
          }
          void logMediaHit({
            q,
            source,
            path: "mongo",
            success: true,
            download: !!payload.download,
          });
          // If still only episode page, fall through to VPS full scrape
          if (
            payload.download &&
            !isTvSeriesPage(String(payload.download)) &&
            (payload.success || payload.download)
          ) {
            res.json(payload);
            return;
          }
          if (epPage && !payload.download) {
            // keep falling through
          } else if (payload.download && !isTvSeriesPage(String(payload.download))) {
            res.json(payload);
            return;
          }
        }
      } catch (e: any) {
        // Mongo optional — fall through to VPS
        console.warn("[media] mongo fast path", e?.message || e);
      }
    }

    // Live aoneroom resolve for movies + series (quality/subtitle path)
    if ((source === "movie" || source === "series" || source === "tv") && q) {
      try {
        const isSeries = source === "series" || source === "tv";
        const out = await resolveAoneroomFromVps({
          title: q,
          season: isSeries ? season : undefined,
          episode: isSeries ? episode : undefined,
          subjectType: isSeries ? 2 : 1,
        });
        const preferred =
          out?.preferred ||
          (Array.isArray(out?.qualities) &&
            (out.qualities.find((x: any) => x.resolution === 480) || out.qualities[0]));
        if (out?.ok && preferred?.url) {
          const fn = String(out?.meta?.matchedTitle || q || "video")
            .replace(/[^\w.\-]+/g, "_")
            .slice(0, 80);
          const payload = normalizePayload(
            {
              success: true,
              title: out?.meta?.matchedTitle || q,
              download: preferred.url,
              stream: preferred.url,
              mode: "direct",
              qualities: out.qualities,
              captions: out.captions,
              subjectId: out.subjectId,
              detailPath: out.detailPath,
              source: "aoneroom",
              aoneroom: true,
            },
            q
          );
          (payload as any).proxyDownload =
            `/api/proxy-download?url=${encodeURIComponent(preferred.url)}&filename=${encodeURIComponent(fn + ".mp4")}`;
          (payload as any).qualities = out.qualities;
          (payload as any).captions = out.captions;
          (payload as any).aoneroom = true;
          try {
            const { rememberAoneroomMeta } = await import("./mongoCache.js");
            void rememberAoneroomMeta({
              title: q,
              source: isSeries ? "series" : "movie",
              season: isSeries ? String(season || "1") : undefined,
              episode: isSeries ? String(episode || "1") : undefined,
              subjectId: out.subjectId,
              detailPath: out.detailPath,
              matchedTitle: out?.meta?.matchedTitle,
              cover: out?.meta?.cover?.url || out?.meta?.cover,
            });
          } catch {
            /* optional */
          }
          void logMediaHit({
            q,
            source,
            path: "aoneroom",
            success: true,
            download: true,
          });
          res.json(payload);
          return;
        }
      } catch (e: any) {
        console.warn("[media] aoneroom", e?.message || e);
      }
    }

    try {
      let url: string;

      if (q) {
        const params = new URLSearchParams();
        params.set("q", q);
        params.set("source", source);
        if (source === "anime" || source === "series" || source === "sports") {
          params.set("episode", episode);
          params.set("season", season);
        }
        const mode = String(req.query?.mode || "").trim();
        if (mode) params.set("mode", mode);
        if (SECRET) params.set("secret", SECRET);
        url = `${base}/api/download?${params.toString()}`;
      } else if (tmdb && source !== "sports") {
        if (source === "anime" || source === "series") {
          const qs = new URLSearchParams();
          if (SECRET) qs.set("secret", SECRET);
          qs.set("source", source);
          url = `${base}/tv/${encodeURIComponent(tmdb)}/${encodeURIComponent(season)}/${encodeURIComponent(episode)}?${qs.toString()}`;
        } else {
          url = `${base}/movie/${encodeURIComponent(tmdb)}`;
          if (SECRET) url += `?secret=${encodeURIComponent(SECRET)}`;
        }
      } else {
        res.status(400).json({ success: false, error: "Missing q" });
        return;
      }

      let r: any;
      let data: any = {};
      try {
        r = await fetch(url, { signal: AbortSignal.timeout(55000) } as any);
        data = await r.json().catch(() => ({}));
      } catch (fe: any) {
        res.status(502).json({
          success: false,
          error: fe?.name === "TimeoutError" ? "vps_timeout" : String(fe?.message || "vps_fetch_failed"),
          routedTo: base,
          hint: "API could not complete fetch to VPS — check firewall from Vercel to this host",
        });
        return;
      }

      if (!r.ok && !data?.success && !data?.ok) {
        res.status(r.status || 404).json({
          success: false,
          error: data?.error || "Unavailable",
          routedTo: base,
        });
        return;
      }

      if (!data?.success && !data?.ok && !data?.download && !data?.stream) {
        res.status(404).json({
          success: false,
          error: data?.error || "Not found",
          routedTo: base,
        });
        return;
      }

      const payload = normalizePayload(data, q);
      (payload as any).routedTo = base;
      if (payload.download && typeof payload.download === "string") {
        const fn = String(payload.title || q || "video")
          .replace(/[^\w.\-]+/g, "_")
          .slice(0, 80);
        (payload as any).proxyDownload =
          `/api/proxy-download?url=${encodeURIComponent(payload.download)}&filename=${encodeURIComponent(fn + ".mp4")}`;
      }
      res.json(payload);
    } catch (e: any) {
      res.status(502).json({
        success: false,
        error: e?.message || "Unavailable",
        routedTo: base,
      });
    }
  });

  app.get("/api/play-hls", (req: any, res: any): void => {
    const raw = String(req.query?.url || "").trim();
    const referer = String(
      req.query?.referer || "https://videodownloader.site/"
    ).trim();
    const source = normalizeSource(req.query?.source || "movie");
    const base = scraperFor(source);
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ success: false, error: "Missing or invalid url" });
      return;
    }
    // Prefer HLS playlist (not raw MP4 in the player). Segment still proxied same-origin.
    const playlist =
      `/api/hls-playlist?url=${encodeURIComponent(raw)}` +
      `&referer=${encodeURIComponent(referer)}` +
      `&source=${encodeURIComponent(source)}`;
    const playUrl =
      `/api/stream-proxy?url=${encodeURIComponent(raw)}` +
      `&referer=${encodeURIComponent(referer)}` +
      `&source=${encodeURIComponent(source)}`;
    res.json({
      success: true,
      playUrl: playlist,
      directProxy: playUrl,
      hls: true,
      referer,
      routedTo: base,
    });
  });

  /**
   * Single-file HLS wrapper: player loads m3u8; media goes through stream-proxy (inline).
   * Not a full ffmpeg re-encode — stops casual "save video as" on raw MP4 URL in the player.
   * Download path remains /api/proxy-download (attachment).
   */
  app.get("/api/hls-playlist", (req: any, res: any): void => {
    const raw = String(req.query?.url || "").trim();
    const referer = String(
      req.query?.referer || "https://videodownloader.site/"
    ).trim();
    const source = normalizeSource(req.query?.source || "movie");
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).type("text/plain").send("missing url");
      return;
    }
    const seg =
      `/api/stream-proxy?url=${encodeURIComponent(raw)}` +
      `&referer=${encodeURIComponent(referer)}` +
      `&source=${encodeURIComponent(source)}`;
    // Absolute path relative to this host — browsers resolve against API origin
    const body =
      "#EXTM3U\n" +
      "#EXT-X-VERSION:3\n" +
      "#EXT-X-TARGETDURATION:36000\n" +
      "#EXT-X-MEDIA-SEQUENCE:0\n" +
      "#EXT-X-PLAYLIST-TYPE:VOD\n" +
      "#EXTINF:36000.0,\n" +
      seg +
      "\n#EXT-X-ENDLIST\n";
    res.setHeader("Content-Type", "application/vnd.apple.mpegurl");
    res.setHeader("Cache-Control", "no-store");
    res.send(body);
  });

  /**
   * GET /api/stream-proxy?url=&referer=&source=
   * Pipes remote media for playback (Content-Disposition: inline).
   */
  app.get("/api/stream-proxy", async (req: any, res: any): Promise<void> => {
    const raw = String(req.query?.url || "").trim();
    const referer = String(req.query?.referer || "https://megaplay.buzz/").trim();
    const source = normalizeSource(req.query?.source || "movie");
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ success: false, error: "Missing or invalid url" });
      return;
    }
    try {
      const base = scraperFor(source);
      // Prefer VPS stream (handles host headers); fallback fetch direct
      let upstream: any = null;
      if (base) {
        const vpsUrl =
          `${base}/stream?url=${encodeURIComponent(raw)}` +
          (SECRET ? `&secret=${encodeURIComponent(SECRET)}` : "") +
          `&referer=${encodeURIComponent(referer)}`;
        try {
          upstream = await fetch(vpsUrl, {
            headers: { "User-Agent": "Mozilla/5.0", Referer: referer },
            signal: AbortSignal.timeout(120000),
            redirect: "follow",
          } as any);
        } catch {
          upstream = null;
        }
      }
      if (!upstream || !upstream.ok) {
        upstream = await fetch(raw, {
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: referer,
            Accept: "*/*",
          },
          signal: AbortSignal.timeout(120000),
          redirect: "follow",
        } as any);
      }
      if (!upstream || !upstream.ok) {
        res.status(upstream?.status || 502).json({
          success: false,
          error: "Upstream stream failed",
        });
        return;
      }
      const ct = ((upstream as any).headers?.get?.("content-type") || (upstream as any).headers?.["content-type"] || "video/mp4") as string;
      res.setHeader("Content-Type", ct);
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Access-Control-Allow-Origin", "*");
      const upHeaders: any = (upstream as any).headers || {};
      const getH = (k: string) =>
        typeof upHeaders.get === "function" ? upHeaders.get(k) : upHeaders[k];
      let len: string | null =
        getH("content-length") ||
        (() => {
          const cr = getH("content-range");
          const m = cr && /\/(\d+)\s*$/.exec(String(cr));
          return m ? m[1] : null;
        })();
      const knownStreamSize = Math.max(
        0,
        parseInt(String(req.query?.size || "0"), 10) || 0
      );
      if (!len && knownStreamSize > 0) len = String(knownStreamSize);
      if (!len) {
        try {
          const head: any = await fetch(raw, {
            method: "HEAD",
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
              Referer: referer,
            },
            signal: AbortSignal.timeout(12000),
            redirect: "follow",
          } as any);
          const hl =
            head?.headers?.get?.("content-length") ||
            head?.headers?.["content-length"];
          if (hl && Number(hl) > 0) len = String(hl);
        } catch {
          /* ignore */
        }
      }
      if (len) {
        res.setHeader("Content-Length", len);
        res.setHeader("Accept-Ranges", "bytes");
      }
      res.status(200);
      const body: any = (upstream as any).body;
      if (body && typeof body.getReader === "function") {
        const { Readable } = await import("node:stream");
        (Readable as any).fromWeb(body).pipe(res);
      } else if (typeof (upstream as any).arrayBuffer === "function") {
        const buf = Buffer.from(await (upstream as any).arrayBuffer());
        if (!len) res.setHeader("Content-Length", String(buf.length));
        res.end(buf);
      } else {
        res.end();
      }
    } catch (e: any) {
      if (!res.headersSent) {
        res.status(502).json({ success: false, error: e?.message || "stream proxy failed" });
      }
    }
  });

  /**
   * GET /api/proxy-download?url=&filename=
   * Forces download (attachment) — not inline play.
   */

  /** Browser GET — purge old fzmovies.host from Mongo (secret) */
  app.get("/api/admin/mongo-purge-old-fz", async (req: any, res: any): Promise<void> => {
    const secret = String(req.query?.secret || req.headers["x-vps-secret"] || "");
    if (!SECRET || secret !== SECRET) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }
    try {
      const { purgeOldFzFromMongo } = await import("./mongoCache.js");
      const r = await purgeOldFzFromMongo();
      res.json(r);
    } catch (e: any) {
      res.status(500).json({ ok: false, error: e?.message || "purge failed" });
    }
  });

  app.get("/api/proxy-download", async (req: any, res: any): Promise<void> => {
    const raw = String(req.query?.url || "").trim();
    const filename = String(req.query?.filename || "video.mp4")
      .replace(/[^\w.\-]+/g, "_")
      .slice(0, 120) || "video.mp4";
    const source = normalizeSource(req.query?.source || "movie");
    // Known size from aoneroom/quality list (bytes) — fills Content-Length when CDN omits it
    const knownSize = Math.max(0, parseInt(String(req.query?.size || "0"), 10) || 0);
    const referer = cdnReferer(
      raw,
      String(req.query?.referer || "").trim() || undefined
    );
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ success: false, error: "Missing or invalid url" });
      return;
    }
    try {
      // Prefer movie VPS stream proxy (handles large files + CDN headers)
      const base =
        scraperFor(isAoneroomCdn(raw) ? "movie" : source) || scraperFor("movie");
      let upstream: any = null;
      if (base) {
        const vpsUrl =
          `${base}/stream?url=${encodeURIComponent(raw)}` +
          (SECRET ? `&secret=${encodeURIComponent(SECRET)}` : "") +
          `&referer=${encodeURIComponent(referer)}`;
        try {
          upstream = await fetch(vpsUrl, {
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
              Referer: referer,
              Origin: "https://videodownloader.site",
            },
            signal: AbortSignal.timeout(180000),
            redirect: "follow",
          } as any);
        } catch {
          upstream = null;
        }
      }
      if (!upstream || !upstream.ok) {
        upstream = await fetch(raw, {
          headers: {
            "User-Agent":
              "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
            Referer: "https://videodownloader.site/",
            Origin: "https://videodownloader.site",
            Accept: "*/*",
            "Accept-Language": "en-US,en;q=0.9",
            Connection: "keep-alive",
          },
          signal: AbortSignal.timeout(180000),
          redirect: "follow",
        } as any);
      }
      // Retry once without Origin on 426
      if (upstream && (upstream.status === 426 || upstream.status === 403)) {
        try {
          upstream = await fetch(raw, {
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
              Referer: "https://videodownloader.site/",
              Accept: "*/*",
            },
            signal: AbortSignal.timeout(180000),
            redirect: "follow",
          } as any);
        } catch {
          /* keep previous */
        }
      }
      if (!upstream || !upstream.ok) {
        const st = upstream?.status || 502;
        // 426/403 on CDN: signed link often still works as browser navigation
        if (
          isAoneroomCdn(raw) &&
          (st === 426 || st === 403 || st === 401)
        ) {
          // Do NOT return raw CDN for browser navigation (Chrome SSL / unsafe warnings)
          res.status(st).json({
            success: false,
            error: "proxy_blocked",
            status: st,
            message:
              "CDN blocked server proxy. Tap Download again for a fresh signed link — download stays on MovieNet.",
          });
          return;
        }
        res.status(st).json({
          success: false,
          error: "Upstream download failed",
          status: st,
          hint:
            st === 429
              ? "CDN rate limit — wait 1–2 min and retry"
              : st === 426
                ? "CDN requires browser download — retry from quality picker"
                : "Link may be expired; open Download again to re-resolve",
        });
        return;
      }
      const ct = (typeof (upstream as any).headers?.get === "function" ? (upstream as any).headers.get("content-type") : (upstream as any).headers?.["content-type"]) || "application/octet-stream";
      if (/text\/html|application\/xhtml|application\/json|text\/plain/i.test(ct)) {
        res.status(410).json({
          success: false,
          error: "link_expired_or_blocked",
          message:
            "Host did not return a video file (page/json). Link expired or blocked — open Download again for a fresh link.",
        });
        return;
      }
      const upLen = Number((typeof (upstream as any).headers?.get === "function" ? (upstream as any).headers.get("content-length") : (upstream as any).headers?.["content-length"]) || 0);
      if (upLen > 0 && upLen < 50000) {
        res.status(410).json({
          success: false,
          error: "file_too_small",
          message: "Upstream file too small to be a movie — link likely expired. Try Download again.",
        });
        return;
      }
      res.setHeader("Content-Type", ct.includes("html") ? "application/octet-stream" : ct);
      {
        const safe = filename.replace(/[\r\n"]/g, "").slice(0, 180) || "video.mp4";
        const star = encodeURIComponent(safe);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${safe}"; filename*=UTF-8''${star}`
        );
      }
      res.setHeader("Cache-Control", "no-store");
      const upH: any = (upstream as any).headers || {};
      const gh = (k: string) => (typeof upH.get === "function" ? upH.get(k) : upH[k]);
      let len: string | null =
        gh("content-length") ||
        (() => {
          const cr = gh("content-range");
          const m = cr && /\/(\d+)\s*$/.exec(String(cr));
          return m ? m[1] : null;
        })();
      if (!len && knownSize > 0) len = String(knownSize);
      if (!len) {
        try {
          const head: any = await fetch(raw, {
            method: "HEAD",
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
              Referer: referer,
              Origin: "https://videodownloader.site",
            },
            signal: AbortSignal.timeout(12000),
            redirect: "follow",
          } as any);
          const hl =
            head?.headers?.get?.("content-length") ||
            head?.headers?.["content-length"];
          if (hl && Number(hl) > 0) len = String(hl);
        } catch {
          /* ignore */
        }
      }
      if (len) {
        res.setHeader("Content-Length", len);
        res.setHeader("Accept-Ranges", "bytes");
      }
      res.status(200);
      const body: any = upstream.body;
      if (body && typeof body.getReader === "function") {
        const { Readable } = await import("node:stream");
        (Readable as any).fromWeb(body).pipe(res);
      } else {
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (!len) res.setHeader("Content-Length", String(buf.length));
        res.end(buf);
      }
    } catch (e: any) {
      if (!res.headersSent) {
        res.status(502).json({ success: false, error: e?.message || "proxy download failed" });
      }
    }
  });

  app.get("/api/nkiri", async (req: any, res: any): Promise<void> => {
    const q = String(req.query?.q || "").trim();
    const base = movieBase();
    if (!q) {
      res.status(400).json({ success: false, error: "Missing q" });
      return;
    }
    try {
      const params = new URLSearchParams();
      params.set("q", q);
      params.set("source", "movie");
      if (SECRET) params.set("secret", SECRET);
      const r: any = await fetch(`${base}/api/download?${params.toString()}`, {
        signal: AbortSignal.timeout(55000),
      });
      const data: any = await r.json().catch(() => ({}));
      if (data?.success || data?.download) {
        res.json(normalizePayload(data, q));
        return;
      }
      res.status(404).json({ success: false, error: data?.error || "No download link" });
    } catch (e: any) {
      res.status(502).json({ success: false, error: e?.message || "Unavailable" });
    }
  });
}
