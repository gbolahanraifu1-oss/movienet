import { Router } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "./db.js";

const router = Router();
let tableReady = false;

function requireAuth(req: any, res: any, next: any) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in to sync reminders" });
    return;
  }
  req.userId = auth.userId;
  next();
}

function normType(v: any): string {
  const s = String(v || "movie").toLowerCase();
  if (s === "anime") return "anime";
  if (s === "series" || s === "tv" || s === "show") return "series";
  return "movie";
}

async function ensureTable() {
  if (tableReady) return;
  const p = await getPool();
  if (!p) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS reminders (
      id SERIAL PRIMARY KEY,
      user_id TEXT NOT NULL,
      content_id TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'movie',
      content_title TEXT NOT NULL,
      poster_url TEXT,
      release_date TEXT NOT NULL DEFAULT '',
      notified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (user_id, content_id, content_type)
    );
    CREATE INDEX IF NOT EXISTS reminders_user_id_idx ON reminders (user_id);
  `);
  try {
    await p.query(`ALTER TABLE reminders ADD COLUMN IF NOT EXISTS notified BOOLEAN NOT NULL DEFAULT FALSE`);
  } catch { /* */ }
  // Existing DBs may lack the unique key that ON CONFLICT needs
  try {
    await p.query(`
      DO $$ BEGIN
        ALTER TABLE reminders
          ADD CONSTRAINT reminders_user_content_unique
          UNIQUE (user_id, content_id, content_type);
      EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL;
      END $$;
    `);
  } catch (e: any) {
    try {
      await p.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS reminders_user_content_uidx
         ON reminders (user_id, content_id, content_type)`
      );
    } catch (e2: any) {
      console.warn("[reminders] unique constraint:", e2?.message || e?.message);
    }
  }
  tableReady = true;
}

router.get("/reminders", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.json({ items: [], badgeCount: 0 });
    try {
      await p.query(
        `UPDATE reminders SET notified = TRUE
         WHERE user_id = $1 AND notified = FALSE
           AND release_date IS NOT NULL AND release_date <> ''
           AND length(release_date) >= 10
           AND release_date::date <= CURRENT_DATE`,
        [req.userId]
      );
    } catch { /* date parse soft-fail */ }
    const r = await p.query(
      `SELECT id, content_id, content_type, content_title, poster_url, release_date, notified, created_at
       FROM reminders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [req.userId]
    );
    const items = (r.rows || []).map((row: any) => ({
      id: row.id,
      contentId: row.content_id,
      contentType: row.content_type,
      title: row.content_title,
      posterUrl: row.poster_url,
      releaseDate: row.release_date,
      notified: !!row.notified,
      released: !!row.notified,
      createdAt: row.created_at,
    }));
    res.json({ items, badgeCount: items.filter((i: any) => i.released).length });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

router.post("/reminders", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });
    const contentId = String(req.body?.contentId ?? req.body?.id ?? "").trim();
    const contentType = normType(req.body?.contentType ?? req.body?.type);
    const title = String(req.body?.title ?? req.body?.contentTitle ?? "Untitled").trim();
    const posterUrl = req.body?.posterUrl ?? req.body?.poster_url ?? null;
    const releaseDate = String(req.body?.releaseDate ?? req.body?.release_date ?? "").slice(0, 32);
    if (!contentId) return res.status(400).json({ error: "contentId required" });
    await p.query(
      `INSERT INTO reminders (user_id, content_id, content_type, content_title, poster_url, release_date)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (user_id, content_id, content_type)
       DO UPDATE SET content_title=EXCLUDED.content_title, poster_url=EXCLUDED.poster_url, release_date=EXCLUDED.release_date`,
      [req.userId, contentId, contentType, title, posterUrl, releaseDate || ""]
    );
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

router.delete("/reminders/:id", requireAuth, async (req: any, res: any) => {
  try {
    await ensureTable();
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });
    await p.query(`DELETE FROM reminders WHERE id=$1 AND user_id=$2`, [
      Number(req.params.id),
      req.userId,
    ]);
    res.json({ success: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

export default router;
