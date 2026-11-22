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

/* ---------- VPS crawler proxy ---------- */
/**
 * movie  → MOVIE_API_BASE / VPS_BASE (default main scraper)
 * tv     → SERIES_API_BASE if set, else same as movie
 * anime  → ANIME_API_BASE if set, else same as movie
 *
 * Default main URL preserved so existing deploys keep working.
 */
const DEFAULT_SCRAPER = "https://movienetapi.hidenplay.net";

function envBases() {
  const movie = (
    process.env.MOVIE_API_BASE ||
    process.env.VPS_BASE ||
    process.env.VITE_MOVIE_API_BASE ||
    process.env.SCRAPER_URL ||
    DEFAULT_SCRAPER
  ).replace(/\/$/, "");

  const seriesOnly = (
    process.env.SERIES_API_BASE ||
    process.env.SERIES_VPS_BASE ||
    process.env.VITE_SERIES_API_BASE ||
    ""
  ).replace(/\/$/, "");

  const animeOnly = (
    process.env.ANIME_API_BASE ||
    process.env.ANIME_VPS_BASE ||
    process.env.VITE_ANIME_API_BASE ||
    ""
  ).replace(/\/$/, "");

  return {
    movie,
    series: seriesOnly || movie,
    anime: animeOnly || movie,
    seriesDedicated: !!seriesOnly,
    animeDedicated: !!animeOnly,
  };
}

function vpsBaseFor(type?: string): string {
  const t = String(type || "movie").toLowerCase();
  const b = envBases();
  if (t === "tv" || t === "series") return b.series;
  if (t === "anime") return b.anime;
  return b.movie;
}

function vpsSecret() {
  return (
    process.env.API_SECRET ||
    process.env.VPS_SECRET ||
    process.env.MOVIE_API_SECRET ||
    ""
  );
}

async function vpsFetch(pathAndQuery: string, type?: string) {
  const fetchFn = (globalThis as any).fetch as (
    input: string,
    init?: any
  ) => Promise<any>;
  const base = vpsBaseFor(type);
  const url = `${base}${pathAndQuery}`;
  try {
    const r = await fetchFn(url, {
      headers: { Accept: "application/json" },
      // scraper may be slow to accept crawl start
    });
    const text = await r.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text?.slice?.(0, 300) || text };
    }
    return { ok: r.ok, status: r.status, data, base, url };
  } catch (e: any) {
    return {
      ok: false,
      status: 0,
      data: { error: e?.message || "fetch failed" },
      base,
      url,
    };
  }
}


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
      res.status(500).json({
        error: "API_SECRET / VPS_SECRET not configured on api-server",
      });
      return;
    }

    const types: string[] = all ? ["movie", "tv", "anime"] : [type];
    const results: any[] = [];

    for (const t0 of types) {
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
        error: r.ok ? null : r.data?.error || r.data?.message || `HTTP ${r.status}`,
      });
    }

    // Single-type start: return VPS payload shape (compat with old admin)
    if (!all && results.length === 1) {
      const one = results[0];
      if (one.ok) {
        res.json({
          success: true,
          ...(one.data && typeof one.data === "object" ? one.data : {}),
          routedTo: one.routedTo,
          type: one.type,
        });
      } else {
        res.status(one.status || 502).json({
          success: false,
          error: one.error || "VPS error",
          routedTo: one.routedTo,
          data: one.data,
        });
      }
      return;
    }

    const anyOk = results.some((x) => x.ok);
    res.status(anyOk ? 200 : 502).json({
      success: anyOk,
      message: "Started on available endpoints",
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
      !type || type === "all" || type === "*"
        ? ["movie", "tv", "anime"]
        : [type];

    // Dedupe by actual base URL so we don't triple-stop the same host
    const seen = new Set<string>();
    const results: any[] = [];
    for (const t0 of types) {
      const base = vpsBaseFor(t0);
      if (seen.has(base)) continue;
      seen.add(base);
      const r = await vpsFetch(q, t0);
      results.push({ type: t0, routedTo: base, ok: r.ok, data: r.data });
    }
    res.json({ success: true, results });
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

/** Status from all boxes; merge cache counts */
router.get("/admin/crawler/status", requireAdmin, async (_req: any, res: any) => {
  try {
    const secret = vpsSecret();
    const bases = envBases();
    const q = `/admin/crawl-status?secret=${encodeURIComponent(secret)}`;
    const types = ["movie", "tv", "anime"] as const;
    const endpoints: Record<string, any> = {};
    const totalsByType: Record<string, number> = {};
    let totalEntries = 0;
    let anyRunning = false;

    // Dedupe fetch by base URL, then map results to types
    const byBase = new Map<string, any>();
    const typeToBase: Record<string, string> = {
      movie: bases.movie,
      tv: bases.series,
      anime: bases.anime,
    };

    for (const base of new Set([bases.movie, bases.series, bases.anime])) {
      // pick any type that uses this base for the fetch
      const sampleType =
        bases.movie === base ? "movie" : bases.series === base ? "tv" : "anime";
      const r = await vpsFetch(q, sampleType);
      byBase.set(base, r);
    }

    for (const t0 of types) {
      const base = typeToBase[t0];
      const r = byBase.get(base) || {
        ok: false,
        data: {},
        base,
      };
      const d = r.data || {};
      const c = d.crawler || {};
      const running = !!(c.running || c.isCrawling);
      // Only attribute running to the type that matches crawler.type when sharing a host
      let runningForThis = running;
      if (running && c.type) {
        const ct = String(c.type).toLowerCase();
        if (ct === "tv" || ct === "series") runningForThis = t0 === "tv";
        else if (ct === "anime") runningForThis = t0 === "anime";
        else if (ct === "movie") runningForThis = t0 === "movie";
      }
      if (runningForThis) anyRunning = true;

      const by = d.cacheByType || c.cacheByType || {};
      // Only add cache counts once per physical base (on movie pass, or dedicated)
      const countHere =
        t0 === "movie" ||
        (t0 === "tv" && bases.seriesDedicated) ||
        (t0 === "anime" && bases.animeDedicated);
      if (countHere) {
        for (const [k, v] of Object.entries(by)) {
          totalsByType[k] = (totalsByType[k] || 0) + (Number(v) || 0);
        }
        totalEntries += Number(d.entries ?? c.cacheEntries ?? 0) || 0;
      }

      endpoints[t0] = {
        ok: r.ok,
        configured: true,
        routedTo: base,
        running: runningForThis,
        crawler: runningForThis ? c : { ...c, running: false, isCrawling: false },
        entries: Number(d.entries ?? c.cacheEntries ?? 0) || 0,
        cacheByType: by,
        error: r.ok ? null : d?.error || d?.message || `HTTP ${r.status}`,
      };
    }

    res.json({
      success: true,
      anyRunning,
      totalEntries,
      cacheByType: totalsByType,
      endpoints,
      env: {
        movie: true,
        series: true,
        anime: true,
        seriesDedicated: bases.seriesDedicated,
        animeDedicated: bases.animeDedicated,
        hasSecret: !!secret,
        movieUrl: bases.movie,
        seriesUrl: bases.series,
        animeUrl: bases.anime,
      },
      crawler:
        (endpoints.tv?.running && endpoints.tv.crawler) ||
        (endpoints.anime?.running && endpoints.anime.crawler) ||
        endpoints.movie?.crawler ||
        {},
      entries: totalEntries,
      routedTo: "all",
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

