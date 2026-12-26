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
    const { createRequire } = await import("node:module");
    const req = createRequire(import.meta.url);
    const pg = req("pg") as { Pool: new (c: object) => any; default?: { Pool: new (c: object) => any } };
    const Pool = pg.Pool || pg.default?.Pool;
    if (!Pool) throw new Error("pg.Pool missing");
    pool = new Pool({
      connectionString: url,
      ssl: String(url).includes("localhost") ? false : { rejectUnauthorized: false },
    });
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
  const movie = (
    process.env.MOVIE_API_BASE ||
    process.env.VPS_BASE ||
    process.env.VITE_MOVIE_API_BASE ||
    ""
  ).replace(/\/$/, "");
  const series = (
    process.env.SERIES_API_BASE ||
    process.env.SERIES_VPS_BASE ||
    process.env.VITE_SERIES_API_BASE ||
    ""
  ).replace(/\/$/, "");
  const anime = (
    process.env.ANIME_API_BASE ||
    process.env.ANIME_VPS_BASE ||
    process.env.VITE_ANIME_API_BASE ||
    ""
  ).replace(/\/$/, "");

  if (t === "tv" || t === "series") return series || "";
  if (t === "anime") return anime || "";
  // movie: prefer explicit env; no dead hidenplay default (that forced fake READY / bad routes)
  return movie || "";
}

function vpsBase() {
  return vpsBaseFor("movie");
}

function vpsSecret() {
  return process.env.API_SECRET || process.env.VPS_SECRET || process.env.MOVIE_API_SECRET || "";
}

