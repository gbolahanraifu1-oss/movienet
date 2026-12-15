/**
 * API-server Mongo cache (movies / series / anime — not sports)
 * Env: MONGODB_URI | MONGODB_URL | MONGO_URL, MONGODB_DB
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

function normTitle(t: string) {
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
    if (isHls) stream.mode = "hls";
    else if (isFile) stream.mode = "direct";
    else stream.mode = "normal";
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
  for (const v of [doc?.linkExpires, doc?.data?.linkExpires]) {
    const ms = asMs(v);
    // Only treat as expired if we had a real expiry in the past (not 0/null)
    if (ms != null && ms > 0 && ms < now) return true;
  }
  for (const v of [doc?.expires]) {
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
    data,
    download,
    stream,
    mode: stream?.mode || data.mode || null,
  };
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

  const titleNorm = normTitle(opts.title);
  if (!titleNorm) return null;

  const col = database.collection(COLS[type] || "other");
  const season = opts.season != null && opts.season !== "" ? opts.season : "1";
  const episode = opts.episode != null && opts.episode !== "" ? opts.episode : "1";

  // 1) Exact titleNorm
  const exact: Record<string, any> = { titleNorm };
  if (type === "series" || type === "anime") {
    const s = Number(season);
    const e = Number(episode);
    exact.season = Number.isFinite(s) ? s : season;
    exact.episode = Number.isFinite(e) ? e : episode;
  }
  let doc = await col.findOne(exact, { sort: { updatedAt: -1 } });
  let hit = toHit(doc, type);
  if (hit) return hit;

  // 2) Regex titleNorm (punctuation / extra spaces)
  try {
    const rx = new RegExp("^" + escapeRegex(titleNorm).replace(/\s+/g, "\\s+") + "$", "i");
    const soft: Record<string, any> = { titleNorm: rx };
    if (type === "series" || type === "anime") {
      soft.season = Number(season) || season;
      soft.episode = Number(episode) || episode;
    }
    doc = await col.findOne(soft, { sort: { updatedAt: -1 } });
    hit = toHit(doc, type);
    if (hit) return hit;
  } catch {
    /* ignore bad regex */
  }

  // 3) Key prefix: movie:title... or series:title:epN:sN
  try {
    const keyPrefix =
      type === "movie"
        ? `movie:${titleNorm}`
        : `${type}:${titleNorm}:ep${episode}:s${season}`;
    doc = await col.findOne(
      { key: new RegExp("^" + escapeRegex(keyPrefix), "i") },
      { sort: { updatedAt: -1 } }
    );
    hit = toHit(doc, type);
    if (hit) return hit;
  } catch {
    /* ignore */
  }

  // 4) Partial title contains (last resort for movies)
  if (type === "movie" && titleNorm.length >= 4) {
    try {
      doc = await col.findOne(
        { titleNorm: new RegExp(escapeRegex(titleNorm), "i") },
        { sort: { updatedAt: -1 } }
      );
      hit = toHit(doc, type);
      if (hit) return hit;
    } catch {
      /* ignore */
    }
  }

  return null;
}

/** Admin / health */
export async function pingMongo(): Promise<{
  ok: boolean;
  configured: boolean;
  db?: string;
  error?: string | null;
  counts?: Record<string, number>;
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
    return {
      ok: true,
      configured: true,
      db: process.env.MONGODB_DB || "movienet_cache",
      counts,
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
