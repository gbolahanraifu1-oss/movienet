/** aoneroomResolve v2.5.1 — MovieBox mobile-bff + H5 download, multi-base, strict title */
/**
 * Same stack as MovieBox APK: wefeed-mobile-bff (play-info/resource) + wefeed-h5api-bff (subject/download)
 */
import crypto from "node:crypto";

const REFERER =
  process.env.AONEROOM_REFERER || "https://videodownloader.site/";

function apiBases(): string[] {
  const env = (process.env.AONEROOM_API_BASE || "").trim().replace(/\/$/, "");
  const list: string[] = [];
  if (env) list.push(env);
  list.push(
    "https://i-api.aoneroom.com/wefeed-mobile-bff",
    "https://h5-api.aoneroom.com/wefeed-h5api-bff",
    "https://api3.aoneroom.com/wefeed-mobile-bff",
    "https://api4.aoneroom.com/wefeed-mobile-bff"
  );
  const seen = new Set<string>();
  return list.filter((b) => {
    if (seen.has(b)) return false;
    seen.add(b);
    return true;
  });
}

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
      "Mozilla/5.0 (Linux; Android 13; Pixel 6) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  };
  if (
    String(
      process.env.AONEROOM_USE_BEARER ||
        (process.env.AONEROOM_BEARER ? "1" : "") ||
        ""
    ) === "1"
  ) {
    const bearer = process.env.AONEROOM_BEARER || process.env.AONEROOM_TOKEN || "";
    if (bearer) {
      h.Authorization = bearer.startsWith("Bearer ")
        ? bearer
        : `Bearer ${bearer}`;
      delete h["X-Client-Token"];
    }
  }
  return h;
}

async function rawCall(
  base: string,
  path: string,
  opts: { method?: string; body?: any; timeout?: number } = {}
): Promise<any> {
  const url = path.startsWith("http")
    ? path
    : `${base.replace(/\/$/, "")}${path.startsWith("/") ? path : "/" + path}`;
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
    signal: AbortSignal.timeout(opts.timeout || 22000),
  } as any);
  if (res.status === 404) {
    const err: any = new Error("aoneroom 404");
    err.status = 404;
    throw err;
  }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || (json.code != null && json.code !== 0)) {
    throw new Error(json.message || json.reason || `aoneroom ${res.status}`);
  }
  return json.data != null ? json.data : json;
}

