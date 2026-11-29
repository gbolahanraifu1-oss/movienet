import { useEffect, useState, useCallback } from "react";
import { useAuth, useUser, useClerk } from "@clerk/react";
import { Link, useLocation } from "wouter";
import {
  Bookmark,
  History,
  Bell,
  Settings,
  User,
  X,
  Trash2,
  ExternalLink,
  Shield,
} from "lucide-react";

type Tab = "menu" | "watchlist" | "recent" | "notifications" | "settings" | null;

type ListItem = {
  id?: number | string;
  contentId: string;
  contentType: string;
  title: string;
  posterUrl?: string | null;
};

type ReminderItem = {
  id: number;
  contentId: string;
  contentType: string;
  title: string;
  releaseDate?: string;
  released?: boolean;
  notified?: boolean;
};

const THEME_KEY = "mn_theme";
const RECENT_KEY = "mn_recent";
const REMINDERS_KEY = "mn_reminders";
const glass = "border border-white/10 shadow-2xl backdrop-blur-xl";
const glassPill = "rounded-2xl border border-white/10 bg-white/5";

function readRecent(): ListItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(raw) ? raw.slice(0, 40) : [];
  } catch {
    return [];
  }
}

function loadLocalReminders(): ReminderItem[] {
  try {
    const raw = JSON.parse(localStorage.getItem(REMINDERS_KEY) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .map((x: any, i: number) => ({
        id: Number(x.id) || -(i + 1),
        contentId: String(x.contentId || x.id || ""),
        contentType: String(x.contentType || x.type || "movie"),
        title: String(x.title || x.contentTitle || "Untitled"),
        releaseDate: x.releaseDate || x.release_date || undefined,
        released: !!(x.released || x.notified),
        notified: !!x.notified,
      }))
      .filter((x) => x.contentId);
  } catch {
    return [];
  }
}

function detailPath(type: string, id: string) {
  const t = (type || "movie").toLowerCase();
  if (t === "series" || t === "tv") return `/title/tv/${id}`;
  if (t === "anime") return `/title/anime/${id}`;
  return `/title/movie/${id}`;
}

function BadgePill({ badge, label }: { badge?: string | null; label?: string | null }) {
  if (!badge) return null;
  const styles: Record<string, string> = {
    ceo: "bg-gradient-to-r from-amber-500 to-orange-500 text-black",
    admin: "bg-violet-600 text-white",
    mod: "bg-sky-600 text-white",
    vip: "bg-fuchsia-600 text-white",
  };
  const cls = styles[badge] || "bg-zinc-600 text-white";
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-[10px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md ${cls}`}
    >
      <Shield className="w-2.5 h-2.5" />
      {label || badge}
    </span>
  );
}

export function UserDock() {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth() as any;
  const { openUserProfile } = useClerk();
  const { user } = useUser();
  const [loc] = useLocation();
  const [tab, setTab] = useState<Tab>(null);
  const [watchlist, setWatchlist] = useState<ListItem[]>([]);
  const [recent, setRecent] = useState<ListItem[]>(() => readRecent());
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [alertBadge, setAlertBadge] = useState(0);
  const [announcements, setAnnouncements] = useState<{ id: number; title: string; body: string }[]>(
    []
  );
  const [myBadge, setMyBadge] = useState<{ badge: string | null; label: string | null }>({
    badge: null,
    label: null,
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return (localStorage.getItem(THEME_KEY) as "dark" | "light") || "dark";
    } catch {
      return "dark";
    }
  });

  const authFetch = useCallback(
    async (url: string, init?: RequestInit) => {
      const token = await getToken?.();
      return fetch(url, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(init?.headers || {}),
        },
      });
    },
    [getToken]
  );

  const loadWatchlist = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const r = await authFetch("/api/watchlist");
      const d = await r.json().catch(() => ({}));
      setWatchlist(Array.isArray(d?.items) ? d.items : []);
    } catch {
      /* */
    }
  }, [authFetch, isSignedIn]);

  const loadReminders = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const r = await authFetch("/api/reminders");
      const d = await r.json().catch(() => ({}));
      const server: ReminderItem[] = Array.isArray(d?.items) ? d.items : [];
      const local = loadLocalReminders();
      // merge by contentId+type, prefer server rows
      const map = new Map<string, ReminderItem>();
      for (const x of local) map.set(`${x.contentType}:${x.contentId}`, x);
      for (const x of server) map.set(`${x.contentType}:${x.contentId}`, x);
      const merged = Array.from(map.values());
      setReminders(merged);
      setAlertBadge(
        Number(d?.badgeCount || 0) ||
          merged.filter((x) => x.released || x.notified).length
      );
    } catch {
      setReminders(loadLocalReminders());
    }
  }, [authFetch, isSignedIn]);

  useEffect(() => {
    const onUpd = () => {
      if (isSignedIn) loadReminders();
      else setReminders(loadLocalReminders());
    };
    window.addEventListener("mn:reminders-updated", onUpd);
    if (!isSignedIn) setReminders(loadLocalReminders());
    else loadReminders();
    return () => window.removeEventListener("mn:reminders-updated", onUpd);
  }, [isSignedIn, loadReminders]);


  const loadBadge = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const r = await authFetch("/api/me/badge");
      const d = await r.json().catch(() => ({}));
      setMyBadge({ badge: d?.badge || null, label: d?.label || null });
    } catch {
      /* */
    }
  }, [authFetch, isSignedIn]);

  useEffect(() => {
    try {
      localStorage.setItem(THEME_KEY, theme);
      const root = document.documentElement;
      root.classList.remove("light", "dark");
      root.classList.add(theme === "light" ? "light" : "dark");
      root.style.colorScheme = theme;
    } catch {}
  }, [theme]);

  useEffect(() => {
    if (!isSignedIn) return;
    loadWatchlist();
    loadReminders();
    loadBadge();
  }, [isSignedIn, loadWatchlist, loadReminders, loadBadge]);

  useEffect(() => {
    setRecent(readRecent());
  }, [loc]);

  useEffect(() => {
    if (tab === "watchlist") loadWatchlist();
    if (tab === "notifications") {
      loadReminders();
      fetch("/api/announcements", { cache: "no-store" })
        .then((r) => r.json())
        .then((data) => {
          const anns = Array.isArray(data)
            ? data
            : Array.isArray(data?.announcements)
              ? data.announcements
              : [];
          setAnnouncements(anns);
        })
        .catch(() => setAnnouncements([]));
    }
    if (tab === "menu") loadBadge();
  }, [tab, loadWatchlist, loadReminders, loadBadge]);

  async function removeFromList(item: ListItem) {
    try {
      await authFetch(
        `/api/watchlist/${encodeURIComponent(item.contentType)}/${encodeURIComponent(item.contentId)}`,
        { method: "DELETE" }
      );
      setWatchlist((w) =>
        w.filter(
          (x) => !(x.contentId === item.contentId && x.contentType === item.contentType)
        )
      );
    } catch {
      /* */
    }
  }

  async function removeReminder(id: number) {
    try {
      await authFetch(`/api/reminders/${id}`, { method: "DELETE" });
      setReminders((r) => r.filter((x) => x.id !== id));
      setAlertBadge((n) => Math.max(0, n - 1));
    } catch {
      /* */
    }
  }

  if (!isLoaded || !isSignedIn) return null;

  const nav = [
    { id: "watchlist" as const, Icon: Bookmark, label: "List" },
    { id: "recent" as const, Icon: History, label: "Recent" },
    { id: "notifications" as const, Icon: Bell, label: "Alerts", badge: alertBadge },
    { id: "settings" as const, Icon: Settings, label: "Settings" },
    { id: "menu" as const, Icon: User, label: "You" },
  ];

  return (
    <>
      <div className="fixed bottom-4 inset-x-0 z-50 flex justify-center pointer-events-none px-4">
        <nav
          className={"pointer-events-auto flex items-center gap-1 rounded-full px-2 py-1.5 max-w-sm w-full " + glass}
          style={{ background: "rgba(39, 39, 42, 0.92)" }}
        >
          {nav.map(({ id, Icon, label, badge }) => {
            const on = tab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTab(on ? null : id)}
                className={
                  "relative flex-1 flex flex-col items-center gap-0.5 rounded-full py-2.5 text-[10px] font-medium transition-all " +
                  (on
                    ? "bg-violet-600 text-white shadow-lg shadow-violet-900/40"
                    : "text-zinc-300 hover:text-white hover:bg-white/10")
                }
              >
                <Icon className="w-[18px] h-[18px]" strokeWidth={on ? 2.5 : 2} />
                {label}
                {!!badge && badge > 0 && (
                  <span className="absolute top-1 right-1/4 min-w-[14px] h-[14px] px-0.5 rounded-full bg-rose-500 text-[9px] font-bold flex items-center justify-center">
                    {badge > 9 ? "9+" : badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {tab && (
        <div className="fixed inset-0 z-[60] flex flex-col justify-end sm:justify-center">
          <button
            type="button"
            className="absolute inset-0 bg-black/60 backdrop-blur-sm"
            aria-label="Close"
            onClick={() => setTab(null)}
          />
          <div
            className={
              "relative mx-3 mb-24 sm:mb-0 sm:mx-auto sm:max-w-md w-auto rounded-3xl max-h-[70vh] overflow-y-auto p-5 " +
              glass
            }
            style={{ background: "rgba(24, 24, 27, 0.94)" }}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-white tracking-wide">
                {tab === "menu"
                  ? "Profile"
                  : tab === "watchlist"
                    ? "Watchlist"
                    : tab === "recent"
                      ? "Recent"
                      : tab === "notifications"
                        ? "Alerts"
                        : "Settings"}
              </h2>
              <button
                type="button"
                onClick={() => setTab(null)}
                className="rounded-full p-2 bg-zinc-700/80 border border-white/10 text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {tab === "menu" && (
              <div className="space-y-3">
                <div className={`flex items-center gap-3 p-3 ${glassPill}`}>
                  <img
                    src={user?.imageUrl}
                    alt=""
                    className="w-14 h-14 rounded-full border-2 border-white/20 object-cover"
                  />
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-semibold text-white truncate">
                        {user?.fullName || user?.username || "User"}
                      </p>
                      <BadgePill badge={myBadge.badge} label={myBadge.label} />
                    </div>
                    <p className="text-xs text-zinc-400 truncate">
                      {user?.primaryEmailAddress?.emailAddress}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openUserProfile?.()}
                  className={`w-full flex items-center justify-center gap-2 py-2.5 rounded-xl text-sm font-medium text-white bg-violet-600 hover:bg-violet-500`}
                >
                  Manage account
                </button>
                <button
                  type="button"
                  onClick={() => signOut?.()}
                  className="w-full py-2.5 rounded-xl text-sm text-zinc-300 border border-white/10 hover:bg-white/5"
                >
                  Sign out
                </button>
              </div>
            )}

            {(tab === "watchlist" || tab === "recent") && (
              <div className="space-y-2">
                {(tab === "watchlist" ? watchlist : recent).length === 0 && (
                  <p className="text-sm text-zinc-500 text-center py-8">
                    {tab === "watchlist"
                      ? "Nothing saved yet — use Add to list on any title."
                      : "No recent titles."}
                  </p>
                )}
                {(tab === "watchlist" ? watchlist : recent).map((item) => (
                  <div
                    key={`${item.contentType}-${item.contentId}`}
                    className={`flex items-center gap-3 p-2 ${glassPill}`}
                  >
                    {item.posterUrl ? (
                      <img
                        src={item.posterUrl}
                        alt=""
                        className="w-10 h-14 rounded object-cover bg-zinc-800"
                      />
                    ) : (
                      <div className="w-10 h-14 rounded bg-zinc-800" />
                    )}
                    <div className="min-w-0 flex-1">
                      <Link
                        href={detailPath(item.contentType, item.contentId)}
                        onClick={() => setTab(null)}
                        className="text-sm font-medium text-white hover:text-violet-300 truncate block"
                      >
                        {item.title}
                      </Link>
                      <p className="text-[10px] text-zinc-500 uppercase">{item.contentType}</p>
                    </div>
                    <Link
                      href={detailPath(item.contentType, item.contentId)}
                      onClick={() => setTab(null)}
                      className="p-2 rounded-full hover:bg-white/10 text-zinc-300"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </Link>
                    {tab === "watchlist" && (
                      <button
                        type="button"
                        title="Remove"
                        onClick={() => removeFromList(item)}
                        className="p-2 rounded-full hover:bg-rose-500/20 text-zinc-400 hover:text-rose-400"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {tab === "notifications" && (
              <div className="space-y-4">
                <div>
                  <p className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-2">
                    Site announcements
                  </p>
                  {announcements.length === 0 && (
                    <p className="text-sm text-zinc-500">No announcements right now.</p>
                  )}
                  {announcements.map((a) => (
                    <div key={a.id} className={`p-3 mb-2 ${glassPill}`}>
                      <p className="text-sm font-semibold text-white">{a.title}</p>
                      <p className="text-xs text-zinc-400 mt-1 whitespace-pre-wrap">{a.body}</p>
                    </div>
                  ))}
                </div>
                <div>
                  <p className="text-xs font-semibold text-zinc-400 uppercase tracking-wide mb-2">
                    Your reminders
                  </p>
                  {reminders.length === 0 && (
                    <p className="text-sm text-zinc-500">No reminders — use Remind Me on upcoming titles.</p>
                  )}
                  {reminders.map((r) => (
                    <div
                      key={r.id}
                      className={`flex items-start gap-2 p-3 mb-2 ${glassPill} ${
                        r.released ? "ring-1 ring-emerald-500/40" : ""
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <Link
                            href={detailPath(r.contentType, r.contentId)}
                            onClick={() => setTab(null)}
                            className="text-sm font-medium text-white hover:text-violet-300"
                          >
                            {r.title}
                          </Link>
                          {r.released && (
                            <span className="text-[10px] font-bold uppercase bg-emerald-500/20 text-emerald-400 px-1.5 py-0.5 rounded">
                              Out now
                            </span>
                          )}
                        </div>
                        {r.releaseDate && (
                          <p className="text-[11px] text-zinc-500 mt-0.5">
                            {r.released ? "Released" : "Expected"} {String(r.releaseDate).slice(0, 10)}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => removeReminder(r.id)}
                        className="p-1.5 text-zinc-500 hover:text-rose-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {tab === "settings" && (
              <div className="space-y-3">
                <div className={`flex items-center justify-between p-3 ${glassPill}`}>
                  <span className="text-sm text-zinc-200">Theme</span>
                  <button
                    type="button"
                    onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
                    className="text-xs font-medium px-3 py-1.5 rounded-full bg-zinc-700 text-white"
                  >
                    {theme === "dark" ? "Dark" : "Light"}
                  </button>
                </div>
                <Link
                  href="/contact"
                  onClick={() => setTab(null)}
                  className={`block text-center py-2.5 text-sm text-violet-300 ${glassPill}`}
                >
                  Contact / Support page
                </Link>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
