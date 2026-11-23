/**
 * Admin API — announcements via DATABASE_URL (pg) or in-memory fallback.
 * Crawler controls proxy to VPS (MOVIE_API_BASE + API_SECRET).
 * Env: ADMIN_USER_IDS, CLERK_SECRET_KEY, DATABASE_URL, MOVIE_API_BASE / VPS_BASE, API_SECRET / VPS_SECRET
 */
import { Router } from "express";
import { getAuth } from "@clerk/express";

const router = Router();

function adminIds(): Set<string> {
  const raw = process.env.ADMIN_USER_IDS || "";
  return new Set(
    raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

function requireAdmin(req: any, res: any, next: any) {
  const auth = getAuth(req);
  const userId = auth?.userId;
  if (!userId) {
    res.status(401).json({ error: "Sign in required" });
    return;
  }
  if (!adminIds().has(userId)) {
    res.status(403).json({ error: "Admin only" });
    return;
  }
  req.userId = userId;
  next();
}

async function clerkFetch(
  path: string,
  init?: { method?: string; body?: string }
): Promise<any> {
  const key = process.env.CLERK_SECRET_KEY;
  if (!key) throw new Error("CLERK_SECRET_KEY missing");
  const fetchFn = (globalThis as any).fetch as (input: string, init?: any) => Promise<any>;
  const r = await fetchFn(`https://api.clerk.com/v1${path}`, {
    method: init?.method || "GET",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    body: init?.body,
  });
  const text: string = await r.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!r.ok) {
    throw new Error(data?.errors?.[0]?.message || data?.message || `Clerk ${r.status}`);
  }
  return data;
}

/* ---------- Announcements store (pg or memory) ---------- */
type Ann = {
  id: number;
  title: string;
  body: string;
  level: string;
  placement: string;
  active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

const memAnns: Ann[] = [];
let memId = 1;
let pool: any = null;
let tableReady = false;

async function getPool() {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Pool } = require("pg");
    pool = new Pool({ connectionString: url, ssl: url.includes("localhost") ? false : { rejectUnauthorized: false } });
    return pool;
  } catch (e: any) {
    console.warn("[admin] pg unavailable:", e?.message);
    return null;
  }
}

async function ensureTable() {
  if (tableReady) return;
  const p = await getPool();
  if (!p) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS announcements (
      id SERIAL PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      level TEXT NOT NULL DEFAULT 'info',
      placement TEXT NOT NULL DEFAULT 'center',
      active BOOLEAN NOT NULL DEFAULT true,
      created_by TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMP NOT NULL DEFAULT NOW()
    )
  `);
  try {
    await p.query(`ALTER TABLE announcements ADD COLUMN IF NOT EXISTS placement TEXT NOT NULL DEFAULT 'center'`);
  } catch (_) {}
  tableReady = true;
}

async function listAnnouncements(all: boolean) {
  await ensureTable();
  const p = await getPool();
  if (!p) {
    return all ? [...memAnns] : memAnns.filter((a) => a.active);
  }
  const q = all
    ? `SELECT * FROM announcements ORDER BY id DESC`
    : `SELECT * FROM announcements WHERE active = true ORDER BY id DESC`;
  const { rows } = await p.query(q);
  return rows;
}

async function createAnnouncement(
  title: string,
  body: string,
  level: string,
  userId: string,
  placement: string = "center"
) {
  await ensureTable();
  const p = await getPool();
  const place = placement === "top" ? "top" : "center";
  if (!p) {
    const row: Ann = {
      id: memId++,
      title,
      body,
      level: level || "info",
      placement: place,
      active: true,
      created_by: userId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    memAnns.unshift(row);
    return row;
  }
  const { rows } = await p.query(
    `INSERT INTO announcements (title, body, level, placement, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [title, body, level || "info", place, userId]
  );
  return rows[0];
}

async function setAnnouncementActive(id: number, active: boolean) {
  await ensureTable();
  const p = await getPool();
  if (!p) {
    const a = memAnns.find((x) => x.id === id);
    if (a) {
      a.active = active;
      a.updated_at = new Date().toISOString();
    }
    return a;
  }
  const { rows } = await p.query(
    `UPDATE announcements SET active=$2, updated_at=NOW() WHERE id=$1 RETURNING *`,
    [id, active]
  );
  return rows[0];
}