async function apiCallAny(
  path: string,
  opts: { method?: string; body?: any; timeout?: number } = {}
): Promise<{ data: any; base: string }> {
  let lastErr: any = null;
  for (const base of apiBases()) {
    try {
      const data = await rawCall(base, path, opts);
      return { data, base };
    } catch (e: any) {
      lastErr = e;
      continue;
    }
  }
  throw lastErr || new Error("aoneroom_all_bases_failed");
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

/** Strict title pick — no King→Tulsa King, no movie→season packs */
function pickSubject(
  items: any[],
  title: string,
  subjectType?: number
): any | null {
  if (!Array.isArray(items) || !items.length) return null;
  const n = norm(title);
  const nNoYear = stripYear(n)
    .replace(/\bs\d+\s*-?\s*s\d+\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const nTokens = nNoYear.split(" ").filter((w) => w.length > 1);
  if (!nTokens.length) return null;
  let best: any = null;
  let bestScore = -1;
  for (const it of items) {
    if (
      subjectType &&
      Number(it.subjectType) &&
      Number(it.subjectType) !== Number(subjectType)
    )
      continue;
    const raw = String(it.title || it.name || "");
    const t = norm(raw);
    if (!t) continue;
    if (Number(subjectType) === 1 && /s\d+\s*-?\s*s\d+/i.test(raw)) continue;
    const tNoYear = stripYear(t)
      .replace(/\bs\d+\s*-?\s*s\d+\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const tTokens = tNoYear.split(" ").filter((w) => w.length > 1);
    let score = 0;
    if (t === n || tNoYear === nNoYear) {
      score = 100;
    } else {
      const extra = tTokens.filter((w) => !nTokens.includes(w) && w.length > 2);
      const missing = nTokens.filter(
        (w) => !tTokens.includes(w) && w.length > 2
      );
      if (extra.length >= 1 && nTokens.length <= 2) continue;
      if (extra.length > missing.length + 1) continue;
      const inter = tTokens.filter((w) => nTokens.includes(w)).length;
      if (inter < Math.min(nTokens.length, 2) && inter < nTokens.length)
        continue;
      if (nTokens.length === 1) {
        if (tTokens.length !== 1 || tTokens[0] !== nTokens[0]) continue;
        score = 95;
      } else {
        const union = new Set([...nTokens, ...tTokens]).size || 1;
        score = Math.round((inter / union) * 100);
        if (score < 70) continue;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = it;
    }
  }
  return bestScore >= 70 ? best : null;
}

function isRealMedia(d: any): boolean {
  if (!d) return false;
  const url = d.url || d.playUrl || d.downloadUrl || d.fileUrl || "";
  if (!url || d.vipLocked || d.vip || d.needVip) return false;
  const size = Number(d.size || d.fileSize || 0) || 0;
  const dur = Number(d.duration || d.durationSec || 0) || 0;
  if (dur > 0 && dur < 60) return false;
  if (size > 0 && size < 5 * 1024 * 1024) return false;
  if (
    Number(d.resolution || d.quality || 0) === 0 &&
    size > 0 &&
    size < 10 * 1024 * 1024
  )
    return false;
  return true;
}

function extractDownloads(payload: any): any[] {
  if (!payload || typeof payload !== "object") return [];
  const lists: any[][] = [];
  for (const key of [
    "downloads",
    "resources",
    "list",
    "playList",
    "streams",
  ]) {
    if (Array.isArray(payload[key])) lists.push(payload[key]);
  }
  if (payload.resource) {
    if (Array.isArray(payload.resource.downloads))
      lists.push(payload.resource.downloads);
    if (Array.isArray(payload.resource.list)) lists.push(payload.resource.list);
  }
  if (payload.playInfo) {
    if (Array.isArray(payload.playInfo.downloads))
      lists.push(payload.playInfo.downloads);
    if (Array.isArray(payload.playInfo.list)) lists.push(payload.playInfo.list);
  }
  const out: any[] = [];
  const seen = new Set<string>();
  for (const arr of lists) {
    for (const d of arr) {
      const url = d && (d.url || d.playUrl || d.downloadUrl || d.fileUrl);
      if (!url || seen.has(url)) continue;
      seen.add(url);
      out.push({
        url,
        resolution: Number(d.resolution || d.quality || d.height || 0) || 0,
        size: Number(d.size || d.fileSize || 0) || 0,
        duration: Number(d.duration || d.durationSec || 0) || 0,
        format: d.format || d.container || "MP4",
        vipLocked: !!(d.vipLocked || d.vip || d.needVip),
      });
    }
  }
  return out;
}

export type AoneroomResolveOpts = {
  title?: string;
  season?: string | number;
  episode?: string | number;
  subjectType?: number | string;
  subjectId?: string;
  detailPath?: string;
};

async function resolveStreams(
  subjectId: string,
  detailPath: string,
  se: number,
  ep: number,
  isSeries: boolean
) {
  const attempts: Array<() => Promise<{ data: any; base: string }>> = [
    () => {
      const q = new URLSearchParams({ subjectId });
      if (isSeries) {
        q.set("se", String(se || 1));
        q.set("ep", String(ep || 1));
      }
      return apiCallAny(`/subject-api/play-info/v2?${q}`, { method: "GET" });
    },
    () => {
      const q = new URLSearchParams({ subjectId });
      if (detailPath) q.set("detailPath", detailPath);
      if (isSeries) {
        q.set("se", String(se || 1));
        q.set("ep", String(ep || 1));
      }
      return apiCallAny(`/subject-api/resource/v2?${q}`, { method: "GET" });
    },
    () => {
      const q = new URLSearchParams({ subjectId });
      return apiCallAny(`/subject-api/resource?${q}`, { method: "GET" });
    },
    () => {
      const q = new URLSearchParams({
        subjectId,
        se: String(isSeries ? se || 1 : 0),
        ep: String(isSeries ? ep || 1 : 0),
        detailPath: detailPath || "",
      });
      q.set("supportCodecs[h264]", "1");
      return apiCallAny(`/subject/download?${q}`, { method: "GET" });
    },
    () =>
      apiCallAny(`/subject/play?subjectId=${encodeURIComponent(subjectId)}`, {
        method: "GET",
      }),
  ];

  let last: any = null;
  for (const fn of attempts) {
    try {
      const { data, base } = await fn();
      const all = extractDownloads(data);
      const real = all.filter(isRealMedia);
      if (real.length) return { data, downloads: real, all, base };
      last = { data, downloads: real, all, base };
    } catch {
      continue;
    }
  }
  return last;
}

export async function resolveAoneroomDirect(
  opts: AoneroomResolveOpts
): Promise<any> {
  const se = Number(opts.season || 0) || 0;
  const ep = Number(opts.episode || 0) || 0;
  const isSeries = se > 0 || ep > 0 || Number(opts.subjectType) === 2;
  try {
    let subjectId = opts.subjectId ? String(opts.subjectId) : "";
    let detailPath = opts.detailPath ? String(opts.detailPath) : "";
    let matchedTitle = opts.title || opts.subjectId || "";

    if (!subjectId) {
      const baseTitle = String(opts.title || "").trim();
      if (!baseTitle) {
        return { ok: false, success: false, error: "missing_title", via: "direct" };
      }
      const keywords = [
        baseTitle,
        baseTitle.replace(/\s*\((19|20)\d{2}\)\s*$/g, "").trim(),
        baseTitle.replace(/:/g, " ").replace(/\s+/g, " ").trim(),
      ].filter((v, i, a) => v && a.indexOf(v) === i);

      let hit: any = null;
      for (const kw of keywords) {
        try {
          const { data } = await apiCallAny("/subject/search", {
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
            pickSubject(list, opts.title || kw, isSeries ? 2 : 1) ||
            pickSubject(list, kw, isSeries ? 2 : 0);
          if (hit) break;
        } catch {
          continue;
        }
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
    }

    if (!subjectId) {
      return {
        ok: false,
        success: false,
        error: "missing_subjectId",
        via: "direct",
      };
    }

    const resolved = await resolveStreams(
      subjectId,
      detailPath,
      se,
      ep,
      isSeries
    );
    if (!resolved?.downloads?.length) {
      return {
        ok: false,
        success: false,
        error:
          resolved?.data?.freeNum === 0
            ? "no_free_quality"
            : "trailer_or_vip_only",
        subjectId,
        detailPath,
        via: "direct",
      };
    }

    const freeRes = resolved.downloads.filter(
      (x: any) => [360, 480].includes(x.resolution) || x.resolution === 0
    );
    const pool = freeRes.length ? freeRes : resolved.downloads;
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
        error: "no_free_quality",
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

    const qualities = resolved.downloads.map((d: any) => ({
      resolution: d.resolution || 480,
      format: d.format || "MP4",
      size: d.size || 0,
      url: d.url,
    }));

    return {
      ok: true,
      success: true,
      preferred,
      qualities,
      captions: Array.isArray(resolved.data?.captions)
        ? resolved.data.captions
        : [],
      subjectId,
      detailPath,
      meta: { matchedTitle, cover: null },
      via: resolved.base || "direct",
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

export async function resolveAoneroomFromVps(
  opts: AoneroomResolveOpts
): Promise<any> {
  return resolveAoneroomDirect(opts);
}

export { makeClientToken, isRealMedia, pickSubject, apiBases };
