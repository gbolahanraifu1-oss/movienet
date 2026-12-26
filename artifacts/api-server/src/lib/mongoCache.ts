/**
 * API-server Mongo cache (movies / series / anime — not sports)
 * Keys on VPS: movie:${title.toLowerCase().trim()}:ep:s
 * titleNorm in Mongo = title segment from key (keeps hyphens/colons)
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let client: any = null;
let db: any = null;
let connecting: Promise<any> | null = null;
let lastFailAt = 0;
let lastError: string | null = null;

const COLS: Record<string, string> = {
  movie: "movies",
  series: "series",
  anime: "anime",
  other: "other",
};

function getUri(): string {
  return (
    process.env.MONGODB_URI ||
    process.env.MONGODB_URL ||
    process.env.MONGO_URL ||
    ""
  );
}

export async function getMongoDb(): Promise<any | null> {
  const uri = getUri();
  if (!uri) {
    lastError = "MONGODB_URI not set";
    return null;
  }
  if (!db && Date.now() - lastFailAt < 3000) return null;
  if (db) return db;
  if (connecting) return connecting;

  connecting = (async () => {
    try {
      const mongodb = require("mongodb") as { MongoClient: any };
      const MongoClient = mongodb.MongoClient;
      client = new MongoClient(uri, {
        maxPoolSize: 8,
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 8000,
      });
      await client.connect();
      db = client.db(process.env.MONGODB_DB || "movienet_cache");
      lastFailAt = 0;
      lastError = null;
      return db;
    } catch (e: any) {
      console.error("[mongoCache] API connect fail", e?.message);
      lastFailAt = Date.now();
      lastError = e?.message || "connect failed";
      client = null;
      db = null;
      connecting = null;
      return null;
    }
  })();

  return connecting;
}

/** Same as crawler getCacheKey title part */
function titleKey(t: string) {
  return String(t || "")
    .toLowerCase()
    .trim();
}

