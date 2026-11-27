import { Router } from "express";
import { getAuth } from "@clerk/express";

const router = Router();
let dbModulePromise: Promise<typeof import("@workspace/db")> | undefined;
let tableReady = false;

function getDb() {
  return (dbModulePromise ??= import("@workspace/db"));
}

async function ensureTable() {
  if (tableReady) return;
  try {
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (pool?.query) {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS user_badges (
          user_id TEXT PRIMARY KEY,
          badge TEXT NOT NULL DEFAULT '',
          label TEXT NOT NULL DEFAULT '',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);
    }
    tableReady = true;
  } catch (e) {
    console.warn("[badges] ensure:", (e as Error)?.message);
  }
}

function requireAuth(req: any, res: any, next: any) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  req.userId = auth.userId;
  next();
}

/** Public-ish: badge for a user (or self) */
router.get("/api/users/:userId/badge", async (req: any, res: any) => {
  try {
    await ensureTable();
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.json({ badge: null, label: null });
    const r = await pool.query(`SELECT badge, label FROM user_badges WHERE user_id=$1`, [
      req.params.userId,
    ]);
    const row = r.rows?.[0];
    res.json({ badge: row?.badge || null, label: row?.label || null });
  } catch {
    res.json({ badge: null, label: null });
  }
});

router.get("/api/me/badge", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.json({ badge: null, label: null });
    const r = await pool.query(`SELECT badge, label FROM user_badges WHERE user_id=$1`, [
      req.userId,
    ]);
    const row = r.rows?.[0];
    res.json({ badge: row?.badge || null, label: row?.label || null });
  } catch {
    res.json({ badge: null, label: null });
  }
});

/** Admin: set badge  POST { badge, label }  badge: ceo|admin|mod|vip|"" */
router.post("/api/admin/users/:userId/badge", requireAuth, async (req: any, res: any) => {
  try {
    // Trust requireAdmin middleware if mounted behind it; else check env ADMIN_IDS
    const admins = String(process.env.ADMIN_USER_IDS || process.env.ADMIN_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (admins.length && !admins.includes(req.userId)) {
      return res.status(403).json({ error: "Admin only" });
    }
    await ensureTable();
    const badge = String(req.body?.badge || "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 24);
    const label = String(req.body?.label || badge.toUpperCase()).slice(0, 32);
    const mod = await getDb();
    const pool = (mod as any).pool || (mod as any).db?.$client;
    if (!pool?.query) return res.status(500).json({ error: "DB unavailable" });

    if (!badge) {
      await pool.query(`DELETE FROM user_badges WHERE user_id=$1`, [req.params.userId]);
      return res.json({ success: true, badge: null });
    }
    await pool.query(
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