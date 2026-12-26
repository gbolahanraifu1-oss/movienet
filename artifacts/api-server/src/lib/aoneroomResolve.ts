/**
 * Direct aoneroom / VideoDownloader resolve on the API server.
 * Client-token only (do NOT mix Bearer — causes "invalid token").
 */
import crypto from "node:crypto";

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
    Accept: "application/json",
    "Content-Type": "application/json",
    "X-Client-Info": JSON.stringify({
      timezone: process.env.TZ || "Africa/Lagos",
    }),
    "X-Request-Lang": "en",
    "X-Client-Token": makeClientToken(),
    "X-Caller-Source": "node-frontend",
    Referer: REFERER.replace(/\/?$/, "/") + "en",
    Origin: REFERER.replace(/\/$/, ""),
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  };
  if (String(process.env.AONEROOM_USE_BEARER || (process.env.AONEROOM_BEARER ? "1" : "") || "") === "1") {
    const bearer = process.env.AONEROOM_BEARER || process.env.AONEROOM_TOKEN || "";
    if (bearer) {
      h.Authorization = bearer.startsWith("Bearer ") ? bearer : `Bearer ${bearer}`;
      delete h["X-Client-Token"];
    }
  }
  return h;
}

async function apiCall(
  path: string,
  opts: { method?: string; body?: any; timeout?: number } = {}
): Promise<any> {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  const method = (opts.method || "GET").toUpperCase();
  const res: any = await fetch(url, {
    method,
    headers: headers(),
    body:
      method === "GET" || method === "HEAD"
        ? undefined
        : typeof opts.body === "string"
          ? opts.body
          : JSON.stringify(opts.body || {}),
    signal: AbortSignal.timeout(opts.timeout || 25000),
  } as any);
  if (res.status === 404) {
    throw new Error(
      `aoneroom 404 ${path.split("?")[0]} — use h5-api base, not mobile`
    );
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

function pickSubject(items: any[], title: string, subjectType?: number): any | null {
  if (!Array.isArray(items) || !items.length) return null;
  const n = norm(title);
  const nNoYear = stripYear(n)
    .replace(/\bs\d+\s*-?\s*s\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const nTokens = nNoYear.split(" ").filter((w) => w.length > 1);
  let best: any = null;
  let bestScore = -1;
  for (const it of items) {
    if (subjectType && Number(it.subjectType) && Number(it.subjectType) !== subjectType)
      continue;
    const raw = String(it.title || it.name || "");
    const t = norm(raw);
    if (!t) continue;
    const tNoYear = stripYear(t)
      .replace(/\bs\d+\s*-?\s*s\d+\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    let score = 0;
    if (t === n || tNoYear === nNoYear) score = 100;
    else if (tNoYear.startsWith(nNoYear) || nNoYear.startsWith(tNoYear)) score = 88;
    else {
      const b = tNoYear.split(" ").filter((w) => w.length > 1);
      const inter = b.filter((w) => nTokens.includes(w)).length;
      const union = new Set([...nTokens, ...b]).size || 1;
      if (inter < Math.min(2, nTokens.length)) continue;
      score = Math.round((inter / union) * 80) + inter * 5;
    }
    if (/s\d+\s*-?\s*s\d+/i.test(raw)) score += 8;
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return bestScore >= 50 ? best : null;
}

function isRealMedia(d: any): boolean {
  if (!d || !d.url) return false;
  if (d.vipLocked) return false;
  const size = Number(d.size) || 0;
  const dur = Number(d.duration) || 0;
  if (dur > 0 && dur < 60) return false;
  if (size > 0 && size < 5 * 1024 * 1024) return false;
  if (Number(d.resolution) === 0 && size < 10 * 1024 * 1024) return false;
  return true;
}

export type AoneroomResolveOpts = {
  title?: string;
  season?: string | number;
  episode?: string | number;
  subjectType?: number | string;
  subjectId?: string;
  detailPath?: string;
};

export async function resolveAoneroomDirect(opts: AoneroomResolveOpts): Promise<any> {
  const se = Number(opts.season || 0) || 0;
  const ep = Number(opts.episode || 0) || 0;
  const isSeries = se > 0 || ep > 0 || Number(opts.subjectType) === 2;
  try {
    let subjectId = opts.subjectId ? String(opts.subjectId) : "";
    let detailPath = opts.detailPath ? String(opts.detailPath) : "";
    let matchedTitle = opts.title || opts.subjectId || "";

    if (!subjectId) {
      const baseTitle = String(opts.title || "").trim();
      if (!baseTitle && !subjectId) {
        return { ok: false, success: false, error: "missing_title", via: "direct" };
      }
      const keywords = [
        baseTitle,
        baseTitle.replace(/\s*\((19|20)\d{2}\)\s*$/g, "").trim(),
        baseTitle.replace(/:/g, " ").replace(/\s+/g, " ").trim(),
      ].filter((v, i, a) => v && a.indexOf(v) === i);

      let hit: any = null;
      for (const kw of keywords) {
        const data = await apiCall("/subject/search", {
          method: "POST",
          body: {
            keyword: kw,
            page: 1,
            perPage: 20,
            subjectType: isSeries ? 2 : 0,
          },
        });
        const list = data?.items || data?.list || [];
        hit =
          pickSubject(list, opts.title || kw, isSeries ? 2 : 0) ||
          pickSubject(list, kw, isSeries ? 2 : 0);
        if (hit) break;
      }
      if (!hit) {
        return { ok: false, success: false, error: "title_mismatch_or_not_found", via: "direct" };
      }
      subjectId = String(hit.subjectId || hit.id || "");
      detailPath = String(hit.detailPath || hit.path || "");
      matchedTitle = hit.title || opts.title || "";
    }

    if (!subjectId) {
      return { ok: false, success: false, error: "missing_subjectId", via: "direct" };
    }

    if (isSeries && detailPath) {
      try {
        const detail = await apiCall(
          `/detail?detailPath=${encodeURIComponent(detailPath)}`
        );
        const seasons = detail?.resource?.seasons || [];
        if (se > 0 && seasons.length) {
          const row = seasons.find((x: any) => Number(x.se) === se);
          if (!row) {
            return { ok: false, success: false, error: `season_${se}_missing`, via: "direct" };
          }
        }
      } catch {
        /* optional */
      }
    }

    const q = new URLSearchParams({
      subjectId,
      se: String(isSeries ? se || 1 : 0),
      ep: String(isSeries ? ep || 1 : 0),
      detailPath: detailPath || "",
    });
    q.set("supportCodecs[h264]", "1");
    const dl = await apiCall(`/subject/download?${q.toString()}`, { method: "GET" });

    const qualities = (dl?.downloads || [])
      .filter((d: any) => isRealMedia(d))
      .map((d: any) => ({
        resolution: Number(d.resolution) || 480,
        format: d.format || "MP4",
        size: Number(d.size) || 0,
        url: d.url,
      }));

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
    if (!preferred) preferred = pool[0];

    if (!preferred?.url) {
      return {
        ok: false,
        success: false,
        error:
          dl?.freeNum === 0
            ? "no_free_quality"
            : qualities.length === 0
              ? "trailer_or_vip_only"
              : "no_free_quality",
        subjectId,
        detailPath,
        via: "direct",
      };
    }

    if (!isSeries && best > 0 && best < 70 * 1024 * 1024) {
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
      preferred,
      qualities,
      captions: Array.isArray(dl?.captions) ? dl.captions : [],
      subjectId,
      detailPath,
      meta: { matchedTitle, cover: null },
      via: "direct",
    };
  } catch (e: any) {
    return {
      ok: false,
      success: false,
      error: e?.message || "aoneroom_error",
      via: "direct",
    };
  }
}

/** Alias used by media.ts */
export async function resolveAoneroomFromVps(opts: AoneroomResolveOpts): Promise<any> {
  return resolveAoneroomDirect(opts);
}

export { makeClientToken, isRealMedia };
