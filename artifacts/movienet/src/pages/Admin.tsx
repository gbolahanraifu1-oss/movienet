import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/react";
import { AdminSupport } from "../components/AdminSupport";
import {
  Megaphone,
  Users,
  Trash2,
  Ban,
  CheckCircle2,
  Bot,
  Play,
  Square,
  RefreshCw,
  MessageSquare,
  Database,
} from "lucide-react";

type Ann = {
  id: number;
  title: string;
  body: string;
  level: string;
  placement?: string;
  active: boolean;
};

type UserRow = {
  id: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  imageUrl: string;
  banned?: boolean;
};

type EpStatus = {
  ok?: boolean;
  routedTo?: string | null;
  running?: boolean;
  entries?: number;
  error?: string | null;
  cacheByType?: Record<string, number>;
  crawler?: {
    running?: boolean;
    isCrawling?: boolean;
    page?: number;
    maxPages?: number;
    saved?: number;
    skipped?: number;
    failed?: number;
    lastTitle?: string | null;
    logs?: string[];
    lastProgress?: { page?: number };
  };
};


/** Active scrape/resolve providers — o2tvseries removed; old FZ create-link removed */
/** Movies: 4 endpoints — VideoDownloader, Nkiri, NetNaija, new FZ (landing) */
const MOVIE_PROVIDERS = [
  { id: "aoneroom", label: "VideoDownloader (aoneroom)", live: true },
  { id: "nkiri", label: "Nkiri", live: true },
  { id: "netnaija", label: "NetNaija", live: true },
  { id: "fz", label: "FZ (new / landing)", live: true },
] as const;

/** Series: 3 endpoints — tvseries.in, new FZ, VideoDownloader */
const SERIES_PROVIDERS = [
  { id: "tvseries", label: "tvseries.in", live: true },
  { id: "fz", label: "FZ (new / series)", live: true },
  { id: "aoneroom", label: "VideoDownloader (aoneroom)", live: true },
] as const;

type FailLogItem = {
  id: string;
  title: string;
  kind: "movie" | "series";
  provider: string;
  error: string;
  at: string;
};

type CrawlerStatus = {
  success?: boolean;
  anyRunning?: boolean;
  totalEntries?: number;
  entries?: number;
  cacheByType?: Record<string, number>;
  endpoints?: Partial<Record<"movie" | "tv" | "anime", EpStatus>>;
};

export const BADGE_PRESETS = [
  { badge: "ceo", label: "CEO" },
  { badge: "admin", label: "ADMIN" },
  { badge: "mod", label: "MOD" },
  { badge: "vip", label: "VIP" },
  { badge: "", label: "Clear" },
] as const;

