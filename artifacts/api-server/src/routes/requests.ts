import { Router } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "./db.js";

const router = Router();
let tableReady = false;

function requireAuth(req: any, res: any, next: any) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  req.userId = auth.userId;
  next();
}

function isAdmin(userId: string): boolean {
  const raw = process.env.ADMIN_USER_IDS || "";
  const ids = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return ids.includes(userId);
}

function normType(t: any): string {
  const x = String(t || "movie").toLowerCase();
  if (x === "tv" || x === "series") return "series";
  if (x === "anime") return "anime";
  return "movie";
}

async function ensureTable() {
  if (tableReady) return;
  const p = await getPool();
  if (!p) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS content_requests (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      content_id TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'movie',
      content_title TEXT NOT NULL,
      poster_url TEXT,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, content_id, content_type)
    );
    CREATE INDEX IF NOT EXISTS content_requests_content_idx
      ON content_requests (content_type, content_id);
    CREATE INDEX IF NOT EXISTS content_requests_status_idx
      ON content_requests (status, created_at DESC);
  `);
  tableReady = true;
}

/** POST /api/requests — try dedicated VPS scrape first; only queue admin if missing */
router.post("/requests", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const pool = await getPool();

    const contentId = String(req.body?.contentId ?? req.body?.id ?? "").trim();
    const contentType = normType(req.body?.contentType ?? req.body?.type);
    const title = String(req.body?.title ?? req.body?.contentTitle ?? "Untitled").trim();
    const posterUrl = req.body?.posterUrl ?? req.body?.poster_url ?? null;
    const season = String(req.body?.season || "1");
    const episode = String(req.body?.episode || req.body?.ep || "1");

    if (!contentId) return res.status(400).json({ error: "contentId required" });
    if (!title) return res.status(400).json({ error: "title required" });

    // Resolve scraper base for this category (movie / series / anime stay separate)
    const env = (...keys: string[]) => {
      for (const k of keys) {
        const v = process.env[k];
        if (v && String(v).trim()) return String(v).trim().replace(/\/+$/, "");
      }
      return "";
    };
    const base =
      contentType === "series"
        ? env("SERIES_API_BASE", "SERIES_VPS_BASE", "VITE_SERIES_API_BASE") ||
          env("MOVIE_API_BASE", "VPS_BASE")
        : contentType === "anime"
          ? env("ANIME_API_BASE", "ANIME_VPS_BASE", "VITE_ANIME_API_BASE") ||
            env("MOVIE_API_BASE", "VPS_BASE")
          : env("MOVIE_API_BASE", "SCRAPER_API_URL", "VPS_BASE", "VITE_MOVIE_API_BASE");
    const secret =
      process.env.SCRAPER_API_SECRET ||
      process.env.API_SECRET ||
      process.env.VPS_SECRET ||
      "";

    // 1) Live scrape on dedicated crawler — if found, user is done (no admin noise)
    if (base) {
      try {
        const params = new URLSearchParams();
        params.set("q", title);
        params.set("source", contentType === "series" ? "series" : contentType === "anime" ? "anime" : "movie");
        if (contentType === "series" || contentType === "anime") {
          params.set("season", season);
          params.set("episode", episode);
        }
        if (secret) params.set("secret", secret);
        const url = `${base}/api/download?${params.toString()}`;
        const r: any = await fetch(url, { signal: AbortSignal.timeout(55000) });
        const data: any = await r.json().catch(() => ({}));
        const download =
          data?.downloadInfo?.url || data?.download || data?.sources?.[0]?.url || null;
        const streamUrl = data?.stream?.url || null;
        const hasLink = !!(download || streamUrl || data?.downloadwellaUrl || data?.episodeUrl);
        if (r.ok && hasLink) {
          return res.json({
            success: true,
            requested: false,
            found: true,
            available: true,
            contentId,
            contentType,
            message: "Found on scraper — ready to watch/download",
          });
        }
      } catch (e: any) {
        console.warn("[requests] live scrape miss/timeout:", e?.message);
      }
    }

    // 2) Truly missing → queue for admin (demand list)
    if (!pool) {
      return res.status(503).json({
        error: "Not available right now and DATABASE_URL missing for request queue",
        found: false,
      });
    }

    await pool.query(
      `INSERT INTO content_requests (user_id, content_id, content_type, content_title, poster_url, status, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'open', NOW())
       ON CONFLICT (user_id, content_id, content_type)
       DO UPDATE SET
         content_title = EXCLUDED.content_title,
         poster_url = COALESCE(EXCLUDED.poster_url, content_requests.poster_url),
         status = 'open',
         updated_at = NOW()`,
      [req.userId, contentId, contentType, title, posterUrl]
    );

    const countR = await pool.query(
      `SELECT COUNT(*)::int AS c FROM content_requests
       WHERE content_id = $1 AND content_type = $2 AND status = 'open'`,
      [contentId, contentType]
    );
    const requestCount = countR.rows?.[0]?.c ?? 1;

    res.json({
      success: true,
      requested: true,
      found: false,
      available: false,
      contentId,
      contentType,
      requestCount,
      message: "Queued for admin — scraper had no link",
    });
  } catch (e: any) {
    console.error("[requests POST]", e?.message);
    res.status(500).json({ error: e?.message || "Failed" });
  }
});

/** GET /api/requests/me — titles this user requested */
router.get("/requests/me", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ items: [] });

    const r = await p.query(
      `SELECT id, content_id, content_type, content_title, poster_url, status, created_at
       FROM content_requests WHERE user_id = $1
       ORDER BY updated_at DESC LIMIT 100`,
      [req.userId]
    );
    res.json({
      items: (r.rows || []).map((row: any) => ({
        id: row.id,
        contentId: row.content_id,
        contentType: row.content_type,
        title: row.content_title,
        posterUrl: row.poster_url,
        status: row.status,
        createdAt: row.created_at,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Failed" });
  }
});

/** GET /api/requests/count?contentId=&type= — public-ish count for a title */
router.get("/requests/count", async (req: any, res: any) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ count: 0 });

    const contentId = String(req.query?.contentId || req.query?.id || "").trim();
    const contentType = normType(req.query?.contentType || req.query?.type);
    if (!contentId) return res.status(400).json({ error: "contentId required" });

    const r = await p.query(
      `SELECT COUNT(*)::int AS c FROM content_requests
       WHERE content_id = $1 AND content_type = $2 AND status = 'open'`,
      [contentId, contentType]
    );
    res.json({ count: r.rows?.[0]?.c ?? 0 });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Failed" });
  }
});

/** GET /api/admin/requests — aggregated demand list */
router.get("/admin/requests", requireAuth, async (req: any, res: any) => {
  try {
    if (!isAdmin(req.userId)) {
      res.status(403).json({ error: "Admin only" });
      return;
    }
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ items: [], warning: "DATABASE_URL missing" });

    const status = String(req.query?.status || "open").toLowerCase();
    const r = await p.query(
      `SELECT content_id, content_type, content_title, poster_url,
              COUNT(*)::int AS request_count,
              MAX(updated_at) AS last_requested
       FROM content_requests
       WHERE ($1 = 'all' OR status = $1)
       GROUP BY content_id, content_type, content_title, poster_url
       ORDER BY request_count DESC, last_requested DESC
       LIMIT 200`,
      [status]
    );
    res.json({
      items: (r.rows || []).map((row: any) => ({
        contentId: row.content_id,
        contentType: row.content_type,
        title: row.content_title,
        posterUrl: row.poster_url,
        requestCount: row.request_count,
        lastRequested: row.last_requested,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Failed" });
  }
});

/** PATCH /api/admin/requests — mark fulfilled / closed */
router.patch("/admin/requests", requireAuth, async (req: any, res: any) => {
  try {
    if (!isAdmin(req.userId)) {
      res.status(403).json({ error: "Admin only" });
      return;
    }
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });

    const contentId = String(req.body?.contentId || "").trim();
    const contentType = normType(req.body?.contentType || req.body?.type);
    const status = String(req.body?.status || "fulfilled").toLowerCase();
    if (!contentId) return res.status(400).json({ error: "contentId required" });
    if (!["open", "fulfilled", "closed"].includes(status)) {
      return res.status(400).json({ error: "status must be open|fulfilled|closed" });
    }

    await p.query(
      `UPDATE content_requests
       SET status = $1, updated_at = NOW()
       WHERE content_id = $2 AND content_type = $3`,
      [status, contentId, contentType]
    );
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "Failed" });
  }
});

export default router;
