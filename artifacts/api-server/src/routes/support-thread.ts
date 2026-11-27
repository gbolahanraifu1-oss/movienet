/**
 * Mount alongside existing support.ts OR merge these routes.
 * Expects support_tickets / support_messages tables (from prior support work).
 * If your table names differ, adjust the SQL.
 */
import { Router } from "express";
import { getAuth } from "@clerk/express";

const router = Router();
let dbModulePromise: Promise<typeof import("@workspace/db")> | undefined;

function getDb() {
  return (dbModulePromise ??= import("@workspace/db"));
}

function requireAuth(req: any, res: any, next: any) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  req.userId = auth.userId;
  next();
}

async function pool() {
  const mod = await getDb();
  return (mod as any).pool || (mod as any).db?.$client;
}

router.get("/api/support/thread", requireAuth, async (req: any, res: any) => {
  try {
    const p = await pool();
    if (!p?.query) return res.json({ messages: [], unread: 0 });
    // latest open ticket for user
    const t = await p.query(
      `SELECT id FROM support_tickets WHERE user_id=$1 AND (status IS NULL OR status != 'closed')
       ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`,
      [req.userId]
    ).catch(() => ({ rows: [] }));
    const ticketId = t.rows?.[0]?.id;
    if (!ticketId) return res.json({ messages: [], unread: 0, ticketId: null });

    const m = await p.query(
      `SELECT id, body, sender, created_at, admin_name, admin_image_url, read_by_user
       FROM support_messages WHERE ticket_id=$1 ORDER BY created_at ASC LIMIT 200`,
      [ticketId]
    ).catch(() => ({ rows: [] }));

    const messages = (m.rows || []).map((row: any) => ({
      id: row.id,
      body: row.body,
      from: row.sender === "admin" ? "admin" : "user",
      createdAt: row.created_at,
      adminName: row.admin_name || "Support",
      adminImageUrl: row.admin_image_url || null,
    }));
    const unread = (m.rows || []).filter(
      (row: any) => row.sender === "admin" && row.read_by_user === false
    ).length;

    // mark admin msgs read
    await p
      .query(
        `UPDATE support_messages SET read_by_user=TRUE WHERE ticket_id=$1 AND sender='admin'`,
        [ticketId]
      )
      .catch(() => {});

    res.json({ ticketId, messages, unread });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/api/support/message", requireAuth, async (req: any, res: any) => {
  try {
    const body = String(req.body?.message || req.body?.body || "").trim();
    if (body.length < 2) return res.status(400).json({ error: "Message too short" });
    const p = await pool();
    if (!p?.query) return res.status(500).json({ error: "DB unavailable" });

    let ticketId = req.body?.ticketId ? Number(req.body.ticketId) : null;
    if (!ticketId) {
      const ins = await p.query(
        `INSERT INTO support_tickets (user_id, status, created_at, updated_at)
         VALUES ($1,'open',NOW(),NOW()) RETURNING id`,
        [req.userId]
      );
      ticketId = ins.rows[0].id;
    }
    await p.query(
      `INSERT INTO support_messages (ticket_id, body, sender, read_by_user, created_at)
       VALUES ($1,$2,'user',TRUE,NOW())`,
      [ticketId, body]
    );
    await p.query(`UPDATE support_tickets SET updated_at=NOW() WHERE id=$1`, [ticketId]);
    res.json({ success: true, ticketId });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

export default router;