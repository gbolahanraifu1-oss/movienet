import { Router, type Request, type Response, type NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { getPool, adminIds } from "./db";

const router = Router();
let tableReady = false;

function requireAuth(req: any, res: Response, next: NextFunction) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  req.userId = auth.userId;
  next();
}

function requireAdmin(req: any, res: Response, next: NextFunction) {
  const auth = getAuth(req);
  if (!auth?.userId || !adminIds().has(auth.userId)) {
    res.status(403).json({ error: "Admin only" });
    return;
  }
  req.userId = auth.userId;
  next();
}

async function ensureTable() {
  if (tableReady) return;
  const p = await getPool();
  if (!p) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS user_badges (
      user_id TEXT PRIMARY KEY,
      badge TEXT NOT NULL DEFAULT '',
      label TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  tableReady = true;
}

router.get("/users/:userId/badge", async (req: Request, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ badge: null, label: null });
    const r = await p.query(`SELECT badge, label FROM user_badges WHERE user_id=$1`, [
      req.params.userId,
    ]);
    const row = r.rows?.[0];
    res.json({ badge: row?.badge || null, label: row?.label || null });
  } catch {
    res.json({ badge: null, label: null });
  }
});

router.get("/me/badge", requireAuth, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ badge: null, label: null });
    const r = await p.query(`SELECT badge, label FROM user_badges WHERE user_id=$1`, [
      req.userId,
    ]);
    const row = r.rows?.[0];
    res.json({ badge: row?.badge || null, label: row?.label || null });
  } catch {
    res.json({ badge: null, label: null });
  }
});

router.post("/admin/users/:userId/badge", requireAdmin, async (req: any, res: Response) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });
    const badge = String(req.body?.badge || "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 24);
    const label = String(req.body?.label || badge.toUpperCase()).slice(0, 32);
    if (!badge) {
      await p.query(`DELETE FROM user_badges WHERE user_id=$1`, [req.params.userId]);
      return res.json({ success: true, badge: null });
    }
    await p.query(
      `INSERT INTO user_badges (user_id, badge, label, updated_at)
       VALUES ($1,$2,$3,NOW())
       ON CONFLICT (user_id) DO UPDATE SET badge=$2, label=$3, updated_at=NOW()`,
      [req.params.userId, badge, label || badge.toUpperCase()]
    );
    res.json({ success: true, badge, label: label || badge.toUpperCase() });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

export default router;