export function Admin() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [tab, setTab] = useState<"crawler" | "mongodb" | "announcements" | "users" | "support">("crawler");
  const [me, setMe] = useState<{ userId: string | null; isAdmin: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [anns, setAnns] = useState<Ann[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [level, setLevel] = useState("info");
  const [placement, setPlacement] = useState<"center" | "top">("center");
  const [crawl, setCrawl] = useState<CrawlerStatus | null>(null);
  const [mongoStatus, setMongoStatus] = useState<{
    ok?: boolean;
    configured?: boolean;
    counts?: Record<string, number>;
    error?: string | null;
    db?: string;
  } | null>(null);
  const [pages, setPages] = useState(3);
  const [startPages, setStartPages] = useState({ movie: "", tv: "", anime: "" });
  const [seriesCatalog, setSeriesCatalog] = useState<
    "us" | "kr" | "cn" | "jp" | "all"
  >("us");
  const [movieProvider, setMovieProvider] = useState<string>("aoneroom");
  const [providerModal, setProviderModal] = useState<"movie" | "series" | null>(null);
  const [seriesProvider, setSeriesProvider] = useState<string>("aoneroom");
  const [failLog, setFailLog] = useState<FailLogItem[]>([]);
  const [movieCatalog, setMovieCatalog] = useState<
    "hollywood" | "animation" | "nollywood" | "korean" | "all"
  >("hollywood");
  const [busy, setBusy] = useState(false);

  const api = useCallback(
    async (path: string, init?: RequestInit) => {
      const token = await getToken().catch(() => null);
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...((init?.headers as Record<string, string>) || {}),
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const r = await fetch(path, { ...init, headers, credentials: "include" });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) {
        const msg =
          data?.message ||
          data?.error ||
          (r.status === 409
            ? "Crawler already running — hit Stop all first"
            : `HTTP ${r.status}`);
        throw new Error(msg);
      }
      return data;
    },
    [getToken]
  );

  const loadMe = useCallback(async () => {
    if (!isLoaded) return;
    if (!isSignedIn) {
      setMe({ userId: null, isAdmin: false });
      return;
    }
    try {
      const d = await api("/api/admin/me");
      setMe(d);
    } catch {
      setMe({ userId: userId || null, isAdmin: false });
    }
  }, [api, isLoaded, isSignedIn, userId]);


  const loadMongo = useCallback(async () => {
    try {
      const d = await api("/api/admin/mongo-status");
      setMongoStatus(d);
    } catch (e: any) {
      setMongoStatus({ ok: false, error: e.message });
    }
    try {
      const l = await api("/api/admin/mongo-logs?limit=80");
      setMongoLogs(l?.logs || []);
    } catch {
      setMongoLogs([]);
    }
  }, [api]);

  const loadCrawl = useCallback(async () => {
    try {
      const m = await api("/api/admin/mongo-status");
      setMongoStatus(m);
    } catch {
      setMongoStatus({ ok: false, configured: false, error: "unreachable" });
    }
    try {
      try {
        const fj = await api("/api/admin/fail-jobs");
        if (fj?.jobs) {
          setFailLog(
            (fj.jobs as any[]).map((j) => ({
              id: j.id,
              title: j.title,
              kind: j.kind === "tv" ? "series" : j.kind,
              provider: j.targetProvider || j.provider,
              error: j.error || j.status || "",
              at: j.updatedAt || j.createdAt || "",
            }))
          );
        }
      } catch { /* mongo optional */ }
      const d = await api("/api/admin/crawler/status");
      setCrawl(d);
      setStartPages((prev) => {
        const next = { ...prev };
        const eps = d?.endpoints || {};
        for (const key of ["movie", "tv"] as const) {
          if (next[key] !== "") continue;
          const c = eps[key]?.crawler;
          const page = c?.lastProgress?.page ?? c?.page;
          if (page && Number(page) > 0) next[key] = String(page);
        }
        return next;
      });
    } catch (e: any) {
      const msg = String(e?.message || e);
      if (!/504|timeout/i.test(msg)) setErr(msg);
    }
  }, [api]);

  const loadAnns = useCallback(async () => {
    try {
      const d = await api("/api/admin/announcements");
      setAnns(d?.announcements || d || []);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [api]);

  const loadUsers = useCallback(async () => {
    try {
      const d = await api("/api/admin/users");
      setUsers(d?.users || []);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [api]);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (!me?.isAdmin) return;
    if (tab === "crawler") loadCrawl();
    if (tab === "mongodb") loadMongo();
    if (tab === "announcements") loadAnns();
    if (tab === "users") loadUsers();
  }, [me, tab, loadCrawl, loadMongo, loadAnns, loadUsers]);

  useEffect(() => {
    if (tab !== "crawler" || !me?.isAdmin) return;
    const t = setInterval(loadCrawl, 4000);
    return () => clearInterval(t);
  }, [tab, me, loadCrawl]);

  useEffect(() => {
    if (tab !== "mongodb" || !me?.isAdmin) return;
    const t = setInterval(loadMongo, 5000);
    return () => clearInterval(t);
  }, [tab, me, loadMongo]);

  function parseStartPage(raw: string): number {
    const n = parseInt(String(raw).trim(), 10);
    if (!Number.isFinite(n) || n < 1) return 1;
    return n;
  }

  async function startCrawl(type: string) {
    setBusy(true);
    setErr(null);
    const t0 = type === "series" ? "tv" : type;
    try {
      if (t0 === "all") {
        const fails: string[] = [];
        for (const key of ["movie", "tv"] as const) {
          try {
            await api("/api/admin/crawler/start", {
              method: "POST",
              body: JSON.stringify({
                type: key,
                pages: Number(pages) || 0,
                startPage: parseStartPage(startPages[key]),
                catalog: key === "tv" ? seriesCatalog : key === "movie" ? movieCatalog : undefined,
                originCountry:
                  key === "tv"
                    ? seriesCatalog === "us"
                      ? "US"
                      : seriesCatalog === "kr"
                        ? "KR"
                        : seriesCatalog === "cn"
                          ? "CN"
                          : seriesCatalog === "jp"
                            ? "JP"
                            : undefined
                    : undefined,
                source: key === "tv" && seriesCatalog === "kr" ? "nkiri" : undefined,
                provider: key === "movie" ? movieProvider : key === "tv" ? seriesProvider : undefined,
              }),
            });
          } catch (e: any) {
            const msg = String(e?.message || e);
            if (/already running|already_running|409/i.test(msg)) {
              await api("/api/admin/crawler/stop", {
                method: "POST",
                body: JSON.stringify({ type: key }),
              }).catch(() => null);
              await new Promise((r) => setTimeout(r, 800));
              try {
                await api("/api/admin/crawler/start", {
                  method: "POST",
                  body: JSON.stringify({
                    type: key,
                    pages: Number(pages) || 0,
                    startPage: parseStartPage(startPages[key]),
                    catalog: key === "tv" ? seriesCatalog : key === "movie" ? movieCatalog : undefined,
                    originCountry:
                      key === "tv"
                        ? { us: "US", kr: "KR", cn: "CN", jp: "JP", all: "" }[seriesCatalog]
                        : key === "movie"
                          ? {
                              hollywood: "US",
                              animation: "",
                              nollywood: "NG",
                              korean: "KR",
                              all: "",
                            }[movieCatalog]
                          : undefined,
                    source: key === "tv" && seriesCatalog === "kr" ? "nkiri" : undefined,
                provider: key === "movie" ? movieProvider : key === "tv" ? seriesProvider : undefined,
                  }),
                });
              } catch (e2: any) {
                fails.push(`${key}: ${e2.message}`);
              }
            } else {
              fails.push(`${key}: ${msg}`);
            }
          }
        }
        if (fails.length) setErr(fails.join(" · "));
      } else {
        const key = t0 as "movie" | "tv" | "anime";
        try {
          await api("/api/admin/crawler/start", {
            method: "POST",
            body: JSON.stringify({
              type: t0,
              pages: Number(pages) || 0,
              startPage: parseStartPage(startPages[key] || ""),
              catalog: t0 === "tv" ? seriesCatalog : t0 === "movie" ? movieCatalog : undefined,
              originCountry:
                t0 === "tv"
                  ? { us: "US", kr: "KR", cn: "CN", jp: "JP", all: "" }[seriesCatalog]
                  : t0 === "movie"
                    ? {
                        hollywood: "US",
                        animation: "",
                        nollywood: "NG",
                        korean: "KR",
                        all: "",
                      }[movieCatalog]
                    : undefined,
              source: t0 === "tv" && seriesCatalog === "kr" ? "nkiri" : undefined,
              provider: t0 === "movie" ? movieProvider : t0 === "tv" ? seriesProvider : undefined,
            }),
          });
        } catch (e: any) {
          const msg = String(e?.message || e);
          if (/already running|already_running|409/i.test(msg)) {
            await api("/api/admin/crawler/stop", {
              method: "POST",
              body: JSON.stringify({ type: t0 }),
            }).catch(() => null);
            await new Promise((r) => setTimeout(r, 800));
            await api("/api/admin/crawler/start", {
              method: "POST",
              body: JSON.stringify({
                type: t0,
              pages: Number(pages) || 0,
              startPage: parseStartPage(startPages[key] || ""),
              catalog: t0 === "tv" ? seriesCatalog : t0 === "movie" ? movieCatalog : undefined,
              originCountry:
                t0 === "tv"
                  ? { us: "US", kr: "KR", cn: "CN", jp: "JP", all: "" }[seriesCatalog]
                  : t0 === "movie"
                    ? {
                        hollywood: "US",
                        animation: "",
                        nollywood: "NG",
                        korean: "KR",
                        all: "",
                      }[movieCatalog]
                    : undefined,
              source: t0 === "tv" && seriesCatalog === "kr" ? "nkiri" : undefined,
              provider: t0 === "movie" ? movieProvider : t0 === "tv" ? seriesProvider : undefined,
              }),
            });
          } else {
            throw e;
          }
        }
      }
      await loadCrawl();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function stopCrawl() {
    setBusy(true);
    try {
      await api("/api/admin/crawler/stop", {
        method: "POST",
        body: JSON.stringify({ type: "all" }),
      });
      await loadCrawl();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function createAnn() {
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/announcements", {
        method: "POST",
        body: JSON.stringify({ title, body, level, placement }),
      });
      setTitle("");
      setBody("");
      await loadAnns();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleAnn(id: number, active: boolean) {
    try {
      await api(`/api/admin/announcements/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ active }),
      });
      await loadAnns();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function deleteAnn(id: number) {
    try {
      await api(`/api/admin/announcements/${id}`, { method: "DELETE" });
      await loadAnns();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function banUser(id: string, ban: boolean) {
    try {
      await api(`/api/admin/users/${id}/ban`, {
        method: "POST",
        body: JSON.stringify({ ban }),
      });
      await loadUsers();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  async function setBadge(id: string, badge: string, label: string) {
    try {
      setErr(null as any);
      // optimistic
      setUsers((prev: any[]) =>
        (prev || []).map((u) =>
          u.id === id ? { ...u, badge: badge || null, label: badge ? label : null } : u
        )
      );
      const res = await api(`/api/admin/users/${id}/badge`, {
        method: "POST",
        body: JSON.stringify({ badge, label }),
      });
      if (res?.error) throw new Error(res.error);
      await loadUsers();
    } catch (e: any) {
      setErr(e.message || "Badge failed");
      await loadUsers();
    }
  }

  if (!isLoaded) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-6">
        <p className="text-zinc-400 text-sm">Loading session…</p>
      </div>
    );
  }

  if (!isSignedIn) {
    const next = encodeURIComponent("/admin");
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex flex-col items-center justify-center p-6 gap-3 text-center">
        <p className="text-zinc-300 font-semibold">Sign in required</p>
        <a
          href={`/sign-in?redirect_url=${next}`}
          className="rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold"
        >
          Sign in
        </a>
      </div>
    );
  }

  if (me && !me.isAdmin) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex flex-col items-center justify-center p-6 gap-2 text-center">
        <p className="text-zinc-300 font-semibold">Admin only</p>
        <p className="text-zinc-500 text-xs font-mono max-w-sm break-all">
          Your Clerk user id: {userId || me.userId || "—"}
        </p>
        <p className="text-zinc-600 text-xs max-w-sm">
          Add this id to server env ADMIN_USER_IDS, then redeploy api-server.
        </p>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-6">
        <p className="text-zinc-400 text-sm">Checking admin access…</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-white pb-24">
      <div className="max-w-6xl mx-auto px-4 pt-8 space-y-6">
        <h1 className="text-2xl font-bold">Admin</h1>

        {err && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 text-red-200 text-sm p-3">
            {err}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          {(
            [
              ["crawler", "Crawler", Bot],
              ["mongodb", "MongoDB", Database],
              ["announcements", "Announcements", Megaphone],
              ["users", "Users", Users],
              ["support", "Support", MessageSquare],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium ${
                tab === id
                  ? "bg-violet-600 text-white"
                  : "bg-zinc-900 text-zinc-300 border border-white/10"
              }`}
            >
              <Icon className="w-4 h-4" /> {label}
            </button>
          ))}
        </div>

        {tab === "crawler" && (
          <div className="space-y-5">
            <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-4 flex flex-wrap items-center gap-3">
              <div className="mr-auto">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">Crawlers</p>
                  <span
                    className={
                      "inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide border " +
                      (mongoStatus?.ok
                        ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                        : mongoStatus?.configured
                          ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
                          : "bg-zinc-700/50 text-zinc-400 border-zinc-600")
                    }
                    title={
                      mongoStatus?.ok
                        ? `Mongo OK · ${mongoStatus.db || "movienet_cache"} · movies ${mongoStatus.counts?.movie ?? "?"} · series ${mongoStatus.counts?.series ?? "?"} · anime ${mongoStatus.counts?.anime ?? "?"}`
                        : mongoStatus?.error || "Mongo offline"
                    }
                  >
                    <span
                      className={
                        "w-1.5 h-1.5 rounded-full " +
                        (mongoStatus?.ok ? "bg-emerald-400 animate-pulse" : "bg-zinc-500")
                      }
                    />
                    {mongoStatus == null
                      ? "Mongo …"
                      : mongoStatus.ok
                        ? "Mongo ON"
                        : mongoStatus.configured
                          ? "Mongo ERR"
                          : "Mongo OFF"}
                  </span>
                </div>
                <p className="text-xs text-zinc-500">
                  Own start page per box. Blank = page 1. Type any number (200, 300…).
                </p>
              </div>
              <label className="text-xs text-zinc-400">Max pages</label>
              <input
                type="text"
                inputMode="numeric"
                value={pages === 0 ? "" : String(pages)}
                onChange={(e) => {
                  const v = e.target.value.replace(/[^\d]/g, "");
                  setPages(v === "" ? 0 : Number(v));
                }}
                placeholder="0 = deep"
                className="w-24 rounded-lg bg-zinc-950 border border-white/10 px-2 py-1.5 text-sm"
              />
              <button
                type="button"
                onClick={() => loadCrawl()}
                className="p-2 rounded-lg border border-white/10 text-zinc-400"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => startCrawl("all")}
                className="rounded-xl bg-emerald-600 disabled:opacity-40 px-4 py-2 text-sm font-semibold flex items-center gap-2"
              >
                <Play className="w-4 h-4" /> Start movie + series
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={stopCrawl}
                className="rounded-xl border border-red-500/40 text-red-300 disabled:opacity-40 px-4 py-2 text-sm flex items-center gap-2"
              >
                <Square className="w-4 h-4" /> Stop all
              </button>
            </div>
              <div className="flex flex-wrap gap-2 mt-3">
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-300 border border-amber-500/40 hover:bg-amber-500/30"
                  onClick={async () => {
                    try {
                      const d = await api("/api/admin/crawler/expire-links", { method: "POST", body: JSON.stringify({ type: "series" }) });
                      alert(`Expire links: ${JSON.stringify(d)}`);
                      loadCrawl();
                    } catch (e: any) {
                      alert(e?.message || "expire failed");
                    }
                  }}
                >
                  Clear expired directs (series)
                </button>
                <button
                  type="button"
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-sky-500/20 text-sky-300 border border-sky-500/40 hover:bg-sky-500/30"
                  onClick={async () => {
                    try {
                      const d = await api("/api/admin/crawler/refresh-expired", {
                        method: "POST",
                        body: JSON.stringify({ type: "series", limit: 100 }),
                      });
                      alert(`Refresh expired started: ${JSON.stringify(d)}`);
                      loadCrawl();
                    } catch (e: any) {
                      alert(e?.message || "refresh failed");
                    }
                  }}
                >
                  Refresh expired links (series)
                </button>
              </div>


            <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4">
              <p className="text-sm font-semibold mb-3">Combined cache</p>
              <div className="flex flex-wrap gap-3">
                <div className="rounded-xl bg-zinc-950 border border-white/5 px-4 py-2 min-w-[100px]">
                  <p className="text-[10px] uppercase text-zinc-500">Total</p>
                  <p className="font-mono font-bold text-lg">
                    {crawl?.totalEntries ?? crawl?.entries ?? "—"}
                  </p>
                </div>
                {Object.entries(crawl?.cacheByType || {}).map(([k, v]) => (
                  <div
                    key={k}
                    className="rounded-xl bg-zinc-950 border border-white/5 px-4 py-2 min-w-[90px]"
                  >
                    <p className="text-[10px] uppercase text-zinc-500">{k}</p>
                    <p className="font-mono font-bold text-lg">{String(v)}</p>
                  </div>
                ))}
              </div>
            </div>

            
            <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4 space-y-3 mb-4">
              <p className="text-sm font-semibold text-zinc-200">Resolve / crawl provider</p>
              <p className="text-xs text-zinc-500">
                Pick which backend to call — not a random fetch. Movies: VideoDownloader · Nkiri · NetNaija · FZ (new). Series: tvseries.in · FZ · VideoDownloader.
              </p>
              <div className="grid sm:grid-cols-2 gap-3">
                <label className="block text-xs text-zinc-400">
                  Movies
                  <select
                    value={movieProvider}
                    onChange={(e) => setMovieProvider(e.target.value)}
                    className="mt-1 w-full rounded-lg bg-zinc-950 border border-white/10 px-3 py-2 text-sm text-white"
                  >
                    {MOVIE_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}{p.live ? "" : " (soon)"}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs text-zinc-400">
                  Series
                  <select
                    value={seriesProvider}
                    onChange={(e) => setSeriesProvider(e.target.value)}
                    className="mt-1 w-full rounded-lg bg-zinc-950 border border-white/10 px-3 py-2 text-sm text-white"
                  >
                    {SERIES_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}{p.live ? "" : " (soon)"}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>

            <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4 space-y-3 mb-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-zinc-200">Fail log — move to another endpoint</p>
                <button
                  type="button"
                  className="text-xs text-zinc-500 hover:text-white"
                  onClick={async () => {
                    setFailLog([]);
                  }}
                >
                  Clear
                </button>
              </div>
              {failLog.length === 0 ? (
                <p className="text-xs text-zinc-500">No open jobs. Failures land in Mongo; → provider queues that job for the matching VPS to pull.</p>
              ) : (
                <ul className="space-y-2 max-h-64 overflow-y-auto">
                  {failLog.slice(0, 50).map((item) => (
                    <li
                      key={item.id}
                      className="rounded-xl border border-white/5 bg-black/40 p-3 text-xs space-y-2"
                    >
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-zinc-200 truncate">{item.title}</span>
                        <span className="text-zinc-500 shrink-0">{item.kind}</span>
                      </div>
                      <p className="text-red-400/90 font-mono truncate">{item.provider}: {item.error}</p>
                      <div className="flex flex-wrap gap-1">
                        {(item.kind === "movie" ? MOVIE_PROVIDERS : SERIES_PROVIDERS).map((pr) => (
                          <button
                            key={pr.id}
                            type="button"
                            disabled={busy || pr.id === item.provider}
                            className="rounded-lg border border-white/10 px-2 py-1 text-[10px] hover:bg-white/5 disabled:opacity-30"
                            onClick={async () => {
                              setBusy(true);
                              setErr(null as any);
                              try {
                                await api(`/api/admin/fail-jobs/${item.id}/requeue`, {
                                  method: "POST",
                                  body: JSON.stringify({ provider: pr.id }),
                                });
                                setFailLog((prev) =>
                                  prev.map((x) =>
                                    x.id === item.id
                                      ? {
                                          ...x,
                                          provider: pr.id,
                                          error: "queued for VPS",
                                          at: new Date().toISOString(),
                                        }
                                      : x
                                  )
                                );
                              } catch (e: any) {
                                setErr(e?.message || "requeue failed");
                              } finally {
                                setBusy(false);
                              }
                            }}
                          >
                            → {pr.id}
                          </button>
                        ))}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
<div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(
                [
                  ["movie", "Movies"],
                  ["tv", "Series"],
                  ["anime", "Anime"],
                ] as const
              ).map(([key, label]) => {
                const ep = crawl?.endpoints?.[key];
                const ec = ep?.crawler;
                const run = !!(ep?.running || ec?.running || ec?.isCrawling);
                const hasUrl = !!ep?.routedTo;
                const down = !!(ep?.error && hasUrl);
                const badgeCls = run
                  ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40"
                  : !hasUrl
                    ? "bg-red-500/20 text-red-400 border-red-500/40"
                    : down
                      ? "bg-orange-500/20 text-orange-300 border-orange-500/40"
                      : "bg-amber-500/20 text-amber-300 border-amber-500/40";
                const badgeLabel = run
                  ? "RUNNING"
                  : !hasUrl
                    ? "NO URL"
                    : down
                      ? "DOWN"
                      : "READY";
                const cardBorder = run
                  ? "border-emerald-500/40"
                  : !hasUrl
                    ? "border-red-500/30"
                    : "border-amber-500/25";

                return (
                  <div
                    key={key}
                    className={`rounded-2xl border ${cardBorder} bg-zinc-900/60 p-4 flex flex-col gap-3`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-semibold">{label}</p>
                        <p
                          className="text-[10px] font-mono text-zinc-500 truncate"
                          title={ep?.routedTo || ep?.error || ""}
                        >
                          {ep?.routedTo || ep?.error || "—"}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 text-[10px] font-bold uppercase tracking-wide px-2 py-1 rounded-full border ${badgeCls}`}
                      >
                        {badgeLabel}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-center text-xs">
                      <div className="rounded-lg bg-black/30 px-2 py-1.5">
                        <p className="text-zinc-500 text-[9px]">Page</p>
                        <p className="font-mono font-semibold">
                          {ec?.page != null
                            ? `${ec.page}/${ec.maxPages ?? "?"}`
                            : "—"}
                        </p>
                      </div>
                      <div className="rounded-lg bg-black/30 px-2 py-1.5">
                        <p className="text-zinc-500 text-[9px]">Entries</p>
                        <p className="font-mono font-semibold">{ep?.entries ?? 0}</p>
                      </div>
                      <div className="rounded-lg bg-black/30 px-2 py-1.5">
                        <p className="text-zinc-500 text-[9px]">Saved</p>
                        <p className="font-mono">{ec?.saved ?? 0}</p>
                      </div>
                      <div className="rounded-lg bg-black/30 px-2 py-1.5">
                        <p className="text-zinc-500 text-[9px]">Fail</p>
                        <p className="font-mono">{ec?.failed ?? 0}</p>
                      </div>
                    </div>

                    {ec?.lastTitle ? (
                      <p className="text-[11px] text-zinc-400 truncate">
                        Last: {ec.lastTitle}
                      </p>
                    ) : null}



                    {key === "movie" ? (
                      <div className="space-y-1">
                        <label className="text-[10px] text-zinc-500 uppercase">
                          Movie catalog
                        </label>
                        <select
                          value={movieCatalog}
                          onChange={(e) =>
                            setMovieCatalog(
                              e.target.value as
                                | "hollywood"
                                | "animation"
                                | "nollywood"
                                | "korean"
                                | "all"
                            )
                          }
                          className="w-full rounded-lg bg-zinc-950 border border-violet-500/40 px-3 py-2 text-sm text-white"
                        >
                          <option value="hollywood">Hollywood / Western</option>
                          <option value="animation">Animation</option>
                          <option value="nollywood">Nollywood (NG)</option>
                          <option value="korean">Korean movies</option>
                          <option value="all">Mixed popular</option>
                        </select>
                      </div>
                    ) : null}

                    {key === "tv" ? (
                      <div className="space-y-1">
                        <label className="text-[10px] text-zinc-500 uppercase">
                          Series catalog
                        </label>
                        <select
                          value={seriesCatalog}
                          onChange={(e) =>
                            setSeriesCatalog(
                              e.target.value as "us" | "kr" | "cn" | "jp" | "all"
                            )
                          }
                          className="w-full rounded-lg bg-zinc-950 border border-violet-500/40 px-3 py-2 text-sm text-white"
                        >
                          <option value="us">American / Western</option>
                          <option value="kr">K-Drama (NKIRI + TMDB KR)</option>
                          <option value="cn">C-Drama (TMDB CN)</option>
                          <option value="jp">J-Drama / Japanese TV</option>
                          <option value="all">Mixed (no country filter)</option>
                        </select>
                        <p className="text-[10px] text-zinc-500">
                          K-Drama uses strict NKIRI match. Pick catalog before Start Series.
                        </p>
                      </div>
                    ) : null}

                    <div className="mt-auto space-y-2 pt-1">
                      <label className="text-[10px] text-zinc-500 uppercase">
                        Start from page
                      </label>
                      <input
                        type="text"
                        inputMode="numeric"
                        value={startPages[key]}
                        onChange={(e) => {
                          const v = e.target.value.replace(/[^\d]/g, "");
                          setStartPages((s) => ({ ...s, [key]: v }));
                        }}
                        placeholder="e.g. 200"
                        className="w-full rounded-lg bg-zinc-950 border border-violet-500/40 px-3 py-2 text-sm text-violet-100 font-mono"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startCrawl(key)}
                        className="w-full flex items-center justify-center gap-2 rounded-xl bg-violet-600 disabled:opacity-40 hover:bg-violet-500 py-2.5 text-sm font-semibold"
                      >
                        <Play className="w-4 h-4" /> Start {label}
                      </button>
                    </div>

                    {ec?.logs && ec.logs.length > 0 ? (
                      <pre className="text-[10px] text-emerald-400/80 max-h-28 overflow-auto font-mono whitespace-pre-wrap bg-black/50 rounded-lg p-2">
                        {ec.logs.slice(-8).join("\n")}
                      </pre>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {tab === "announcements" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-zinc-900/50 p-4 space-y-3">
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Title"
                className="w-full rounded-lg bg-zinc-950 border border-white/10 px-3 py-2 text-sm"
              />
              <textarea
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Message"
                rows={3}
                className="w-full rounded-lg bg-zinc-950 border border-white/10 px-3 py-2 text-sm"
              />
              <div className="flex flex-wrap gap-2">
                <select
                  value={level}
                  onChange={(e) => setLevel(e.target.value)}
                  className="rounded-lg bg-zinc-950 border border-white/10 px-2 py-2 text-sm"
                >
                  <option value="info">info</option>
                  <option value="warn">warn</option>
                  <option value="success">success</option>
                </select>
                <select
                  value={placement}
                  onChange={(e) =>
                    setPlacement(e.target.value as "center" | "top")
                  }
                  className="rounded-lg bg-zinc-950 border border-white/10 px-2 py-2 text-sm"
                >
                  <option value="center">center</option>
                  <option value="top">top</option>
                </select>
                <button
                  type="button"
                  disabled={busy || !title.trim()}
                  onClick={createAnn}
                  className="rounded-xl bg-violet-600 disabled:opacity-40 px-4 py-2 text-sm font-semibold"
                >
                  Publish
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {anns.map((a) => (
                <div
                  key={a.id}
                  className="rounded-xl border border-white/10 bg-zinc-900/40 p-4"
                >
                  <div className="flex justify-between gap-2">
                    <div>
                      <p className="font-semibold text-sm">{a.title}</p>
                      <p className="text-xs text-zinc-400 mt-1 whitespace-pre-wrap">
                        {a.body}
                      </p>
                    </div>
                    <div className="flex flex-col gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleAnn(a.id, !a.active)}
                        className="text-xs text-zinc-400"
                      >
                        {a.active ? "Disable" : "Enable"}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteAnn(a.id)}
                        className="text-xs text-red-400 flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" /> Delete
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "users" && (
          <div className="space-y-3">
            <p className="text-zinc-500 text-sm">{users.length} users loaded</p>
            {users.map((u) => (
              <div
                key={u.id}
                className="rounded-xl border border-white/10 bg-zinc-900/40 p-4"
              >
                <div className="flex items-center gap-3">
                  <img
                    src={u.imageUrl}
                    alt=""
                    className="w-10 h-10 rounded-full bg-zinc-800"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold truncate flex items-center gap-2">
                      <span className="truncate">
                        {[u.firstName, u.lastName].filter(Boolean).join(" ") ||
                          "User"}
                      </span>
                      {u.badge ? (
                        <span className="shrink-0 text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-violet-600 text-white">
                          {u.label || u.badge}
                        </span>
                      ) : null}
                    </p>
                    <p className="text-zinc-500 text-xs truncate">{u.email}</p>
                    <p className="text-zinc-600 text-[10px] font-mono">{u.id}</p>
                  </div>
                  {u.banned ? (
                    <button
                      type="button"
                      onClick={() => banUser(u.id, false)}
                      className="flex items-center gap-1 text-xs text-emerald-400"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" /> Unban
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => banUser(u.id, true)}
                      className="flex items-center gap-1 text-xs text-red-400"
                    >
                      <Ban className="w-3.5 h-3.5" /> Ban
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1 mt-2">
                  {BADGE_PRESETS.map((p) => (
                    <button
                      key={p.badge || "clear"}
                      type="button"
                      onClick={() => setBadge(u.id, p.badge, p.label)}
                      className={
                        "text-[10px] font-bold px-2 py-1 rounded-md border " +
                        ((u.badge || "") === (p.badge || "")
                          ? "border-violet-500 bg-violet-600 text-white"
                          : "border-white/10 bg-zinc-800 text-zinc-200 hover:bg-violet-600/40")
                      }
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {tab === "support" && (
          <div className="space-y-3">
            <p className="text-sm text-zinc-400">Support tickets — reply and lock when done.</p>
            <AdminSupport />
          </div>
        )}
      
      {providerModal && (
        <div className="fixed inset-0 z-[80] flex items-end sm:items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-white/10 bg-zinc-950 p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <p className="font-semibold text-white">
                Select endpoint — {providerModal === "movie" ? "Movies" : "Series"}
              </p>
              <button
                type="button"
                className="text-zinc-500 text-sm"
                onClick={() => setProviderModal(null)}
              >
                Close
              </button>
            </div>
            <p className="text-xs text-zinc-500">
              Same style as quality picker. Pick one source, then Start.
            </p>
            <div className="grid grid-cols-1 gap-2">
              {(providerModal === "movie" ? MOVIE_PROVIDERS : SERIES_PROVIDERS).map((pr) => {
                const selected =
                  providerModal === "movie"
                    ? movieProvider === pr.id
                    : seriesProvider === pr.id;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() =>
                      providerModal === "movie"
                        ? setMovieProvider(pr.id)
                        : setSeriesProvider(pr.id)
                    }
                    className={`rounded-xl border px-4 py-3 text-left transition ${
                      selected
                        ? "border-primary bg-primary/15 text-white"
                        : "border-white/10 bg-zinc-900 text-zinc-300"
                    }`}
                  >
                    <div className="font-semibold text-sm">{pr.label}</div>
                    <div className="text-[10px] text-zinc-500">{pr.id}</div>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                const kind = providerModal;
                setProviderModal(null);
                void startCrawl(kind === "series" ? "tv" : "movie");
              }}
              className="w-full rounded-full bg-primary hover:bg-primary/90 py-3 text-sm font-bold text-white"
            >
              Start
            </button>
          </div>
        </div>
      )}

</div>
    </div>
  );
}
