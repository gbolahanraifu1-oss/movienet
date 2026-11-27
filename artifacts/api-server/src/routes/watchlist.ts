import { Router, type Request, type Response, type NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "./db";

const router = Router();
let tableReady = false;

function requireAuth(req: any, res: Response, next: NextFunction) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  req.userId = auth.userId;
  next();
}

function normType(t: any) {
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
    CREATE TABLE IF NOT EXISTS watchlist (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      content_id TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'movie',
      content_title TEXT NOT NULL,
      poster_url TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, content_id, content_type)
    );
    CREATE INDEX IF NOT EXISTS watchlist_user_idx ON watchlist (user_id);
  `);
  tableReady = true;
}

router.get("/watchlist", requireAuth, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ items: [], warning: "DATABASE_URL missing" });
    const r = await p.query(
      `SELECT id, content_id, content_type, content_title, poster_url, created_at
       FROM watchlist WHERE user_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [req.userId]
    );
    res.json({
      items: (r.rows || []).map((row: any) => ({
        id: row.id,
        contentId: row.content_id,
        contentType: row.content_type,
        title: row.content_title,
        posterUrl: row.poster_url,
        createdAt: row.created_at,
      })),
    });
  } catch (e: any) {
    console.error("[watchlist]", e?.message);
    res.status(500).json({ error: e.message || "Failed" });
  }
});

router.post("/watchlist", requireAuth, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });
    const contentId = String(req.body?.contentId ?? req.body?.id ?? "").trim();
    const contentType = normType(req.body?.contentType ?? req.body?.type);
    const title = String(req.body?.title ?? req.body?.contentTitle ?? "Untitled").trim();
    const posterUrl = req.body?.posterUrl ?? req.body?.poster_url ?? null;
    if (!contentId) return res.status(400).json({ error: "contentId required" });
    await p.query(
      `INSERT INTO watchlist (user_id, content_id, content_type, content_title, poster_url)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (user_id, content_id, content_type)
       DO UPDATE SET content_title = EXCLUDED.content_title, poster_url = EXCLUDED.poster_url`,
      [req.userId, contentId, contentType, title, posterUrl]
    );
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

router.delete("/watchlist/:contentType/:contentId", requireAuth, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });
    await p.query(
      `DELETE FROM watchlist WHERE user_id = $1 AND content_type = $2 AND content_id = $3`,
      [req.userId, normType(req.params.contentType), String(req.params.contentId)]
    );
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

router.get("/watchlist/check", requireAuth, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ inList: false });
    const r = await p.query(
      `SELECT 1 FROM watchlist WHERE user_id=$1 AND content_id=$2 AND content_type=$3 LIMIT 1`,
      [req.userId, String(req.query.contentId || ""), normType(req.query.contentType)]
    );
    res.json({ inList: (r.rowCount || 0) > 0 });
  } catch {
    res.json({ inList: false });
  }
});

export default router;
