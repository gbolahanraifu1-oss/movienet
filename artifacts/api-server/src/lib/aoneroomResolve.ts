/**
 * Direct aoneroom / VideoDownloader resolve on the API server.
 * Force H5 API (mobile api.aoneroom.com returns 404).
 */
import crypto from "node:crypto";

/** Mobile base 404s — always prefer H5 unless explicitly overridden with a working host */
const BASE = (
  process.env.AONEROOM_API_BASE ||
  "https://h5-api.aoneroom.com/wefeed-h5api-bff"
).replace(/api\.aoneroom\.com\/wefeed-mobile-bff/i, "h5-api.aoneroom.com/wefeed-h5api-bff");

const REFERER =
  process.env.AONEROOM_REFERER || "https://videodownloader.site/";

function makeClientToken(): string {
  const ts = Math.floor(Date.now() / 1000);
  const rev = String(ts).split("").reverse().join("");
  const hash = crypto.createHash("md5").update(rev).digest("hex");
  return `${ts},${hash}`;
}

function headers(): Record<string, string> {
  const h: Record<string, string> = {
    accept: "application/json",
    "content-type": "application/json",
    "x-source": "downloader",
    "x-request-lang": "en",
    "x-client-info": JSON.stringify({
      timezone: process.env.TZ || "Africa/Lagos",
    }),
    "X-Caller-Source": "movienet-api",
    "X-Client-Token": makeClientToken(),
    Referer: REFERER,
    Origin: REFERER.replace(/\/$/, ""),
    "User-Agent":
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  };
  const bearer = process.env.AONEROOM_BEARER || process.env.AONEROOM_TOKEN || "";
  if (bearer) h.Authorization = bearer.startsWith("Bearer ") ? bearer : `Bearer ${bearer}`;
  return h;
}

async function apiCall(
  path: string,
  opts: { method?: string; body?: string; timeout?: number } = {}
): Promise<any> {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  const method = (opts.method || "GET").toUpperCase();
  const res: any = await fetch(url, {
    method,
    headers: headers(),
    body: method === "GET" || method === "HEAD" ? undefined : opts.body,
    signal: AbortSignal.timeout(opts.timeout || 25000),
  } as any);
  if (res.status === 404) {
    throw new Error(`aoneroom 404 ${path.split("?")[0]} — check AONEROOM_API_BASE (use h5-api, not mobile)`);
  }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || (json.code != null && json.code !== 0)) {
    throw new Error(json.message || json.reason || `aoneroom ${res.status}`);
  }
  return json.data != null ? json.data : json;
}