async function deleteAnnouncement(id: number) {
  await ensureTable();
  const p = await getPool();
  if (!p) {
    const i = memAnns.findIndex((x) => x.id === id);
    if (i >= 0) memAnns.splice(i, 1);
    return;
  }
  await p.query(`DELETE FROM announcements WHERE id=$1`, [id]);
}

/* ---------- VPS crawler proxy (split by role) ---------- */
/**
 * movie  → MOVIE_API_BASE / VPS_BASE (main)
 * tv     → SERIES_API_BASE (Spaceify series)
 * anime  → ANIME_API_BASE
 */
function vpsBaseFor(type?: string) {
  const t = String(type || "movie").toLowerCase();
  const movie =
    process.env.MOVIE_API_BASE ||
    process.env.VPS_BASE ||
    process.env.VITE_MOVIE_API_BASE ||
    "https://movienetapi.hidenplay.net";
  const series =
    process.env.SERIES_API_BASE ||
    process.env.SERIES_VPS_BASE ||
    process.env.VITE_SERIES_API_BASE ||
    "";
  const anime =
    process.env.ANIME_API_BASE ||
    process.env.ANIME_VPS_BASE ||
    process.env.VITE_ANIME_API_BASE ||
    "";

  let base = movie;
  if (t === "tv" || t === "series") {
    if (!series) {
      throw new Error(
        "SERIES_API_BASE not set — series crawler runs on Spaceify, not main. Set SERIES_API_BASE=https://movienet.spcfy.eu"
      );
    }
    base = series;
  } else if (t === "anime") {
    if (!anime) {
      throw new Error(
        "ANIME_API_BASE not set — anime crawler is on a separate VPS. Set ANIME_API_BASE or leave anime off main."
      );
    }
    base = anime;
  }
  return String(base).replace(/\/$/, "");
}

function vpsBase() {
  return vpsBaseFor("movie");
}

function vpsSecret() {
  return process.env.API_SECRET || process.env.VPS_SECRET || process.env.MOVIE_API_SECRET || "";
}

