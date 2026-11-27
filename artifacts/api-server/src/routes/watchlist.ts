import { Router, type Response, type Request, type NextFunction } from "express";
import { getAuth } from "@clerk/express";

// Extend Express's Request so req.userId is typed everywhere
declare global {
  namespace Express {
    interface Request {
      userId?: string;
    }
  }
}

const router = Router();

let dbModulePromise: Promise<typeof import("@workspace/db")> | undefined;
let tableReady = false;

function getDb() {
  return (dbModulePromise ??= import("@workspace/db"));
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  req.userId = auth.userId;
  next();
}

async function ensureTable() {
  if (tableReady) return;
  try {
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (pool?.query) {
      await pool.query(`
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
    }
    tableReady = true;
  } catch (e) {
    console.warn("[watchlist] ensure:", (e as Error)?.message);
  }
}

function normType(t: any) {
  const x = String(t || "movie").toLowerCase();
  if (x === "tv" || x === "series") return "series";
  if (x === "anime") return "anime";
  return "movie";
}

/** GET /api/watchlist */
router.get("/api/watchlist", requireAuth, async (req: Request, res: Response) => {
  try {
    await ensureTable();
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.json({ items: [] });
    const r = await pool.query(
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
    res.status(500).json({ error: e.message || "Failed" });
  }
});

/** POST /api/watchlist  { contentId, contentType, title, posterUrl } */
router.post("/api/watchlist", requireAuth, async (req: Request, res: Response) => {
  try {
    await ensureTable();
    const contentId = String(req.body?.contentId ?? req.body?.id ?? "").trim();
    const contentType = normType(req.body?.contentType ?? req.body?.type);
    const title = String(req.body?.title ?? req.body?.contentTitle ?? "Untitled").trim();
    const posterUrl = req.body?.posterUrl ?? req.body?.poster_url ?? null;
    if (!contentId) return res.status(400).json({ error: "contentId required" });

    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.status(500).json({ error: "DB unavailable" });

    await pool.query(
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

/** DELETE /api/watchlist/:contentType/:contentId */
router.delete("/api/watchlist/:contentType/:contentId", requireAuth, async (req: Request, res: Response) => {
  try {
    await ensureTable();
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.status(500).json({ error: "DB unavailable" });
    await pool.query(
      `DELETE FROM watchlist WHERE user_id = $1 AND content_type = $2 AND content_id = $3`,
      [req.userId, normType(req.params.contentType), String(req.params.contentId)]
    );
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

/** GET /api/watchlist/check?contentId=&contentType= */
router.get("/api/watchlist/check", requireAuth, async (req: Request, res: Response) => {
  try {
    await ensureTable();
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.json({ inList: false });
    const r = await pool.query(
      `SELECT 1 FROM watchlist WHERE user_id=$1 AND content_id=$2 AND content_type=$3 LIMIT 1`,
      [req.userId, String(req.query.contentId || ""), normType(req.query.contentType)]
    );
    res.json({ inList: (r.rowCount || 0) > 0 });
  } catch {
    res.json({ inList: false });
  }
});

export default router;