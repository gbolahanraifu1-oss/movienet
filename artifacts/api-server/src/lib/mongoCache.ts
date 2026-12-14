/**
 * API-server Mongo cache (movies / series / anime — not sports)
 * Env: MONGODB_URI | MONGODB_URL | MONGO_URL, MONGODB_DB
 *
 * Uses createRequire so TypeScript does not need @types at compile time;
 * still requires the `mongodb` package installed at runtime
 * (add to artifacts/api-server/package.json dependencies).
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let client: any = null;
let db: any = null;
let connecting: Promise<any> | null = null;
let lastFailAt = 0;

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
  if (!uri) return null;
  if (!db && Date.now() - lastFailAt < 5000) return null;
  if (db) return db;
  if (connecting) return connecting;

  connecting = (async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mongodb = require("mongodb") as { MongoClient: any };
      const MongoClient = mongodb.MongoClient;
      client = new MongoClient(uri, {
        maxPoolSize: 5,
        serverSelectionTimeoutMS: 6000,
        connectTimeoutMS: 6000,
      });
      await client.connect();
      db = client.db(process.env.MONGODB_DB || "movienet_cache");
      lastFailAt = 0;
      return db;
    } catch (e: any) {
      console.error("[mongoCache] API connect fail", e?.message);
      lastFailAt = Date.now();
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
    .trim();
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

  // silence unused when sourceType only needed for future tuning
  void sourceType;
  return stream;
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
  const q: Record<string, any> = { titleNorm };
  if (type === "series" || type === "anime") {
    if (opts.season != null && opts.season !== "") {
      const s = Number(opts.season);
      q.season = Number.isFinite(s) ? s : opts.season;
    }
    if (opts.episode != null && opts.episode !== "") {
      const e = Number(opts.episode);
      q.episode = Number.isFinite(e) ? e : opts.episode;
    }
  }

  const doc = await col.findOne(q, { sort: { updatedAt: -1 } });
  if (!doc) return null;

  const now = Date.now();
  // Soft cache expiry (whole entry)
  if (doc.expires && new Date(doc.expires).getTime() < now) return null;
  // Direct CDN links expire ~12h — treat as miss so /api/media falls through to VPS re-scrape
  if (doc.linkExpires && new Date(doc.linkExpires).getTime() < now) return null;
  // Also respect linkExpires nested in data if present
  const nestedExp = doc.data?.linkExpires ?? doc.data?.expires;
  if (nestedExp && new Date(nestedExp).getTime() < now) return null;

  const data = doc.data || {};
  const download =
    data.downloadInfo?.url ||
    data.download ||
    data.sources?.[0]?.url ||
    data.downloadwellaUrl ||
    null;
  const stream = buildStream(data, download, type);
  const has = !!(download || stream?.url || data.episodeUrl);
  if (!has) return null;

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
