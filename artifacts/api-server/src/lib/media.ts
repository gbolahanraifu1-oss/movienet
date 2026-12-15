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
  if (source === "series") return seriesBase();
  if (source === "anime") return animeBase();
  return movieBase();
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

function normalizeSource(raw: string | null | undefined): string {
  const s = String(raw || "movie").toLowerCase().trim();
  if (s === "anime" || s === "animepahe") return "anime";
  if (s === "sports" || s === "sport") return "sports";
  if (s === "series" || s === "tv" || s === "o2" || s === "o2tvseries") return "series";
  if (s === "nkiri" || s === "netnaija" || s === "movie") return "movie";
  return "movie";
}

function normalizePayload(data: any, fallbackTitle = ""): Record<string, any> {
  const download =
    data?.downloadInfo?.url ||
    data?.download ||
    data?.sources?.[0]?.url ||
    null;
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

export function registerMedia(app: any): void {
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
          const payload = normalizePayload(
            {
              success: true,
              ...(hit.data || {}),
              download: hit.download,
              stream: hit.stream,
              mode: hit.mode,
              cached: true,
              mongo: true,
              source: hit.source,
            },
            q
          );
          (payload as any).mongo = true;
          (payload as any).cached = true;
          if (payload.download && typeof payload.download === "string") {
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
          res.json(payload);
          return;
        }
      } catch (e: any) {
        // Mongo optional — fall through to VPS
        console.warn("[media] mongo fast path", e?.message || e);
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

      const r: any = await fetch(url, {
        signal: AbortSignal.timeout(55000),
      });
      const data: any = await r.json().catch(() => ({}));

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
      req.query?.referer || "https://megaplay.buzz/"
    ).trim();
    const source = normalizeSource(req.query?.source || "movie");
    const base = scraperFor(source);
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ success: false, error: "Missing or invalid url" });
      return;
    }
    // Same-origin HTTPS proxy — browser never hits CDN cert or mixed-content VPS http
    const playUrl =
      `/api/stream-proxy?url=${encodeURIComponent(raw)}` +
      `&referer=${encodeURIComponent(referer)}` +
      `&source=${encodeURIComponent(source)}`;
    res.json({ success: true, playUrl, referer, routedTo: base });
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
      const ct = upstream.headers.get("content-type") || "video/mp4";
      res.setHeader("Content-Type", ct);
      res.setHeader("Content-Disposition", "inline");
      res.setHeader("Cache-Control", "public, max-age=300");
      res.setHeader("Access-Control-Allow-Origin", "*");
      const len = upstream.headers.get("content-length");
      if (len) res.setHeader("Content-Length", len);
      res.status(200);
      const body: any = upstream.body;
      if (body && typeof body.getReader === "function") {
        const { Readable } = await import("node:stream");
        (Readable as any).fromWeb(body).pipe(res);
      } else {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.end(buf);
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
  app.get("/api/proxy-download", async (req: any, res: any): Promise<void> => {
    const raw = String(req.query?.url || "").trim();
    const filename = String(req.query?.filename || "video.mp4")
      .replace(/[^\w.\-]+/g, "_")
      .slice(0, 120) || "video.mp4";
    const referer = String(req.query?.referer || "https://megaplay.buzz/").trim();
    const source = normalizeSource(req.query?.source || "movie");
    if (!raw || !/^https?:\/\//i.test(raw)) {
      res.status(400).json({ success: false, error: "Missing or invalid url" });
      return;
    }
    try {
      const base = scraperFor(source);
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
          error: "Upstream download failed",
        });
        return;
      }
      const ct = upstream.headers.get("content-type") || "application/octet-stream";
      // Host returned landing page (downloadwella "Create download link") — never save as .mp4
      if (/text\/html|application\/xhtml/i.test(ct) || /text\/html/i.test(filename)) {
        res.status(410).json({
          success: false,
          error: "link_expired_html",
          message:
            "This file host returned a webpage instead of a video. The direct link expired — use Request or wait for a cache refresh.",
        });
        return;
      }
      res.setHeader("Content-Type", ct.includes("html") ? "application/octet-stream" : ct);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename.replace(/"/g, "")}"`
      );
      res.setHeader("Cache-Control", "no-store");
      const len = upstream.headers.get("content-length");
      if (len) res.setHeader("Content-Length", len);
      res.status(200);
      const body: any = upstream.body;
      if (body && typeof body.getReader === "function") {
        const { Readable } = await import("node:stream");
        (Readable as any).fromWeb(body).pipe(res);
      } else {
        const buf = Buffer.from(await upstream.arrayBuffer());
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