async function vpsFetch(pathAndQuery: string, type?: string, timeoutMs = 8000) {
  const fetchFn = (globalThis as any).fetch as (
    input: string,
    init?: any
  ) => Promise<any>;
  const base = vpsBaseFor(type);
  const url = `${base}${pathAndQuery}`;
  const ac = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ac
    ? setTimeout(() => {
        try {
          ac.abort();
        } catch {}
      }, timeoutMs)
    : null;
  try {
    const r = await fetchFn(url, {
      headers: { Accept: "application/json" },
      signal: ac?.signal,
    });
    const text = await r.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: String(text).slice(0, 400) };
    }
    return { ok: r.ok, status: r.status, data, base, url };
  } catch (e: any) {
    const aborted = e?.name === "AbortError" || /aborted/i.test(String(e?.message || e));
    return {
      ok: false,
      status: aborted ? 504 : 0,
      data: {
        error: aborted
          ? `timeout after ${timeoutMs}ms`
          : e?.message || "fetch failed",
      },
      base,
      url,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* ---------- Routes ---------- */
router.get("/admin/me", (req: any, res: any) => {
  const auth = getAuth(req);
  const userId = auth?.userId || null;
  res.json({ userId, isAdmin: !!(userId && adminIds().has(userId)) });
});

router.get("/admin/users", requireAdmin, async (req: any, res: any) => {
  try {
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const offset = Number(req.query.offset) || 0;
    const data = await clerkFetch(`/users?limit=${limit}&offset=${offset}`);
    const list = Array.isArray(data) ? data : data?.data || [];
    res.json({
      users: list.map((u: any) => ({
        id: u.id,
        email: u.email_addresses?.[0]?.email_address || null,
        firstName: u.first_name,
        lastName: u.last_name,
        imageUrl: u.image_url,
        createdAt: u.created_at,
        lastSignInAt: u.last_sign_in_at,
        banned: !!u.banned,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message || "Failed to list users" });
  }
});

router.post("/admin/users/:id/ban", requireAdmin, async (req: any, res: any) => {
  try {
    const ban = req.body?.ban !== false;
    await clerkFetch(`/users/${req.params.id}/ban`, {
      method: ban ? "POST" : "DELETE",
    });
    res.json({ ok: true, banned: ban });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/announcements", requireAdmin, async (_req: any, res: any) => {
  try {
    const rows = await listAnnouncements(true);
    res.json({ announcements: rows });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/announcements", async (_req: any, res: any) => {
  try {
    const rows = await listAnnouncements(false);
    res.json({ announcements: rows });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/announcements", requireAdmin, async (req: any, res: any) => {
  try {
    const title = String(req.body?.title || "").trim();
    const body = String(req.body?.body || "").trim();
    const level = String(req.body?.level || "info");
    const placement = String(req.body?.placement || "center") === "top" ? "top" : "center";
    if (!title || !body) {
      res.status(400).json({ error: "title and body required" });
      return;
    }
    const row = await createAnnouncement(title, body, level, req.userId, placement);
    res.json({ announcement: row });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.patch("/admin/announcements/:id", requireAdmin, async (req: any, res: any) => {
  try {
    const id = Number(req.params.id);
    const active = !!req.body?.active;
    const row = await setAnnouncementActive(id, active);
    res.json({ announcement: row });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.delete("/admin/announcements/:id", requireAdmin, async (req: any, res: any) => {
  try {
    await deleteAnnouncement(Number(req.params.id));
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** Crawler: start by category */
router.post("/admin/crawler/start", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || "movie").toLowerCase();
    if (type === "series") type = "tv";
    const all = type === "all" || type === "*";
    let pages = Number(req.body?.pages);
    if (!Number.isFinite(pages) || pages < 0) pages = 3;
    let startPage = Number(req.body?.startPage ?? req.body?.start ?? 1);
    if (!Number.isFinite(startPage) || startPage < 1) startPage = 1;
    const secret = vpsSecret();
    if (!secret) {
      res.status(500).json({ error: "API_SECRET / VPS_SECRET not configured on api-server" });
      return;
    }

    const types = all ? (["movie", "tv", "anime"] as const) : [type];
    const results: any[] = [];
    for (const t0 of types) {
      try {
        const q =
          `/admin/crawl?secret=${encodeURIComponent(secret)}` +
          `&type=${encodeURIComponent(t0)}` +
          `&pages=${encodeURIComponent(String(pages))}` +
          `&startPage=${encodeURIComponent(String(startPage))}`;
        const r = await vpsFetch(q, t0);
        results.push({
          type: t0,
          routedTo: r.base,
          ok: r.ok,
          status: r.status,
          data: r.data,
        });
      } catch (e: any) {
        results.push({ type: t0, ok: false, error: e.message });
      }
    }

    // Single start → same shape as the working split zip
    if (!all) {
      const one = results[0];
      if (!one) {
        res.status(500).json({ error: "No result" });
        return;
      }
      if (one.ok) {
        res.json({
          success: true,
          ...(one.data && typeof one.data === "object" ? one.data : {}),
          routedTo: one.routedTo,
          type: one.type,
        });
      } else {
        const errMsg =
          one.data?.message ||
          one.data?.error ||
          one.error ||
          "VPS error";
        res.status(one.status || 502).json({
          error: errMsg,
          message: errMsg,
          routedTo: one.routedTo,
          data: one.data,
        });
      }
      return;
    }

    res.status(results.some((x) => x.ok) ? 200 : 502).json({
      success: results.some((x) => x.ok),
      results,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.post("/admin/crawler/stop", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || req.query?.type || "all").toLowerCase();
    if (type === "series") type = "tv";
    const secret = vpsSecret();
    const q = `/admin/crawl-stop?secret=${encodeURIComponent(secret)}`;
    const types =
      type === "all" || type === "*" || !type
        ? ["movie", "tv", "anime"]
        : [type];
    const seen = new Set<string>();
    const results: any[] = [];
    for (const t0 of types) {
      try {
        const base = vpsBaseFor(t0);
        if (seen.has(base)) continue;
        seen.add(base);
        const r = await vpsFetch(q, t0);
        results.push({ type: t0, routedTo: base, ok: r.ok, data: r.data });
      } catch (e: any) {
        results.push({ type: t0, ok: false, error: e.message });
      }
    }
    res.json({ success: true, results });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/crawler/status", requireAdmin, async (_req: any, res: any) => {
  try {
    const secret = vpsSecret();
    const q = `/admin/crawl-status?secret=${encodeURIComponent(secret)}`;
    const types = ["movie", "tv", "anime"] as const;
    const endpoints: Record<string, any> = {};
    const totalsByType: Record<string, number> = {};
    let totalEntries = 0;
    let anyRunning = false;
    const countedBases = new Set<string>();

    // Parallel + 6s each so Vercel never 504s the whole status call
    await Promise.all(
      types.map(async (t0) => {
        try {
          const r = await vpsFetch(q, t0, 6000);
          const d = r.data || {};
          const c = d.crawler || {};
          const running = !!(c.running || c.isCrawling);
          if (running) anyRunning = true;
          const by = d.cacheByType || c.cacheByType || {};
          if (r.base && !countedBases.has(r.base)) {
            countedBases.add(r.base);
            for (const [k, v] of Object.entries(by)) {
              totalsByType[k] = (totalsByType[k] || 0) + (Number(v) || 0);
            }
            totalEntries += Number(d.entries ?? c.cacheEntries ?? 0) || 0;
          }
          endpoints[t0] = {
            ok: r.ok,
            routedTo: r.base || null,
            running,
            crawler: c,
            entries: Number(d.entries ?? c.cacheEntries ?? 0) || 0,
            cacheByType: by,
            error: r.ok ? null : d?.error || d?.message || `HTTP ${r.status}`,
          };
        } catch (e: any) {
          let base: string | null = null;
          try {
            base = vpsBaseFor(t0);
          } catch {
            base = null;
          }
          endpoints[t0] = {
            ok: false,
            routedTo: base,
            running: false,
            crawler: {},
            entries: 0,
            cacheByType: {},
            error: e.message,
          };
        }
      })
    );

    const primary =
      endpoints.tv?.running
        ? endpoints.tv
        : endpoints.anime?.running
          ? endpoints.anime
          : endpoints.movie || Object.values(endpoints)[0];

    res.json({
      success: true,
      anyRunning,
      totalEntries,
      cacheByType: totalsByType,
      endpoints,
      crawler: primary?.crawler || {},
      entries: totalEntries,
      routedTo: primary?.routedTo,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


/** Public contact form — emails via Resend/SMTP or stores if CONTACT_WEBHOOK set */
router.post("/contact", async (req: any, res: any) => {
  try {
    const b = req.body || {};
    const name = String(b.name || b.fullName || b.fullname || b.user || "").trim().slice(0, 120);
    const email = String(b.email || b.mail || b.from || "").trim().slice(0, 200);
    const message = String(b.message || b.body || b.content || b.text || "").trim().slice(0, 5000);
    // Never hard-fail on "schema" if any text is present
    if (!message && !name && !email) {
      res.status(400).json({ error: "Please fill the form" });
      return;
    }
    const safeName = name || "Anonymous";
    const safeEmail = email.includes("@") ? email : "no-email@provided.local";
    const safeMsg = message || "(empty message)";

    const webhook = process.env.CONTACT_WEBHOOK || process.env.DISCORD_WEBHOOK_URL;
    if (webhook) {
      const fetchFn = (globalThis as any).fetch as (i: string, init?: any) => Promise<any>;
      const r = await fetchFn(webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content: `**MovieNet Contact**
**From:** ${safeName} <${safeEmail}>
${safeMsg.slice(0, 1800)}`,
        }),
      });
      if (!r.ok) {
        const t = await r.text().catch(() => "");
        console.error("[contact] webhook", r.status, t);
        // still ok for user if discord hiccups
      }
      res.json({ ok: true });
      return;
    }

    console.log("[contact]", { name: safeName, email: safeEmail, message: safeMsg.slice(0, 200) });
    res.json({ ok: true, note: "logged — set CONTACT_WEBHOOK for Discord" });
  } catch (e: any) {
    console.error("[contact]", e);
    res.status(500).json({ error: e.message || "Failed to send" });
  }
});

export default router;