function norm(s: string): string {
  return String(s || "")
    .toLowerCase()
    .replace(/['']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripYear(s: string): string {
  return String(s || "")
    .replace(/\(?\b(19|20)\d{2}\b\)?/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function pickSubject(items: any[], title: string, season?: number): any | null {
  if (!Array.isArray(items) || !items.length) return null;
  const n = norm(title);
  const nNoYear = stripYear(n).replace(/\bs\d+\b/g, " ").replace(/\s+/g, " ").trim();
  const nTokens = nNoYear.split(" ").filter((w) => w.length > 1);
  const yearWanted = (String(title).match(/\b((?:19|20)\d{2})\b/) || [])[1] || "";
  const seWanted = season && season > 0 ? season : 0;
  let best: any = null;
  let bestScore = -1;
  for (const it of items) {
    const raw = String(it.title || it.name || "");
    const t = norm(raw);
    if (!t) continue;
    const tNoYear = stripYear(t).replace(/\bs\d+\b/g, " ").replace(/\s+/g, " ").trim();
    const yearHit = (raw.match(/\b((?:19|20)\d{2})\b/) || [])[1] || "";
    const seField = Number(it.season) || 0;
    const seFromTitle = Number((raw.match(/\bS(?:eason)?\s*(\d+)\b/i) || [])[1] || 0);
    let score = 0;
    if (t === n) score = 100;
    else if (tNoYear === nNoYear) score = 92;
    else if (tNoYear.startsWith(nNoYear) || nNoYear.startsWith(tNoYear)) score = 85;
    else {
      const b = tNoYear.split(" ").filter((w) => w.length > 1);
      const inter = b.filter((w) => nTokens.includes(w)).length;
      const union = new Set([...nTokens, ...b]).size || 1;
      const jaccard = inter / union;
      if (inter < Math.min(2, nTokens.length) && jaccard < 0.55) continue;
      score = Math.round(jaccard * 80) + inter * 5;
      score -= Math.abs(b.length - nTokens.length) * 2;
    }
    if (yearWanted && yearHit === yearWanted) score += 15;
    if (seWanted) {
      if (seField === seWanted || seFromTitle === seWanted) score += 25;
      else if (seField || seFromTitle) score -= 10;
    }
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  if (bestScore < 45) return null;
  return best;
}

/** Reject aoneroom trailers / stubs (common when ep not free) */
function isRealMedia(d: any): boolean {
  if (!d?.url || d.vipLocked) return false;
  const size = Number(d.size) || 0;
  const duration = Number(d.duration) || 0;
  const res = Number(d.resolution) || 0;
  if (duration > 0 && duration < 60) return false; // trailer seconds
  if (size > 0 && size < 5 * 1024 * 1024) return false; // < 5MB
  if (res > 0 && ![360, 480, 720, 1080].includes(res) && res < 240) return false;
  return true;
}

export async function resolveAoneroomDirect(opts: {
  title?: string;
  subjectId?: string;
  detailPath?: string;
  season?: string | number;
  episode?: string | number;
  subjectType?: string | number;
}): Promise<{
  ok: boolean;
  success: boolean;
  error?: string;
  title?: string;
  download?: string | null;
  preferred?: any;
  qualities?: any[];
  captions?: any[];
  subjectId?: string;
  detailPath?: string;
  source?: string;
  mode?: string;
  via?: string;
  meta?: any;
}> {
  const se = Number(opts.season || 0) || 0;
  const ep = Number(opts.episode || 0) || 0;
  let subjectId = opts.subjectId ? String(opts.subjectId) : "";
  let detailPath = opts.detailPath ? String(opts.detailPath) : "";
  let matchedTitle = opts.title || "";
  let seUse = se;

  if ((!subjectId || !detailPath) && opts.title) {
    const subjectType =
      opts.subjectType != null
        ? Number(opts.subjectType)
        : se || ep
          ? 2
          : 0;
    const baseTitle = String(opts.title)
      .replace(/\s*S\d+\s*E\d+.*$/i, "")
      .replace(/\s*Season\s*\d+.*$/i, "")
      .trim();
    const keywords = Array.from(
      new Set(
        [
          String(opts.title).trim(),
          baseTitle,
          se > 0 ? `${baseTitle} S${se}` : "",
          stripYear(baseTitle),
        ].filter(Boolean)
      )
    );
    let hit: any = null;
    for (const kw of keywords) {
      const data = await apiCall("/subject/search", {
        method: "POST",
        body: JSON.stringify({
          keyword: kw,
          page: 1,
          perPage: 20,
          subjectType: subjectType === 2 ? 2 : 0,
        }),
      });
      const list = data?.items || data?.list || [];
      hit = pickSubject(list, opts.title || kw, se || undefined);
      if (!hit) hit = pickSubject(list, kw, se || undefined);
      if (hit) break;
    }
    if (!hit) {
      return {
        ok: false,
        success: false,
        error: "title_mismatch_or_not_found",
        via: "direct",
      };
    }
    subjectId = String(hit.subjectId || hit.id || "");
    detailPath = String(hit.detailPath || hit.path || "");
    matchedTitle = hit.title || opts.title || "";
    // Prefer catalog season field when searching "Breaking Bad S2" style posters
    if (Number(hit.season) > 0) seUse = Number(hit.season);
  }

  if (!subjectId) {
    return { ok: false, success: false, error: "missing_subjectId", via: "direct" };
  }

  const q = new URLSearchParams({
    subjectId,
    se: String(seUse || se || 0),
    ep: String(ep || 0),
    detailPath: detailPath || "",
    "supportCodecs[h264]": "1",
  });
  const dl = await apiCall(`/subject/download?${q.toString()}`, { method: "GET" });

  const qualities = (dl?.downloads || [])
    .filter((d: any) => isRealMedia(d))
    .map((d: any) => ({
      resolution: Number(d.resolution) || 480,
      format: d.format || "MP4",
      size: Number(d.size) || 0,
      url: d.url,
    }));

  // Prefer 360/480 free
  const freeRes = qualities.filter((x: any) => [360, 480].includes(x.resolution));
  const pool = freeRes.length ? freeRes : qualities;

  let preferred: any = null;
  let best = 0;
  for (const qy of pool) {
    const sz = Number(qy.size) || 0;
    if (sz >= best) {
      best = sz;
      preferred = qy;
    }
  }
  if (!preferred) preferred = pool.find((x: any) => x.resolution === 480) || pool[0];

  if (!preferred?.url) {
    return {
      ok: false,
      success: false,
      error: qualities.length === 0 ? "no_free_or_trailer_only" : "no_free_quality",
      subjectId,
      detailPath,
      via: "direct",
    };
  }

  // Movies only: reject tiny files
  const MIN = 70 * 1024 * 1024;
  if (!(se || ep) && best > 0 && best < MIN) {
    return {
      ok: false,
      success: false,
      error: `too_small_${(best / (1024 * 1024)).toFixed(1)}MB`,
      subjectId,
      detailPath,
      via: "direct",
    };
  }

  return {
    ok: true,
    success: true,
    title: matchedTitle,
    download: preferred.url,
    preferred,
    qualities: pool,
    captions: (dl?.captions || []).filter((c: any) => c?.url),
    subjectId,
    detailPath,
    source: "VideoDownloader",
    mode: "direct",
    via: "direct",
    meta: { matchedTitle, season: seUse, episode: ep },
  };
}
