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
  HardDrive,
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
  badge?: string | null;
  label?: string | null;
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

const MOVIE_PROVIDERS = [
  { id: "all", label: "All endpoints (chain)", live: true },
  { id: "aoneroom", label: "VideoDownloader", live: true },
  { id: "nkiri", label: "Nkiri", live: true },
  { id: "netnaija", label: "NetNaija", live: true },
  { id: "fz", label: "FZ (landing)", live: true },
] as const;

const SERIES_PROVIDERS = [
  { id: "all", label: "All endpoints (chain)", live: true },
  { id: "tvseries", label: "tvseries.in", live: true },
  { id: "fz", label: "FZ (series)", live: true },
  { id: "aoneroom", label: "VideoDownloader", live: true },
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

const neon = {
  page: "min-h-screen bg-[#050510] text-white relative overflow-x-hidden",
  glow: "pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(168,85,247,0.12),_transparent_55%),radial-gradient(ellipse_at_bottom_right,_rgba(34,211,238,0.08),_transparent_50%)]",
  card: "rounded-2xl border border-cyan-500/20 bg-zinc-950/80 backdrop-blur-sm shadow-[0_0_24px_rgba(34,211,238,0.06)]",
  cardHot: "rounded-2xl border border-fuchsia-500/30 bg-zinc-950/80 shadow-[0_0_28px_rgba(217,70,239,0.12)]",
  input:
    "w-full rounded-xl bg-black/60 border border-cyan-500/25 px-3 py-2 text-sm text-cyan-50 placeholder:text-zinc-600 focus:outline-none focus:border-fuchsia-400/60 focus:ring-1 focus:ring-fuchsia-500/40",
  btn:
    "rounded-xl bg-gradient-to-r from-fuchsia-600 to-violet-600 hover:from-fuchsia-500 hover:to-violet-500 disabled:opacity-40 px-4 py-2.5 text-sm font-bold text-white shadow-[0_0_20px_rgba(217,70,239,0.35)]",
  btnGhost:
    "rounded-xl border border-cyan-500/30 bg-cyan-500/5 hover:bg-cyan-500/15 px-3 py-2 text-xs font-semibold text-cyan-300",
  btnDanger:
    "rounded-xl border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 px-3 py-2 text-xs font-semibold text-red-300",
  tabOn:
    "flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold bg-fuchsia-600/20 text-fuchsia-200 border border-fuchsia-500/40 shadow-[0_0_12px_rgba(217,70,239,0.25)]",
  tabOff:
    "flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-semibold text-zinc-400 border border-transparent hover:border-cyan-500/20 hover:text-cyan-200",
};

export function Admin() {
  const { isLoaded, isSignedIn, userId, getToken } = useAuth();
  const [tab, setTab] = useState<"crawler" | "mongodb" | "announcements" | "users" | "support" | "theme">("crawler");
  const [me, setMe] = useState<{ userId: string | null; isAdmin: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);
  const [anns, setAnns] = useState<Ann[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [level, setLevel] = useState("info");
  const [placement, setPlacement] = useState<"center" | "top">("center");
  const [crawl, setCrawl] = useState<CrawlerStatus | null>(null);
  const [themeCfg, setThemeCfg] = useState<{
    id: string;
    enabled: boolean;
    intensity: string;
    label?: string;
  }>({ id: "off", enabled: false, intensity: "med" });

  const [mongoStatus, setMongoStatus] = useState<{
    ok?: boolean;
    configured?: boolean;
    counts?: Record<string, number>;
    error?: string | null;
    db?: string;
  } | null>(null);
  const [pages, setPages] = useState("3");
  const [startPages, setStartPages] = useState({ movie: "", tv: "", anime: "" });
  const [seriesCatalog, setSeriesCatalog] = useState<"us" | "kr" | "cn" | "jp" | "all">("us");
  const [movieProvider, setMovieProvider] = useState<string>("aoneroom");
  const [seriesProvider, setSeriesProvider] = useState<string>("tvseries");
  const [providerModal, setProviderModal] = useState<"movie" | "series" | null>(null);
  const [failLog, setFailLog] = useState<FailLogItem[]>([]);
  const [movieCatalog, setMovieCatalog] = useState<"hollywood" | "animation" | "nollywood" | "korean" | "all">("hollywood");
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
    if (!isLoaded || !isSignedIn) return;
    try {
      const d = await api("/api/admin/me");
      setMe(d);
    } catch (e: any) {
      setMe({ userId: userId || null, isAdmin: false });
      setErr(e?.message || "Auth check failed");
    }
  }, [api, isLoaded, isSignedIn, userId]);

  const loadCrawl = useCallback(async () => {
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
      } catch {
        /* optional */
      }
      const d = await api("/api/admin/crawler/status");
      setCrawl(d);
      try {
        const m = await api("/api/admin/mongo-status");
        setMongoStatus(m);
      } catch {
        /* optional */
      }
    } catch (e: any) {
      setErr(e?.message || "Status failed");
    }
  }, [api]);

  const loadAnns = useCallback(async () => {
    try {
      const d = await api("/api/admin/announcements");
      setAnns(d?.announcements || d || []);
    } catch (e: any) {
      setErr(e?.message || "Announcements failed");
    }
  }, [api]);

  const loadTheme = useCallback(async () => {
    try {
      const d = await api("/api/admin/theme");
      setThemeCfg({
        id: d?.id || "off",
        enabled: !!d?.enabled,
        intensity: d?.intensity === "low" ? "low" : "med",
        label: d?.label,
      });
    } catch (e: any) {
      setErr(e?.message || "Theme load failed");
    }
  }, [api]);

  const loadUsers = useCallback(async () => {
    try {
      const d = await api("/api/admin/users");
      setUsers(d?.users || d || []);
    } catch (e: any) {
      setErr(e?.message || "Users failed");
    }
  }, [api]);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  useEffect(() => {
    if (!me?.isAdmin) return;
    if (tab === "crawler" || tab === "mongodb") void loadCrawl();
    if (tab === "announcements") void loadAnns();
    if (tab === "users") void loadUsers();
    if (tab === "theme") void loadTheme();
  }, [me, tab, loadCrawl, loadAnns, loadUsers]);

  useEffect(() => {
    if (tab !== "crawler" || !me?.isAdmin) return;
    const id = setInterval(() => void loadCrawl(), 8000);
    return () => clearInterval(id);
  }, [tab, me, loadCrawl]);

  // Lock background scroll while endpoint modal is open (avoids dock + scroll fight)
  useEffect(() => {
    if (!providerModal) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [providerModal]);

  function parseStartPage(raw: string): number {
    const n = parseInt(String(raw || "").trim(), 10);
    if (!Number.isFinite(n) || n < 1) return 1;
    return n;
  }

  async function startCrawl(type: string) {
    setBusy(true);
    setErr(null);
    setOkMsg(null);
    try {
      const t0 = type === "series" ? "tv" : type;
      const key = t0 as "movie" | "tv" | "anime";
      await api("/api/admin/crawler/start", {
        method: "POST",
        body: JSON.stringify({
          type: t0,
          pages: Math.max(1, parseInt(String(pages).trim(), 10) || 3),
          startPage: parseStartPage(startPages[key] || ""),
          catalog: t0 === "tv" ? seriesCatalog : t0 === "movie" ? movieCatalog : undefined,
          originCountry:
            t0 === "tv"
              ? { us: "US", kr: "KR", cn: "CN", jp: "JP", all: "" }[seriesCatalog]
              : t0 === "movie"
                ? { hollywood: "", animation: "", nollywood: "NG", korean: "KR", all: "" }[movieCatalog]
                : undefined,
          provider: t0 === "movie" ? movieProvider : t0 === "tv" ? seriesProvider : undefined,
          source: t0 === "tv" && seriesCatalog === "kr" ? "nkiri" : undefined,
        }),
      });
      setOkMsg(`Crawl started · ${t0} · provider ${t0 === "movie" ? movieProvider : seriesProvider}`);
      await loadCrawl();
    } catch (e: any) {
      setErr(e?.message || "Start failed");
    } finally {
      setBusy(false);
    }
  }

  async function stopCrawl(type?: string) {
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/crawler/stop", {
        method: "POST",
        body: JSON.stringify(type ? { type: type === "series" ? "tv" : type } : {}),
      });
      setOkMsg("Stop sent");
      await loadCrawl();
    } catch (e: any) {
      setErr(e?.message || "Stop failed");
    } finally {
      setBusy(false);
    }
  }

  async function migrateLocal(kind: "movie" | "series") {
    setBusy(true);
    setErr(null);
    setOkMsg(null);
    try {
      // Prefer API-proxied if exists; else hit status-routed VPS via admin helper
      const d = await api("/api/admin/crawler/migrate-local", {
        method: "POST",
        body: JSON.stringify({ type: kind === "series" ? "tv" : kind }),
      });
      const count = d?.count ?? d?.data?.count;
      setOkMsg(
        d?.ok !== false
          ? `Migrate ${kind} OK${count != null ? ` · ${count} entries` : ""} → ${d?.routedTo || "VPS"}`
          : d?.error || "Migrate finished with errors"
      );
    } catch (e: any) {
      const msg = String(e?.message || "");
      try {
        const st = await api("/api/admin/crawler/status");
        const ep = st?.endpoints?.[kind === "series" ? "tv" : "movie"];
        const base = ep?.routedTo;
        if (base && /timeout|aborted|504|502/i.test(msg)) {
          setOkMsg(
            `Migrate still running on VPS (request timed out). Check ${base} logs — or open ${base}/admin/mongo-migrate-local?secret=YOUR_SECRET`
          );
        } else if (base) {
          setErr(`Migrate failed: ${msg}. Manual: ${base}/admin/mongo-migrate-local?secret=YOUR_SECRET`);
        } else {
          setErr(msg || "Migrate failed");
        }
      } catch {
        setErr(msg || "Migrate failed — deploy adminRoutes migrate-local");
      }
    } finally {
      setBusy(false);
    }
  }

  async function purgeOldFzMongo() {
    setBusy(true);
    setErr(null);
    try {
      // secret is on server env — admin route with clerk preferred; try public if configured
      const d = await api("/api/admin/mongo-purge-old-fz", { method: "POST" });
      setOkMsg(`Mongo old FZ purged · movies ${d?.movies ?? "?"} · series ${d?.series ?? "?"}`);
    } catch (e: any) {
      setErr(e?.message || "Purge failed");
    } finally {
      setBusy(false);
    }
  }

  async function createAnn() {
    setBusy(true);
    try {
      await api("/api/admin/announcements", {
        method: "POST",
        body: JSON.stringify({ title, body, level, placement, active: true }),
      });
      setTitle("");
      setBody("");
      await loadAnns();
      setOkMsg("Announcement published");
    } catch (e: any) {
      setErr(e?.message);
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
      setUsers((prev) =>
        (prev || []).map((u) =>
          u.id === id ? { ...u, badge: badge || null, label: badge ? label : null } : u
        )
      );
      await api(`/api/admin/users/${id}/badge`, {
        method: "POST",
        body: JSON.stringify({ badge, label }),
      });
      await loadUsers();
    } catch (e: any) {
      setErr(e.message || "Badge failed");
      await loadUsers();
    }
  }

  if (!isLoaded) {
    return (
      <div className={neon.page + " flex items-center justify-center p-6"}>
        <div className={neon.glow} />
        <p className="text-cyan-400/80 text-sm animate-pulse font-mono">loading session…</p>
      </div>
    );
  }

  if (!isSignedIn) {
    const next = encodeURIComponent("/admin");
    return (
      <div className={neon.page + " flex flex-col items-center justify-center p-6 gap-4"}>
        <div className={neon.glow} />
        <p className="text-fuchsia-300 font-bold tracking-widest text-sm">ADMIN ACCESS</p>
        <a href={`/sign-in?redirect_url=${next}`} className={neon.btn}>
          Sign in
        </a>
      </div>
    );
  }

  if (me && !me.isAdmin) {
    return (
      <div className={neon.page + " flex flex-col items-center justify-center p-6 gap-2 text-center"}>
        <div className={neon.glow} />
        <p className="text-red-400 font-bold">Admin only</p>
        <p className="text-zinc-500 text-xs font-mono break-all max-w-sm">{userId || me.userId}</p>
      </div>
    );
  }

  const tabs = [
    ["crawler", "Crawler", Bot],
    ["mongodb", "Mongo", Database],
    ["announcements", "Announce", Megaphone],
    ["users", "Users", Users],
    ["support", "Support", MessageSquare],
    ["theme", "Theme", Megaphone],
  ] as const;

  return (
    <div className={neon.page}>
      <div className={neon.glow} />
      <div className="relative z-10 max-w-5xl mx-auto px-4 py-6 space-y-5">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-cyan-500/20 pb-4">
          <div>
            <h1 className="text-xl font-black tracking-[0.2em] bg-gradient-to-r from-cyan-300 via-fuchsia-400 to-violet-400 bg-clip-text text-transparent">
              MOVIENET // ADMIN
            </h1>
          </div>
          <button
            type="button"
            onClick={() => void loadCrawl()}
            className={neon.btnGhost + " inline-flex items-center gap-1.5"}
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </header>

        {/* Tabs */}
        <nav className="flex flex-wrap gap-2">
          {tabs.map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={tab === id ? neon.tabOn : neon.tabOff}
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </button>
          ))}
        </nav>

        {err ? (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300 font-mono">
            {err}
            <button type="button" className="ml-2 underline" onClick={() => setErr(null)}>
              dismiss
            </button>
          </div>
        ) : null}
        {okMsg ? (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300 font-mono">
            {okMsg}
            <button type="button" className="ml-2 underline" onClick={() => setOkMsg(null)}>
              dismiss
            </button>
          </div>
        ) : null}

        {/* ── CRAWLER ── */}
        {tab === "crawler" && (
          <div className="space-y-4">
            <div className={neon.card + " p-4 flex flex-wrap items-center gap-3"}>
              <label className="text-[10px] text-cyan-500/80 uppercase tracking-wider">
                Pages
                <input
                  type="text"
                  inputMode="numeric"
                  value={pages}
                  onChange={(e) => setPages(e.target.value.replace(/[^\d]/g, ""))}
                  placeholder="3"
                  className={neon.input + " mt-1 w-24 font-mono"}
                />
              </label>
              <button type="button" disabled={busy} onClick={() => void stopCrawl()} className={neon.btnDanger}>
                <span className="inline-flex items-center gap-1">
                  <Square className="w-3 h-3" /> Stop all
                </span>
              </button>
              <p className="text-[10px] text-zinc-500 flex-1">
                Use <span className="text-fuchsia-400">Next</span> on a card → pick endpoint → Start crawl
              </p>
            </div>

            <div className="grid md:grid-cols-2 gap-4">
              {(
                [
                  ["movie", "Movies"],
                  ["tv", "Series"],
                ] as const
              ).map(([key, label]) => {
                const ep = crawl?.endpoints?.[key];
                const ec = ep?.crawler;
                const run = !!(ep?.running || ec?.running || ec?.isCrawling);
                const hasUrl = !!ep?.routedTo;
                const badge = run
                  ? "bg-emerald-500/20 text-emerald-300 border-emerald-400/50 shadow-[0_0_12px_rgba(52,211,153,0.35)]"
                  : !hasUrl
                    ? "bg-red-500/20 text-red-300 border-red-500/40"
                    : "bg-amber-500/15 text-amber-200 border-amber-500/40";
                const badgeLabel = run ? "RUNNING" : !hasUrl ? "NO URL" : "READY";

                return (
                  <div key={key} className={(run ? neon.cardHot : neon.card) + " p-4 flex flex-col gap-3"}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-bold text-cyan-100 tracking-wide">{label}</h3>
                        <p className="text-[10px] text-zinc-500 font-mono truncate max-w-[200px]">
                          {ep?.routedTo || "not configured"}
                        </p>
                      </div>
                      <span className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${badge}`}>
                        {badgeLabel}
                      </span>
                    </div>

                    <div className="grid grid-cols-4 gap-1.5 text-center">
                      {[
                        ["Page", ec?.page != null ? `${ec.page}/${ec.maxPages ?? "?"}` : "—"],
                        ["Entries", String(ep?.entries ?? 0)],
                        ["Saved", String(ec?.saved ?? 0)],
                        ["Fail", String(ec?.failed ?? 0)],
                      ].map(([k, v]) => (
                        <div key={k} className="rounded-lg bg-black/40 border border-white/5 px-1 py-1.5">
                          <p className="text-[8px] text-zinc-500 uppercase">{k}</p>
                          <p className="text-xs font-mono font-semibold text-cyan-100">{v}</p>
                        </div>
                      ))}
                    </div>

                    {ec?.lastTitle ? (
                      <p className="text-[11px] text-zinc-400 truncate">Last: {ec.lastTitle}</p>
                    ) : null}

                    {key === "movie" ? (
                      <select
                        value={movieCatalog}
                        onChange={(e) => setMovieCatalog(e.target.value as any)}
                        className={neon.input}
                      >
                        <option value="hollywood">Hollywood / Western</option>
                        <option value="animation">Animation</option>
                        <option value="nollywood">Nollywood</option>
                        <option value="korean">Korean</option>
                        <option value="all">Mixed</option>
                      </select>
                    ) : (
                      <select
                        value={seriesCatalog}
                        onChange={(e) => setSeriesCatalog(e.target.value as any)}
                        className={neon.input}
                      >
                        <option value="us">American / Western</option>
                        <option value="kr">K-Drama</option>
                        <option value="cn">C-Drama</option>
                        <option value="jp">J-Drama</option>
                        <option value="all">Mixed</option>
                      </select>
                    )}

                    <input
                      type="text"
                      inputMode="numeric"
                      value={startPages[key]}
                      onChange={(e) => {
                        const v = e.target.value.replace(/[^\d]/g, "");
                        setStartPages((s) => ({ ...s, [key]: v }));
                      }}
                      placeholder="Start page (e.g. 200)"
                      className={neon.input + " font-mono"}
                    />

                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setProviderModal(key === "tv" ? "series" : "movie")
                        }
                        className={neon.btn + " flex-1 inline-flex items-center justify-center gap-2"}
                      >
                        Next
                      </button>
                      <button
                        type="button"
                        disabled={busy || !run}
                        onClick={() => void stopCrawl(key)}
                        className={neon.btnDanger}
                      >
                        Stop
                      </button>
                    </div>

                    <button
                      type="button"
                      disabled={busy || !hasUrl}
                      onClick={() => void migrateLocal(key === "tv" ? "series" : "movie")}
                      className={neon.btnGhost + " w-full inline-flex items-center justify-center gap-2"}
                    >
                      <HardDrive className="w-3.5 h-3.5" />
                      Migrate local cache → Mongo
                    </button>

                    {ec?.logs && ec.logs.length > 0 ? (
                      <pre className="text-[10px] text-emerald-400/80 max-h-28 overflow-auto font-mono whitespace-pre-wrap bg-black/50 rounded-xl p-2 border border-emerald-500/10">
                        {ec.logs.slice(-10).join("\n")}
                      </pre>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* Fail log */}
            <div className={neon.card + " p-4 space-y-3"}>
              <div className="flex items-center justify-between">
                <p className="text-sm font-bold text-fuchsia-200">Fail log</p>
                <button type="button" className="text-[10px] text-zinc-500" onClick={() => setFailLog([])}>
                  Clear view
                </button>
              </div>
              {failLog.length === 0 ? (
                <p className="text-xs text-zinc-500">No open jobs in Mongo.</p>
              ) : (
                <ul className="space-y-2 max-h-56 overflow-y-auto">
                  {failLog.slice(0, 40).map((item) => (
                    <li key={item.id} className="rounded-xl border border-white/5 bg-black/40 p-3 text-xs space-y-2">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-zinc-200 truncate">{item.title}</span>
                        <span className="text-zinc-500 shrink-0">{item.kind}</span>
                      </div>
                      <p className="text-red-400/90 font-mono truncate">
                        {item.provider}: {item.error}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {(item.kind === "movie" ? MOVIE_PROVIDERS : SERIES_PROVIDERS).map((pr) => (
                          <button
                            key={pr.id}
                            type="button"
                            disabled={busy || pr.id === item.provider}
                            className="rounded-lg border border-cyan-500/20 px-2 py-1 text-[10px] text-cyan-300 hover:bg-cyan-500/10 disabled:opacity-30"
                            onClick={async () => {
                              setBusy(true);
                              try {
                                await api(`/api/admin/fail-jobs/${item.id}/requeue`, {
                                  method: "POST",
                                  body: JSON.stringify({ provider: pr.id }),
                                });
                                setFailLog((prev) =>
                                  prev.map((x) =>
                                    x.id === item.id
                                      ? { ...x, provider: pr.id, error: "queued", at: new Date().toISOString() }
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
          </div>
        )}

        {/* ── MONGO ── */}
        {tab === "mongodb" && (
          <div className="space-y-4">
            <div className={neon.card + " p-5 space-y-4"}>
              <div className="flex items-center justify-between">
                <h2 className="font-bold text-cyan-100">MongoDB</h2>
                <span
                  className={`text-[10px] font-black px-2 py-0.5 rounded-full border ${
                    mongoStatus?.ok
                      ? "border-emerald-400/50 text-emerald-300 bg-emerald-500/15"
                      : "border-red-500/40 text-red-300 bg-red-500/10"
                  }`}
                >
                  {mongoStatus?.ok ? "CONNECTED" : "OFF / UNKNOWN"}
                </span>
              </div>
              <p className="text-xs text-zinc-500 font-mono">{mongoStatus?.db || "—"}</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {Object.entries(mongoStatus?.counts || {}).map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-black/40 border border-cyan-500/15 p-3 text-center">
                    <p className="text-[9px] text-zinc-500 uppercase">{k}</p>
                    <p className="text-lg font-mono font-bold text-cyan-200">{v as number}</p>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy} onClick={() => void migrateLocal("movie")} className={neon.btnGhost}>
                  Migrate movies VPS → Mongo
                </button>
                <button type="button" disabled={busy} onClick={() => void migrateLocal("series")} className={neon.btnGhost}>
                  Migrate series VPS → Mongo
                </button>
                <button type="button" disabled={busy} onClick={() => void purgeOldFzMongo()} className={neon.btnDanger}>
                  Purge old fzmovies.host
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ── ANNOUNCEMENTS ── */}
        {tab === "announcements" && (
          <div className="space-y-4">
            <div className={neon.card + " p-4 space-y-3"}>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" className={neon.input} />
              <textarea value={body} onChange={(e) => setBody(e.target.value)} placeholder="Message" rows={3} className={neon.input} />
              <div className="flex flex-wrap gap-2">
                <select value={level} onChange={(e) => setLevel(e.target.value)} className={neon.input + " w-auto"}>
                  <option value="info">info</option>
                  <option value="warn">warn</option>
                  <option value="success">success</option>
                </select>
                <select
                  value={placement}
                  onChange={(e) => setPlacement(e.target.value as "center" | "top")}
                  className={neon.input + " w-auto"}
                >
                  <option value="center">center</option>
                  <option value="top">top</option>
                </select>
                <button type="button" disabled={busy || !title.trim()} onClick={() => void createAnn()} className={neon.btn}>
                  Publish
                </button>
              </div>
            </div>
            <div className="space-y-2">
              {anns.map((a) => (
                <div key={a.id} className={neon.card + " p-4 flex flex-wrap items-start justify-between gap-2"}>
                  <div>
                    <p className="font-semibold text-sm text-cyan-100">{a.title}</p>
                    <p className="text-xs text-zinc-400 mt-1">{a.body}</p>
                    <p className="text-[10px] text-zinc-600 mt-1">
                      {a.level} · {a.placement || "center"} · {a.active ? "on" : "off"}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={neon.btnGhost} onClick={() => void toggleAnn(a.id, !a.active)}>
                      {a.active ? "Disable" : "Enable"}
                    </button>
                    <button type="button" className={neon.btnDanger} onClick={() => void deleteAnn(a.id)}>
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── USERS ── */}
        {tab === "users" && (
          <div className="space-y-2">
            {users.map((u) => (
              <div key={u.id} className={neon.card + " p-3 flex flex-wrap items-center gap-3"}>
                <img src={u.imageUrl} alt="" className="w-9 h-9 rounded-full border border-cyan-500/30" />
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold truncate">
                    {[u.firstName, u.lastName].filter(Boolean).join(" ") || "—"}
                    {u.label ? (
                      <span className="ml-2 text-[9px] px-1.5 py-0.5 rounded bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/30">
                        {u.label}
                      </span>
                    ) : null}
                  </p>
                  <p className="text-[10px] text-zinc-500 truncate">{u.email}</p>
                </div>
                <div className="flex flex-wrap gap-1">
                  {BADGE_PRESETS.map((b) => (
                    <button
                      key={b.badge || "clear"}
                      type="button"
                      className="text-[9px] px-1.5 py-0.5 rounded border border-white/10 hover:border-fuchsia-400/40"
                      onClick={() => void setBadge(u.id, b.badge, b.label)}
                    >
                      {b.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={neon.btnDanger}
                    onClick={() => void banUser(u.id, !u.banned)}
                  >
                    <Ban className="w-3 h-3" /> {u.banned ? "Unban" : "Ban"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}


        {/* ── THEME ── */}
        {tab === "theme" && (
          <div className="rounded-2xl border border-cyan-500/20 bg-zinc-950/80 p-5 space-y-5">
            <div>
              <h2 className="font-bold text-cyan-100 text-lg">Festival theme</h2>
              <p className="text-xs text-zinc-500 mt-1">
                UI only — snow roofs on posters, dock, ads and download buttons, plus aurora and falling crystals. No stream/proxy changes.
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {(
                [
                  { id: "off", label: "Off", desc: "No festival overlay", disabled: false },
                  { id: "christmas", label: "Christmas", desc: "Winterland snow + aurora", disabled: false },
                  { id: "eid", label: "Eid (soon)", desc: "Same package later", disabled: true },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={busy || opt.disabled}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      setErr(null);
                      try {
                        const d = await api("/api/admin/theme", {
                          method: "POST",
                          body: JSON.stringify({
                            id: opt.id,
                            enabled: opt.id !== "off",
                            intensity: themeCfg.intensity || "med",
                          }),
                        });
                        setThemeCfg({
                          id: d?.id || opt.id,
                          enabled: !!d?.enabled,
                          intensity: d?.intensity || "med",
                          label: d?.label,
                        });
                        setOkMsg(opt.id === "off" ? "Festival theme off" : `Theme · ${d?.label || opt.label}`);
                      } catch (e: any) {
                        setErr(e?.message || "Theme save failed");
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                  className={
                    (themeCfg.id === opt.id && (opt.id === "off" || themeCfg.enabled)
                      ? "border-cyan-400/50 bg-cyan-500/10 "
                      : "border-white/10 bg-zinc-900/60 ") +
                    "rounded-xl border p-4 text-left transition hover:border-cyan-500/30 disabled:opacity-40"
                  }
                >
                  <div className="font-semibold text-zinc-100">{opt.label}</div>
                  <div className="text-xs text-zinc-500 mt-1">{opt.desc}</div>
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs text-zinc-400">Snow intensity</span>
              {(["low", "med"] as const).map((lv) => (
                <button
                  key={lv}
                  type="button"
                  disabled={busy || themeCfg.id === "off"}
                  onClick={() => {
                    void (async () => {
                      setBusy(true);
                      try {
                        const d = await api("/api/admin/theme", {
                          method: "POST",
                          body: JSON.stringify({
                            id: themeCfg.id === "off" ? "christmas" : themeCfg.id,
                            enabled: true,
                            intensity: lv,
                          }),
                        });
                        setThemeCfg({
                          id: d?.id || "christmas",
                          enabled: !!d?.enabled,
                          intensity: lv,
                          label: d?.label,
                        });
                        setOkMsg(`Intensity · ${lv}`);
                      } catch (e: any) {
                        setErr(e?.message || "Failed");
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                  className={(themeCfg.intensity === lv ? neon.tabOn : neon.tabOff) + " text-xs px-3 py-1.5"}
                >
                  {lv}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-zinc-600">
              Active: <span className="text-zinc-300">{themeCfg.label || themeCfg.id}</span>
              {themeCfg.enabled ? " · site-wide after refresh" : ""}
            </p>
          </div>
        )}

        {/* ── SUPPORT ── */}

        {tab === "support" && (
          <div className={neon.card + " p-2"}>
            <AdminSupport />
          </div>
        )}
      </div>

      {/* Endpoint modal — same idea as Download quality picker */}
      {providerModal && (
        <div
          className="fixed inset-0 z-[200] flex items-center justify-center bg-black/85 p-4 pb-24 overscroll-none"
          style={{ touchAction: "none" }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setProviderModal(null);
          }}
        >
          <div
            className="w-full max-w-md max-h-[min(80vh,560px)] overflow-y-auto overscroll-contain rounded-2xl border border-fuchsia-500/30 bg-[#0a0a14] p-5 space-y-4 shadow-[0_0_40px_rgba(217,70,239,0.2)]"
            style={{ touchAction: "pan-y" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <p className="font-bold text-cyan-100 tracking-wide">
                Select endpoint — {providerModal === "movie" ? "Movies" : "Series"}
              </p>
              <button type="button" className="text-zinc-500 text-sm" onClick={() => setProviderModal(null)}>
                Close
              </button>
            </div>
            <p className="text-xs text-zinc-500">Chain on fail when you pick All.</p>
            <div className="grid grid-cols-1 gap-2">
              {(providerModal === "movie" ? MOVIE_PROVIDERS : SERIES_PROVIDERS).map((pr) => {
                const selected =
                  providerModal === "movie" ? movieProvider === pr.id : seriesProvider === pr.id;
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() =>
                      providerModal === "movie" ? setMovieProvider(pr.id) : setSeriesProvider(pr.id)
                    }
                    className={`rounded-xl border px-4 py-3 text-left transition ${
                      selected
                        ? "border-fuchsia-400 bg-fuchsia-500/15 text-white shadow-[0_0_16px_rgba(217,70,239,0.25)]"
                        : "border-white/10 bg-zinc-900/80 text-zinc-300"
                    }`}
                  >
                    <div className="font-semibold text-sm">{pr.label}</div>
                    <div className="text-[10px] text-zinc-500 font-mono">{pr.id}</div>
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
              className={neon.btn + " w-full py-3.5"}
            >
              Start crawl
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
