/**
 * Lightweight support thread for floating bubble.
 * Aligns with support_tickets / support_messages from support.ts
 */
import { Router, type Request, type Response, type NextFunction } from "express";
import { getAuth } from "@clerk/express";
import { getPool } from "./db";

const router = Router();

function requireAuth(req: any, res: Response, next: NextFunction) {
  const auth = getAuth(req);
  if (!auth?.userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  req.userId = auth.userId;
  next();
}

router.get("/support/thread", requireAuth, async (req: any, res: Response) => {
  try {
    const p = await getPool();
    if (!p) return res.json({ messages: [], unread: 0, ticketId: null });

    const t = await p.query(
      `SELECT id, public_id FROM support_tickets
       WHERE user_id=$1 AND (status IS NULL OR status <> 'closed' AND status <> 'locked')
       ORDER BY updated_at DESC NULLS LAST, id DESC LIMIT 1`,
      [req.userId]
    ).catch(() => ({ rows: [] as any[] }));

    const ticket = t.rows?.[0];
    if (!ticket) return res.json({ messages: [], unread: 0, ticketId: null });

    const m = await p.query(
      `SELECT id, body, sender, created_at
       FROM support_messages WHERE ticket_id=$1 ORDER BY created_at ASC LIMIT 200`,
      [ticket.id]
    ).catch(() => ({ rows: [] as any[] }));

    const messages = (m.rows || []).map((row: any) => ({
      id: row.id,
      body: row.body,
      from: row.sender === "admin" ? "admin" : "user",
      createdAt: row.created_at,
      adminName: "Support",
      adminImageUrl: null,
    }));

    res.json({
      ticketId: ticket.id,
      publicId: ticket.public_id,
      messages,
      unread: 0,
    });
  } catch (e: any) {
    console.error("[support/thread]", e?.message);
    // never blank the site — soft empty
    res.json({ messages: [], unread: 0, ticketId: null, error: e.message });
  }
});

router.post("/support/message", requireAuth, async (req: any, res: Response) => {
  try {
    const body = String(req.body?.message || req.body?.body || "").trim();
    if (body.length < 2) return res.status(400).json({ error: "Message too short" });
    const p = await getPool();
    if (!p) return res.status(503).json({ error: "DATABASE_URL missing" });

    let ticketId = req.body?.ticketId ? Number(req.body.ticketId) : null;
    if (!ticketId) {
      const publicId =
        "t_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
      const ins = await p.query(
        `INSERT INTO support_tickets (public_id, user_id, subject, category, status, created_at, updated_at)
         VALUES ($1,$2,'Support chat','general','open',NOW(),NOW()) RETURNING id`,
        [publicId, req.userId]
      );
      ticketId = ins.rows[0].id;
    }
    await p.query(
      `INSERT INTO support_messages (ticket_id, sender, body, created_at)
       VALUES ($1,'user',$2,NOW())`,
      [ticketId, body]
    );
    await p.query(`UPDATE support_tickets SET updated_at=NOW() WHERE id=$1`, [ticketId]);
    res.json({ success: true, ticketId });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed" });
  }
});

export default router;
