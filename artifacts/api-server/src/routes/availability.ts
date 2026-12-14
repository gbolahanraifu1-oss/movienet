import { Router } from "express";

const router = Router();

function stripSlash(u: string): string {
  return String(u || "").replace(/\/+$/, "");
}

function envBase(...keys: string[]): string {
  for (const k of keys) {
    const v = process.env[k];
    if (v && String(v).trim()) return String(v).trim();
  }
  return "";
}

function movieBase(): string {
  return stripSlash(
    envBase("MOVIE_API_BASE", "SCRAPER_API_URL", "VPS_BASE", "VITE_MOVIE_API_BASE") || ""
  );
}

function seriesBase(): string {
  const s = envBase("SERIES_API_BASE", "SERIES_VPS_BASE", "VITE_SERIES_API_BASE");
  return stripSlash(s || movieBase());
}

function animeBase(): string {
  const s = envBase("ANIME_API_BASE", "ANIME_VPS_BASE", "VITE_ANIME_API_BASE");
  return stripSlash(s || movieBase());
}

function scraperFor(source: string): string {
  if (source === "series") return seriesBase();
  if (source === "anime") return animeBase();
  return movieBase();
}

function normalizeSource(raw: string | null | undefined): string {
  const s = String(raw || "movie").toLowerCase().trim();
  if (s === "anime" || s === "animepahe") return "anime";
  if (s === "series" || s === "tv" || s === "o2") return "series";
  if (s === "sports" || s === "sport") return "sports";
  return "movie";
}

const SECRET =
  process.env.SCRAPER_API_SECRET ||
  process.env.API_SECRET ||
  process.env.VPS_SECRET ||
  "";

function hasUsableLink(data: any): boolean {
  if (!data || typeof data !== "object") return false;
  const download =
    data?.downloadInfo?.url || data?.download || data?.sources?.[0]?.url || null;
  const streamUrl = data?.stream?.url || null;
  return !!(download || streamUrl || data?.downloadwellaUrl || data?.episodeUrl);
}

async function probeVps(
  base: string,
  q: string,
  source: string,
  season: string,
  episode: string,
  mode: string,
  timeoutMs: number
): Promise<{ ok: boolean; data: any }> {
  const params = new URLSearchParams();
  params.set("q", q);
  params.set("source", source);
  if (mode) params.set("mode", mode);
  if (source === "anime" || source === "series") {
    params.set("episode", episode);
    params.set("season", season);
  }
  if (SECRET) params.set("secret", SECRET);

  const url = `${base}/api/download?${params.toString()}`;
  const r: any = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const data: any = await r.json().catch(() => ({}));
  const ok = !!(r.ok && (data?.success || data?.ok || hasUsableLink(data)) && hasUsableLink(data));
  return { ok, data };
}

/**
 * GET /api/availability?q=&source=movie|series|anime&season=&episode=
 *
 * 1) Fast cache-only probe
 * 2) If miss, one live scrape attempt (so slow cache isn't a fake "Request")
 */
router.get("/availability", async (req: any, res: any) => {
  const q = String(req.query?.q || req.query?.title || "").trim();
  const source = normalizeSource(req.query?.source || req.query?.type || "movie");
  const episode = String(req.query?.episode || req.query?.ep || "1");
  const season = String(req.query?.season || "1");
  const base = scraperFor(source);

  if (!q) {
    res.status(400).json({ available: false, error: "Missing title (q)" });
    return;
  }

  // 1) Mongo first (movies / series / anime)
  if (source !== "sports") {
    try {
      const { findCachedMedia } = await import("../lib/mongoCache.js");
      const hit = await findCachedMedia({ title: q, source, season, episode });
      if (hit) {
        res.json({
          available: true,
          cached: true,
          mongo: true,
          source,
        });
        return;
      }
    } catch (e: any) {
      console.warn("[availability] mongo", e?.message);
    }
  }

  if (!base) {
    res.json({ available: false, error: "Scraper base not configured", source });
    return;
  }

  try {
    // 1) cache-first (quick)
    try {
      const cacheHit = await probeVps(base, q, source, season, episode, "cache", 10000);
      if (cacheHit.ok) {
        res.json({
          available: true,
          cached: true,
          source,
          routedTo: base,
        });
        return;
      }
    } catch {
      /* fall through to live */
    }

    // 2) live scrape (avoid false Request on slow cache)
    const live = await probeVps(base, q, source, season, episode, "", 45000);
    res.json({
      available: live.ok,
      cached: !!live.data?.cached,
      source,
      routedTo: base,
      ...(live.ok ? {} : { error: live.data?.error || "not in library" }),
    });
  } catch (e: any) {
    res.json({
      available: false,
      cached: false,
      source,
      error: e?.message || "probe failed",
      soft: true, // UI: don't treat as hard "missing" if you prefer pending state
    });
  }
});

export default router;