/** Aggressive fold for fuzzy match */
function titleFold(t: string) {
  return String(t || "")
    .toLowerCase()
    .replace(/['']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normType(t: string) {
  const x = String(t || "movie").toLowerCase();
  if (x === "tv" || x === "series") return "series";
  if (x === "anime") return "anime";
  if (x === "sports" || x === "sport") return "sports";
  return "movie";
}

function buildStream(data: any, download: string | null, sourceType: string) {
  let stream =
    data?.stream && typeof data.stream === "object" ? { ...data.stream } : null;
  if (stream && !stream.url && download) stream.url = download;

  const url = String(stream?.url || download || "");
  const isHls =
    data?.mode === "hls" ||
    data?.type === "hls" ||
    stream?.mode === "hls" ||
    /\.m3u8(\?|$)/i.test(url);
  const isFile = /\.(mp4|mkv|webm)(\?|$)/i.test(url);

  if (!stream && download) {
    if (isHls) {
      stream = {
        mode: "hls",
        url: download,
        referer: data?.referer || null,
        source: data?.source,
      };
    } else if (isFile) {
      stream = {
        mode: "direct",
        url: download,
        referer: data?.referer || data?.stream?.referer || null,
        source: data?.source,
      };
    } else {
      stream = {
        mode: "normal",
        url: download,
        referer: data?.referer || null,
        source: data?.source,
      };
    }
  }
  if (stream && !stream.mode) {
    stream.mode = isHls ? "hls" : isFile ? "direct" : "normal";
  }
  void sourceType;
  return stream;
}

function isExpired(doc: any): boolean {
  const now = Date.now();
  const asMs = (v: any) => {
    if (v == null) return null;
    if (typeof v === "number") return v;
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
  };
  // ONLY direct-link expiry kills the hit (CDN ~12h).
  // Soft entry `expires` must NOT hide a still-present download — that caused
  // Spider-Man etc. to miss Mongo while VPS was down (expires Dec 13, still has URL).
  for (const v of [doc?.linkExpires, doc?.data?.linkExpires]) {
    const ms = asMs(v);
    if (ms != null && ms > 0 && ms < now) return true;
  }
  return false;
}

function extractDownload(data: any, doc?: any): string | null {
  return (
    data?.downloadInfo?.url ||
    data?.download ||
    data?.sources?.[0]?.url ||
    data?.downloadwellaUrl ||
    doc?.download ||
    null
  );
}

export type CacheHit = {
  available: true;
  cached: true;
  mongo: true;
  source?: string | null;
  data: any;
  download?: string | null;
  stream?: any;
  mode?: string | null;
};

function toHit(doc: any, type: string): CacheHit | null {
  if (!doc) return null;
  if (isExpired(doc)) return null;
  const data = doc.data || {};
  const download = extractDownload(data, doc);
  const stream = buildStream(data, download, type);
  if (!download && !stream?.url && !data.episodeUrl) return null;
  return {
    available: true,
    cached: true,
    mongo: true,
    source: doc.source || data.source || null,
    data: {
      ...data,
      season: data.season ?? doc.season,
      episode: data.episode ?? doc.episode,
      title: data.title || doc.titleNorm,
    },
    download,
    stream,
    mode: stream?.mode || data.mode || null,
    key: doc.key || null,
  } as CacheHit;
}

/** Sports never use Mongo */
export async function findCachedMedia(opts: {
  title: string;
  source: string;
  season?: string;
  episode?: string;
}): Promise<CacheHit | null> {
  const type = normType(opts.source);
  if (type === "sports") return null;

  const database = await getMongoDb();
  if (!database) return null;

  const rawTitle = String(opts.title || "").trim();
  if (!rawTitle) return null;

  const tk = titleKey(rawTitle); // spider-man: brand new day
  const fold = titleFold(rawTitle); // spider man brand new day
  const col = database.collection(COLS[type] || "other");
  const season = opts.season != null && opts.season !== "" ? String(opts.season) : "1";
  const episode = opts.episode != null && opts.episode !== "" ? String(opts.episode) : "1";

  const tryDoc = async (q: Record<string, any>) => {
    const doc = await col.findOne(q, { sort: { updatedAt: -1 } });
    return toHit(doc, type);
  };

  const episodeMatches = (
    hit: CacheHit | null,
    ty: string,
    se: string,
    ep: string
  ): boolean => {
    if (!hit) return false;
    if (ty !== "series" && ty !== "anime") return true;
    const d: any = hit.data || {};
    const hs = String(d.season ?? "");
    const he = String(d.episode ?? "");
    const key = String((hit as any).key || "");
    const keyOk =
      key.includes(`:ep${ep}:s${se}`) ||
      key.includes(`:s${se}:e${ep}`) ||
      key.includes(`s${se}e${ep}`);
    if (hs && he) return hs === String(se) && he === String(ep);
    if (keyOk) return true;
    // Refuse ambiguous hits — prevents SVU S2E1 → S1E28
    return false;
  };

  // 1) Exact titleNorm as stored from key (crawler-style lowercase)
  {
    const q: Record<string, any> = { titleNorm: tk };
    if (type === "series" || type === "anime") {
      q.season = Number(season) || season;
      q.episode = Number(episode) || episode;
    }
    const hit = await tryDoc(q);
    if (hit && episodeMatches(hit, type, season, episode)) return hit;
  }

  // 2) Exact cache key (same as VPS getCacheKey)
  {
    const key =
      type === "movie"
        ? `movie:${tk}:ep:s`
        : `${type}:${tk}:ep${episode}:s${season}`;
    const hit = await tryDoc({ key });
    if (hit && episodeMatches(hit, type, season, episode)) return hit;
  }

  // 3) Key prefix regex — titles with special chars
  try {
    const prefix =
      type === "movie"
        ? `^movie:${escapeRegex(tk)}:ep`
        : `^${type}:${escapeRegex(tk)}:ep${escapeRegex(episode)}:s${escapeRegex(season)}`;
    const hit = await tryDoc({ key: new RegExp(prefix, "i") });
    if (hit && episodeMatches(hit, type, season, episode)) return hit;
  } catch {
    /* ignore */
  }

  // 4) Folded titleNorm equality via regex on punctuation
  try {
    const rx = new RegExp(
      "^" +
        escapeRegex(fold)
          .split(/\s+/)
          .join("[^a-z0-9]*") +
        "$",
      "i"
    );
    const q: Record<string, any> = { titleNorm: rx };
    if (type === "series" || type === "anime") {
      q.season = Number(season) || season;
      q.episode = Number(episode) || episode;
    }
    const hit = await tryDoc(q);
    if (hit && episodeMatches(hit, type, season, episode)) return hit;
  } catch {
    /* ignore */
  }

  // 5) Key contains folded tokens (last resort) — ALWAYS pin season/episode for series
  if (fold.length >= 4) {
    try {
      const parts = fold.split(/\s+/).filter((p) => p.length > 1);
      if (parts.length) {
        const rx = new RegExp(parts.map(escapeRegex).join(".*"), "i");
        const q: Record<string, any> = {
          $or: [{ key: rx }, { titleNorm: rx }],
        };
        if (type === "series" || type === "anime") {
          q.season = Number(season) || season;
          q.episode = Number(episode) || episode;
        }
        const hit = await tryDoc(q);
        if (hit && episodeMatches(hit, type, season, episode)) return hit;
      }
    } catch {
      /* ignore */
    }
  }

  return null;
}

export async function pingMongo(): Promise<{
  ok: boolean;
  configured: boolean;
  db?: string;
  error?: string | null;
  counts?: Record<string, number>;
  expired?: Record<string, number>;
}> {
  const configured = !!getUri();
  if (!configured) {
    return { ok: false, configured: false, error: "MONGODB_URI not set" };
  }
  const database = await getMongoDb();
  if (!database) {
    return { ok: false, configured: true, error: lastError || "connect failed" };
  }
  try {
    await database.command({ ping: 1 });
    const counts: Record<string, number> = {};
    for (const [k, name] of Object.entries(COLS)) {
      try {
        counts[k] = await database.collection(name).estimatedDocumentCount();
      } catch {
        counts[k] = -1;
      }
    }
    let expired: Record<string, number> | undefined;
    try {
      expired = await expiredDirectCounts();
    } catch {
      expired = undefined;
    }
    return {
      ok: true,
      configured: true,
      db: process.env.MONGODB_DB || "movienet_cache",
      counts,
      expired,
      error: null,
    };
  } catch (e: any) {
    return {
      ok: false,
      configured: true,
      error: e?.message || "ping failed",
    };
  }
}


/** Append download/stream request to media_logs (capped collection preferred) */
export async function logMediaRequest(entry: Record<string, any>): Promise<void> {
  try {
    const database = await getMongoDb();
    if (!database) return;
    const col = database.collection("media_logs");
    await col.insertOne({
      ...entry,
      at: new Date(),
    });
    // best-effort trim
    const n = await col.estimatedDocumentCount();
    if (n > 2000) {
      const old = await col.find({}).sort({ at: 1 }).limit(n - 1500).project({ _id: 1 }).toArray();
      if (old.length) {
        await col.deleteMany({ _id: { $in: old.map((d: any) => d._id) } });
      }
    }
  } catch {
    /* ignore */
  }
}

export async function listMediaLogs(limit = 80): Promise<any[]> {
  const database = await getMongoDb();
  if (!database) return [];
  return database
    .collection("media_logs")
    .find({})
    .sort({ at: -1 })
    .limit(Math.min(200, Math.max(1, limit)))
    .toArray();
}

/** Count docs with expired linkExpires per collection */
export async function expiredDirectCounts(): Promise<Record<string, number>> {
  const database = await getMongoDb();
  const out: Record<string, number> = { movie: 0, series: 0, anime: 0, other: 0 };
  if (!database) return out;
  const now = new Date();
  const nowMs = Date.now();
  for (const [k, name] of Object.entries(COLS)) {
    try {
      const c = await database.collection(name).countDocuments({
        $or: [
          { linkExpires: { $lte: now } },
          { linkExpires: { $lte: nowMs } },
          { "data.linkExpires": { $lte: nowMs } },
        ],
        $and: [
          {
            $or: [
              { "data.download": { $exists: true, $nin: [null, ""] } },
              { "data.stream.url": { $exists: true } },
            ],
          },
        ],
      });
      out[k] = c;
    } catch {
      out[k] = 0;
    }
  }
  return out;
}

/** Clear expired directs only (keep pageUrl / titleNorm / key) */
export async function clearExpiredDirects(): Promise<{ ok: boolean; modified: number; byType: Record<string, number> }> {
  const database = await getMongoDb();
  const byType: Record<string, number> = { movie: 0, series: 0, anime: 0, other: 0 };
  if (!database) return { ok: false, modified: 0, byType };
  const now = new Date();
  const nowMs = Date.now();
  let modified = 0;
  for (const [k, name] of Object.entries(COLS)) {
    try {
      const col = database.collection(name);
      const filter = {
        $or: [
          { linkExpires: { $lte: now } },
          { linkExpires: { $lte: nowMs } },
          { "data.linkExpires": { $lte: nowMs } },
        ],
      };
      const r = await col.updateMany(filter, {
        $unset: {
          "data.download": "",
          "data.downloadInfo": "",
          "data.stream": "",
          "data.sources": "",
        },
        $set: { linkExpires: null, expiredClearedAt: now },
      });
      byType[k] = r.modifiedCount || 0;
      modified += byType[k];
    } catch {
      /* ignore */
    }
  }
  try {
    await logMediaRequest({
      path: "admin",
      action: "clear_expired_directs",
      success: true,
      modified,
      byType,
    });
  } catch {
    /* ignore */
  }
  return { ok: true, modified, byType };
}


/**
 * Store aoneroom subjectId + detailPath only (not expiring CDN mp4).
 * Used so next resolve can skip search.
 */
export async function rememberAoneroomMeta(opts: {
  title: string;
  source?: string;
  subjectId?: string;
  detailPath?: string;
  season?: string | number;
  episode?: string | number;
  matchedTitle?: string;
  cover?: string;
}): Promise<void> {
  const database = await getMongoDb();
  if (!database || !opts?.title || !opts?.subjectId) return;
  const source = String(opts.source || "movie").toLowerCase();
  const colName = COLS[source] || COLS.movie;
  const titleNorm = String(opts.title)
    .toLowerCase()
    .replace(/['']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const key = `movie:${titleNorm}:ep:s`;
  try {
    const col = database.collection(colName);
    await col.updateOne(
      { key },
      {
        $set: {
          key,
          titleNorm,
          source: "movie",
          subjectId: opts.subjectId,
          detailPath: opts.detailPath || null,
          updatedAt: new Date(),
          "data.subjectId": opts.subjectId,
          "data.detailPath": opts.detailPath || null,
          "data.title": opts.matchedTitle || opts.title,
          "data.aoneroom": true,
          ...(opts.cover ? { "data.poster": opts.cover } : {}),
        },
        $setOnInsert: { createdAt: new Date() },
      },
      { upsert: true }
    );
  } catch (e) {
    console.warn("[mongo] rememberAoneroomMeta", (e as any)?.message || e);
  }
}


const FAIL_COL = "fail_jobs";

export type FailJob = {
  _id?: any;
  title: string;
  kind: "movie" | "series" | "anime";
  provider: string;
  targetProvider?: string;
  status: "open" | "queued" | "working" | "done" | "failed";
  error?: string;
  season?: string;
  episode?: string;
  createdAt: Date;
  updatedAt: Date;
  claimedBy?: string;
};

/** Admin / web: record a resolve/crawl failure */
export async function createFailJob(input: {
  title: string;
  kind?: string;
  provider?: string;
  error?: string;
  season?: string | number;
  episode?: string | number;
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const database = await getMongoDb();
  if (!database) return { ok: false, error: "mongo not configured" };
  const title = String(input.title || "").trim();
  if (!title) return { ok: false, error: "title required" };
  let kind = String(input.kind || "movie").toLowerCase();
  if (kind === "tv") kind = "series";
  if (!["movie", "series", "anime"].includes(kind)) kind = "movie";
  const now = new Date();
  try {
    const col = database.collection(FAIL_COL);
    const r = await col.insertOne({
      title,
      kind,
      provider: String(input.provider || "unknown"),
      status: "open",
      error: String(input.error || "").slice(0, 500),
      season: input.season != null ? String(input.season) : null,
      episode: input.episode != null ? String(input.episode) : null,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, id: String(r.insertedId) };
  } catch (e: any) {
    return { ok: false, error: e?.message || "insert failed" };
  }
}

export async function listFailJobs(opts?: {
  status?: string;
  kind?: string;
  limit?: number;
}): Promise<any[]> {
  const database = await getMongoDb();
  if (!database) return [];
  const filter: any = {};
  if (opts?.status) filter.status = opts.status;
  if (opts?.kind) {
    let k = String(opts.kind).toLowerCase();
    if (k === "tv") k = "series";
    filter.kind = k;
  }
  try {
    return await database
      .collection(FAIL_COL)
      .find(filter)
      .sort({ updatedAt: -1 })
      .limit(Math.min(Number(opts?.limit) || 80, 200))
      .toArray();
  } catch {
    return [];
  }
}

/** Admin: reassign job to another provider → status queued for that kind's VPS */
export async function requeueFailJob(
  id: string,
  targetProvider: string
): Promise<{ ok: boolean; error?: string }> {
  const database = await getMongoDb();
  if (!database) return { ok: false, error: "mongo not configured" };
  try {
    const { ObjectId } = await import("mongodb");
    const _id = new ObjectId(id);
    const r = await database.collection(FAIL_COL).updateOne(
      { _id },
      {
        $set: {
          targetProvider: String(targetProvider || "").toLowerCase(),
          provider: String(targetProvider || "").toLowerCase(),
          status: "queued",
          updatedAt: new Date(),
          error: null,
        },
      }
    );
    if (!r.matchedCount) return { ok: false, error: "not found" };
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: e?.message || "requeue failed" };
  }
}

/**
 * VPS pull: claim next queued jobs for this kind (movie|series|anime).
 * Auth via VPS secret on the route — not here.
 */
export async function claimFailJobs(opts: {
  kind: string;
  worker?: string;
  limit?: number;
  provider?: string;
}): Promise<any[]> {
  const database = await getMongoDb();
  if (!database) return [];
  let kind = String(opts.kind || "movie").toLowerCase();
  if (kind === "tv") kind = "series";
  const limit = Math.min(Number(opts.limit) || 5, 20);
  const worker = String(opts.worker || "vps");
  const col = database.collection(FAIL_COL);
  const out: any[] = [];
  try {
    for (let i = 0; i < limit; i++) {
      const filter: any = {
        kind,
        status: { $in: ["queued", "open"] },
      };
      if (opts.provider) {
        filter.$or = [
          { targetProvider: opts.provider },
          { provider: opts.provider, targetProvider: { $in: [null, ""] } },
        ];
      }
      const doc = await col.findOneAndUpdate(
        filter,
        {
          $set: {
            status: "working",
            claimedBy: worker,
            updatedAt: new Date(),
          },
        },
        { sort: { updatedAt: 1 }, returnDocument: "after" }
      );
      const job = doc?.value ?? doc; // driver version differences
      if (!job || !job._id) break;
      out.push(job);
    }
  } catch (e) {
    console.warn("[mongo] claimFailJobs", (e as any)?.message || e);
  }
  return out;
}

export async function completeFailJob(
  id: string,
  ok: boolean,
  error?: string
): Promise<void> {
  const database = await getMongoDb();
  if (!database) return;
  try {
    const { ObjectId } = await import("mongodb");
    await database.collection(FAIL_COL).updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: ok ? "done" : "failed",
          error: ok ? null : String(error || "failed").slice(0, 500),
          updatedAt: new Date(),
        },
      }
    );
  } catch {
    /* ignore */
  }
}

export async function deleteFailJob(id: string): Promise<boolean> {
  const database = await getMongoDb();
  if (!database) return false;
  try {
    const { ObjectId } = await import("mongodb");
    const r = await database.collection(FAIL_COL).deleteOne({ _id: new ObjectId(id) });
    return r.deletedCount > 0;
  } catch {
    return false;
  }
}



/** Delete FZ false landings — thefzmovies.com/search/... pages with no real host link */
export async function purgeFzSearchLandings(): Promise<{
  ok: boolean;
  movies: number;
  series: number;
  error?: string;
}> {
  const database = await getMongoDb();
  if (!database) return { ok: false, movies: 0, series: 0, error: "no mongo" };
  try {
    const filter = {
      $or: [
        { "data.pageUrl": { $regex: "thefzmovies\\.com/search/", $options: "i" } },
        { "data.download": { $regex: "thefzmovies\\.com/search/", $options: "i" } },
        { "data.downloadwellaUrl": { $regex: "thefzmovies\\.com/search/", $options: "i" } },
        { pageUrl: { $regex: "thefzmovies\\.com/search/", $options: "i" } },
        { download: { $regex: "thefzmovies\\.com/search/", $options: "i" } },
        // search query shells
        { "data.pageUrl": { $regex: "thefzmovies\\.com/\\?s=", $options: "i" } },
        { "data.download": { $regex: "thefzmovies\\.com/\\?s=", $options: "i" } },
        // marked errors that were still stored as success historically
        { "data.error": { $regex: "false_landing_search", $options: "i" } },
        {
          $and: [
            { $or: [{ source: { $regex: "FZ", $options: "i" } }, { "data.source": { $regex: "FZ", $options: "i" } }] },
            {
              $or: [
                { "data.pageUrl": { $regex: "/search/", $options: "i" } },
                { "data.download": { $regex: "/search/", $options: "i" } },
              ],
            },
          ],
        },
      ],
    };
    const m = await database.collection("movies").deleteMany(filter);
    const s = await database.collection("series").deleteMany(filter);
    return {
      ok: true,
      movies: m.deletedCount || 0,
      series: s.deletedCount || 0,
    };
  } catch (e: any) {
    return { ok: false, movies: 0, series: 0, error: e?.message || "purge failed" };
  }
}

/** Delete only old fzmovies.host / FzMovies.host docs (movies + series). */
export async function purgeOldFzFromMongo(): Promise<{
  ok: boolean;
  error?: string;
  movies: number;
  series: number;
}> {
  const database = await getMongoDb();
  if (!database) return { ok: false, error: "mongo not configured", movies: 0, series: 0 };
  const filter = {
    $or: [
      { source: { $regex: "fzmovies\\.host", $options: "i" } },
      { "data.source": { $regex: "fzmovies\\.host", $options: "i" } },
      { "data.referer": { $regex: "fzmovies\\.host", $options: "i" } },
      { source: { $regex: "FzMovies\\.host", $options: "i" } },
      { "data.source": { $regex: "FzMovies\\.host", $options: "i" } },
    ],
  };
  try {
    const m = await database.collection(COLS.movie || "movies").deleteMany(filter);
    const s = await database.collection(COLS.series || "series").deleteMany(filter);
    return {
      ok: true,
      movies: m.deletedCount || 0,
      series: s.deletedCount || 0,
    };
  } catch (e: any) {
    return { ok: false, error: e?.message || "purge failed", movies: 0, series: 0 };
  }
}