async function vpsFetch(pathAndQuery: string, type?: string, timeoutMs = 25000) {
  const fetchFn = (globalThis as any).fetch as (input: string, init?: any) => Promise<any>;
  const base = vpsBaseFor(type);
  if (!base) {
    return { ok: false, status: 0, data: { error: "VPS base not configured" }, base: "" };
  }
  const url = `${base}${pathAndQuery.startsWith("/") ? pathAndQuery : "/" + pathAndQuery}`;
  const r = await fetchFn(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout?.(timeoutMs),
  });
  const text = await r.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { ok: r.ok, status: r.status, data, base: vpsBaseFor(type) };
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

    const badgeMap: Record<string, { badge: string; label: string }> = {};
    try {
      const { createRequire } = await import("node:module");
      const require = createRequire(import.meta.url);
      const pg = require("pg");
      const Pool = pg.Pool || pg.default?.Pool;
      const url = process.env.DATABASE_URL;
      if (url && Pool) {
        const pool = new Pool({
          connectionString: url,
          ssl: String(url).includes("localhost") ? false : { rejectUnauthorized: false },
        });
        await pool.query(`
          CREATE TABLE IF NOT EXISTS user_badges (
            user_id TEXT PRIMARY KEY,
            badge TEXT NOT NULL,
            label TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        const ids = list.map((u: any) => u.id).filter(Boolean);
        if (ids.length) {
          const r = await pool.query(
            `SELECT user_id, badge, label FROM user_badges WHERE user_id = ANY($1)`,
            [ids]
          );
          for (const row of r.rows || []) {
            badgeMap[row.user_id] = { badge: row.badge, label: row.label };
          }
        }
        await pool.end().catch(() => {});
      }
    } catch (e: any) {
      console.warn("[admin/users] badge merge skipped:", e?.message || e);
    }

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
        badge: badgeMap[u.id]?.badge || null,
        label: badgeMap[u.id]?.label || null,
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
    let type = String(req.body?.type || "movie").toLowerCase(); // movie | tv | anime
    if (type === "series") type = "tv";
    // Main must not host series/anime crawl when split servers are configured
    let pages = Number(req.body?.pages);
    if (!Number.isFinite(pages) || pages < 0) pages = 3;
    let startPage = Number(req.body?.startPage ?? req.body?.start ?? 1);
    if (!Number.isFinite(startPage) || startPage < 1) startPage = 1;
    const secret = vpsSecret();
    if (!secret) {
      res.status(500).json({ error: "API_SECRET / VPS_SECRET not configured on api-server" });
      return;
    }
    const catalog = String(req.body?.catalog || "").toLowerCase();
    const provider = String(req.body?.provider || "").toLowerCase();
    const originCountry = String(req.body?.originCountry || "").toUpperCase();
    const source = String(req.body?.source || "").toLowerCase();
    let q =
      `/admin/crawl?secret=${encodeURIComponent(secret)}` +
      `&type=${encodeURIComponent(type)}` +
      `&pages=${encodeURIComponent(String(pages))}` +
      `&startPage=${encodeURIComponent(String(startPage))}${provider ? `&provider=${encodeURIComponent(provider)}` : ""}`;
    if (catalog) q += `&catalog=${encodeURIComponent(catalog)}`;
    if (originCountry) q += `&originCountry=${encodeURIComponent(originCountry)}`;
    if (source) q += `&source=${encodeURIComponent(source)}`;
    // K-drama default source hint for series VPS
    if (type === "tv" && originCountry === "KR" && !source) {
      q += `&source=nkiri`;
    }
    const { ok, status, data, base } = await vpsFetch(q, type);
    res.status(ok ? 200 : status || 502).json({
      ...(data || { error: "VPS error" }),
      routedTo: base,
      type,
    });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});


/** POST /api/admin/crawler/migrate-local { type: movie|tv } → VPS /admin/mongo-migrate-local */
router.post("/admin/crawler/migrate-local", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || "movie").toLowerCase();
    if (type === "series") type = "tv";
    const secret = vpsSecret();
    if (!secret) {
      res.status(500).json({ ok: false, error: "API_SECRET not configured" });
      return;
    }
    const q = `/admin/mongo-migrate-local?secret=${encodeURIComponent(secret)}`;
    // Migrate can take a long time on large caches
    const { ok, status, data, base } = await vpsFetch(q, type, 120000);
    res.status(ok ? 200 : status || 502).json({
      ok: !!(ok && (data?.ok !== false)),
      ...(data || {}),
      routedTo: base,
      type,
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "migrate failed" });
  }
});

router.post("/admin/crawler/stop", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || req.query?.type || "").toLowerCase();
    if (type === "series") type = "tv";
    const secret = vpsSecret();
    const q = `/admin/crawl-stop?secret=${encodeURIComponent(secret)}`;
    // If type given → that box only; else stop movie + series + anime if configured
    const targets: string[] = type
      ? [type]
      : ["movie", "tv", "anime"].filter((t) => {
          try {
            vpsBaseFor(t);
            return true;
          } catch {
            return t === "movie";
          }
        });
    const results: any[] = [];
    for (const t of targets) {
      try {
        const r = await vpsFetch(q, t);
        results.push({ type: t, routedTo: r.base, ok: r.ok, data: r.data });
      } catch (e: any) {
        results.push({ type: t, ok: false, error: e.message });
      }
    }
    res.json({ success: true, results });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

router.get("/admin/crawler/status", requireAdmin, async (req: any, res: any) => {
  try {
    const secret = vpsSecret();
    const keys = ["movie", "tv", "anime"] as const;
    const endpoints: Record<string, any> = {};
    let totalEntries = 0;
    const cacheByType: Record<string, number> = {};

    await Promise.all(
      keys.map(async (type) => {
        let base = "";
        try {
          base = vpsBaseFor(type) || "";
        } catch (e: any) {
          endpoints[type] = {
            routedTo: null,
            running: false,
            error: e?.message || "base resolve failed",
            crawler: null,
          };
          return;
        }
        if (!base) {
          const envHint =
            type === "tv"
              ? "SERIES_API_BASE"
              : type === "anime"
                ? "ANIME_API_BASE"
                : "MOVIE_API_BASE";
          endpoints[type] = {
            routedTo: null,
            running: false,
            error: `${envHint} not set on api-server`,
            crawler: null,
          };
          return;
        }
        try {
          const { ok, status, data } = await vpsFetch(
            `/admin/crawl-status?secret=${encodeURIComponent(secret)}`,
            type,
            6000
          );
          const crawler = data?.crawler || data?.status || data || null;
          const running = !!(
            data?.running ||
            crawler?.running ||
            crawler?.isCrawling ||
            data?.isCrawling
          );
          endpoints[type] = {
            routedTo: base,
            running,
            error: ok ? null : data?.error || `HTTP ${status}`,
            crawler,
            raw: data,
          };
          const byType = data?.cacheByType || crawler?.cacheByType || {};
          for (const [k, v] of Object.entries(byType)) {
            cacheByType[k] = (cacheByType[k] || 0) + Number(v || 0);
          }
          const te = Number(
            data?.totalEntries ??
              crawler?.totalEntries ??
              crawler?.cacheEntries ??
              data?.entries ??
              0
          );
          if (te) totalEntries += te;
        } catch (e: any) {
          endpoints[type] = {
            routedTo: base,
            running: false,
            error: e?.message || "fetch failed",
            crawler: null,
          };
        }
      })
    );

    if (!totalEntries) {
      totalEntries = Object.values(cacheByType).reduce((a, b) => a + Number(b || 0), 0);
    }

    res.json({
      endpoints,
      totalEntries,
      cacheByType,
      ts: Date.now(),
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



/* ── Fail jobs hub (Mongo) — admin writes, VPS pulls ── */

router.get("/admin/fail-jobs", requireAdmin, async (req: any, res: any) => {
  try {
    const { listFailJobs } = await import("../lib/mongoCache.js");
    const status = req.query?.status ? String(req.query.status) : undefined;
    const kind = req.query?.kind ? String(req.query.kind) : undefined;
    const jobs = await listFailJobs({ status, kind, limit: 100 });
    res.json({
      ok: true,
      jobs: (jobs || []).map((j: any) => ({
        id: String(j._id),
        title: j.title,
        kind: j.kind,
        provider: j.provider,
        targetProvider: j.targetProvider || null,
        status: j.status,
        error: j.error || null,
        season: j.season || null,
        episode: j.episode || null,
        updatedAt: j.updatedAt,
        createdAt: j.createdAt,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "list failed" });
  }
});

router.post("/admin/fail-jobs", requireAdmin, async (req: any, res: any) => {
  try {
    const { createFailJob } = await import("../lib/mongoCache.js");
    const r = await createFailJob({
      title: req.body?.title,
      kind: req.body?.kind,
      provider: req.body?.provider,
      error: req.body?.error,
      season: req.body?.season,
      episode: req.body?.episode,
    });
    if (!r.ok) {
      res.status(400).json(r);
      return;
    }
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "create failed" });
  }
});

/** Move job to another provider → status=queued for that category's VPS */
router.post("/admin/fail-jobs/:id/requeue", requireAdmin, async (req: any, res: any) => {
  try {
    const { requeueFailJob } = await import("../lib/mongoCache.js");
    const provider = String(req.body?.provider || req.body?.targetProvider || "").trim();
    if (!provider) {
      res.status(400).json({ ok: false, error: "provider required" });
      return;
    }
    const r = await requeueFailJob(String(req.params.id), provider);
    if (!r.ok) {
      res.status(400).json(r);
      return;
    }
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "requeue failed" });
  }
});

router.delete("/admin/fail-jobs/:id", requireAdmin, async (req: any, res: any) => {
  try {
    const { deleteFailJob } = await import("../lib/mongoCache.js");
    const ok = await deleteFailJob(String(req.params.id));
    res.json({ ok });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "delete failed" });
  }
});

/**
 * VPS pull (shared secret) — series VPS: kind=series, movie VPS: kind=movie
 * GET /api/vps/fail-jobs/claim?secret=&kind=series&limit=5&worker=series-vps
 */

/** VPS → Mongo fail log (shared secret, no Clerk) */
router.post("/vps/fail-jobs", async (req: any, res: any) => {
  const secret = String(
    req.query?.secret || req.body?.secret || req.headers["x-vps-secret"] || ""
  );
  const expected = vpsSecret();
  if (!expected || secret !== expected) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  try {
    const { createFailJob } = await import("../lib/mongoCache.js");
    const r = await createFailJob({
      title: req.body?.title,
      kind: req.body?.kind,
      provider: req.body?.provider,
      error: req.body?.error,
      season: req.body?.season,
      episode: req.body?.episode,
    });
    res.status(r.ok ? 200 : 400).json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "create failed" });
  }
});

router.get("/vps/fail-jobs/claim", async (req: any, res: any) => {
  const secret = String(req.query?.secret || req.headers["x-vps-secret"] || "");
  const expected = vpsSecret();
  if (!expected || secret !== expected) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  try {
    const { claimFailJobs } = await import("../lib/mongoCache.js");
    const jobs = await claimFailJobs({
      kind: String(req.query?.kind || "movie"),
      worker: String(req.query?.worker || "vps"),
      limit: Number(req.query?.limit) || 5,
      provider: req.query?.provider ? String(req.query.provider) : undefined,
    });
    res.json({
      ok: true,
      jobs: (jobs || []).map((j: any) => ({
        id: String(j._id),
        title: j.title,
        kind: j.kind,
        provider: j.targetProvider || j.provider,
        season: j.season,
        episode: j.episode,
      })),
    });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "claim failed" });
  }
});

router.post("/vps/fail-jobs/:id/complete", async (req: any, res: any) => {
  const secret = String(
    req.query?.secret || req.body?.secret || req.headers["x-vps-secret"] || ""
  );
  const expected = vpsSecret();
  if (!expected || secret !== expected) {
    res.status(401).json({ ok: false, error: "unauthorized" });
    return;
  }
  try {
    const { completeFailJob } = await import("../lib/mongoCache.js");
    await completeFailJob(
      String(req.params.id),
      req.body?.ok !== false && req.body?.success !== false,
      req.body?.error
    );
    res.json({ ok: true });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "complete failed" });
  }
});



/* ── Festival theme (public + admin) ───────────────────────── */
type FestivalId = "off" | "christmas" | "eid";
type ThemeState = {
  id: FestivalId;
  enabled: boolean;
  intensity: "low" | "med";
  label: string;
  updatedAt: string;
  updatedBy?: string | null;
};
let themeMemory: ThemeState = {
  id: "off",
  enabled: false,
  intensity: "med",
  label: "Off",
  updatedAt: new Date().toISOString(),
  updatedBy: null,
};

async function ensureThemeTable() {
  const p = await getPool();
  if (!p) return;
  await p.query(`
    CREATE TABLE IF NOT EXISTS site_theme (
      id INT PRIMARY KEY DEFAULT 1,
      theme_id TEXT NOT NULL DEFAULT 'off',
      enabled BOOLEAN NOT NULL DEFAULT false,
      intensity TEXT NOT NULL DEFAULT 'med',
      label TEXT NOT NULL DEFAULT 'Off',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_by TEXT
    );
  `);
  await p.query(`INSERT INTO site_theme (id) VALUES (1) ON CONFLICT (id) DO NOTHING`);
}

async function loadThemeState(): Promise<ThemeState> {
  try {
    const p = await getPool();
    if (!p) return themeMemory;
    await ensureThemeTable();
    const r = await p.query(`SELECT * FROM site_theme WHERE id = 1`);
    const row = r.rows?.[0];
    if (!row) return themeMemory;
    return {
      id: (row.theme_id === "christmas" || row.theme_id === "eid" ? row.theme_id : "off") as FestivalId,
      enabled: !!row.enabled,
      intensity: row.intensity === "low" ? "low" : "med",
      label: row.label || "Off",
      updatedAt: row.updated_at?.toISOString?.() || new Date().toISOString(),
      updatedBy: row.updated_by || null,
    };
  } catch {
    return themeMemory;
  }
}

async function saveThemeState(next: ThemeState): Promise<ThemeState> {
  themeMemory = next;
  try {
    const p = await getPool();
    if (!p) return themeMemory;
    await ensureThemeTable();
    await p.query(
      `UPDATE site_theme SET theme_id=$1, enabled=$2, intensity=$3, label=$4, updated_at=NOW(), updated_by=$5 WHERE id=1`,
      [next.id, next.enabled, next.intensity, next.label, next.updatedBy || null]
    );
  } catch { /* memory */ }
  return themeMemory;
}

router.get("/theme", async (_req: any, res: any) => {
  try {
    const t = await loadThemeState();
    res.json({
      id: t.enabled ? t.id : "off",
      enabled: t.enabled && t.id !== "off",
      intensity: t.intensity,
      label: t.label,
      updatedAt: t.updatedAt,
    });
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "theme failed" });
  }
});

router.get("/admin/theme", requireAdmin, async (_req: any, res: any) => {
  try {
    res.json(await loadThemeState());
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "theme failed" });
  }
});

router.post("/admin/theme", requireAdmin, async (req: any, res: any) => {
  try {
    const body = req.body || {};
    const id: FestivalId =
      body.id === "christmas" || body.id === "eid" || body.id === "off" ? body.id : "off";
    const enabled = id !== "off" && body.enabled !== false;
    const intensity = body.intensity === "low" ? "low" : "med";
    const labels: Record<FestivalId, string> = {
      off: "Off",
      christmas: "Christmas Winterland",
      eid: "Eid Festival (soon)",
    };
    const saved = await saveThemeState({
      id,
      enabled,
      intensity,
      label: body.label || labels[id],
      updatedAt: new Date().toISOString(),
      updatedBy: req.auth?.userId || null,
    });
    res.json(saved);
  } catch (e: any) {
    res.status(500).json({ error: e?.message || "theme save failed" });
  }
});

export default router;

/** POST /api/admin/crawler/expire-links — series VPS strip dead directs */
router.post("/admin/crawler/expire-links", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || "series").toLowerCase();
    if (type === "series") type = "tv";
    const secret = vpsSecret();
    if (!secret) {
      res.status(500).json({ error: "API_SECRET / VPS_SECRET not configured" });
      return;
    }
    const q = `/admin/expire-links?secret=${encodeURIComponent(secret)}`;
    const { ok, status, data, base } = await vpsFetch(q, type);
    res.status(ok ? 200 : status || 502).json({ ...(data || {}), routedTo: base });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** POST /api/admin/crawler/refresh-expired — pause crawl, refresh directs, auto-resume */
router.post("/admin/crawler/refresh-expired", requireAdmin, async (req: any, res: any) => {
  try {
    let type = String(req.body?.type || "series").toLowerCase();
    if (type === "series") type = "tv";
    const limit = Math.min(500, Math.max(1, Number(req.body?.limit || 100) || 100));
    const secret = vpsSecret();
    if (!secret) {
      res.status(500).json({ error: "API_SECRET / VPS_SECRET not configured" });
      return;
    }
    const q =
      `/admin/refresh-expired?secret=${encodeURIComponent(secret)}` +
      `&limit=${encodeURIComponent(String(limit))}`;
    const { ok, status, data, base } = await vpsFetch(q, type);
    res.status(ok ? 200 : status || 502).json({ ...(data || {}), routedTo: base });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** GET /api/admin/mongo-status — Mongo connected badge */

/** GET /api/admin/mongo-purge-old-fz?secret=VPS_SECRET — old FZ only in Mongo */


router.post("/admin/mongo-purge-fz-search", requireAdmin, async (_req: any, res: any) => {
  try {
    const { purgeFzSearchLandings } = await import("../lib/mongoCache.js");
    const r = await purgeFzSearchLandings();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "purge failed" });
  }
});

router.get("/admin/mongo-purge-fz-search", async (req: any, res: any) => {
  const secret = String(req.query?.secret || req.headers["x-vps-secret"] || "");
  const expected = vpsSecret();
  if (!expected || secret !== expected) {
    res.status(401).json({ ok: false, error: "unauthorized — use ?secret= your VPS/API secret" });
    return;
  }
  try {
    const { purgeFzSearchLandings } = await import("../lib/mongoCache.js");
    const r = await purgeFzSearchLandings();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "purge failed" });
  }
});

router.post("/admin/mongo-purge-old-fz", requireAdmin, async (_req: any, res: any) => {
  try {
    const { purgeOldFzFromMongo } = await import("../lib/mongoCache.js");
    const r = await purgeOldFzFromMongo();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "purge failed" });
  }
});

router.get("/admin/mongo-purge-old-fz", async (req: any, res: any) => {
  const secret = String(req.query?.secret || req.headers["x-vps-secret"] || "");
  const expected = vpsSecret();
  if (!expected || secret !== expected) {
    res.status(401).json({ ok: false, error: "unauthorized — use ?secret= your VPS/API secret" });
    return;
  }
  try {
    const { purgeOldFzFromMongo } = await import("../lib/mongoCache.js");
    const r = await purgeOldFzFromMongo();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e?.message || "purge failed" });
  }
});

router.get("/admin/mongo-status", requireAdmin, async (_req: any, res: any) => {
  try {
    const { pingMongo } = await import("../lib/mongoCache.js");
    const r = await pingMongo();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, configured: false, error: e.message });
  }
});

router.get("/admin/mongo-status", requireAdmin, async (_req: any, res: any) => {
  try {
    const { pingMongo } = await import("../lib/mongoCache.js");
    const r = await pingMongo();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, configured: false, error: e.message });
  }
});

router.get("/admin/mongo-logs", requireAdmin, async (req: any, res: any) => {
  try {
    const { listMediaLogs } = await import("../lib/mongoCache.js");
    const limit = Math.min(200, Number(req.query?.limit) || 80);
    const logs = await listMediaLogs(limit);
    res.json({ ok: true, logs });
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message, logs: [] });
  }
});

router.post("/admin/mongo-clear-expired", requireAdmin, async (_req: any, res: any) => {
  try {
    const { clearExpiredDirects } = await import("../lib/mongoCache.js");
    const r = await clearExpiredDirects();
    res.json(r);
  } catch (e: any) {
    res.status(500).json({ ok: false, error: e.message });
  }
});
