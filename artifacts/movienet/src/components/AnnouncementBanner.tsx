import { useEffect, useState } from "react";
import { Megaphone, X } from "lucide-react";

type Ann = {
  id: number;
  title: string;
  body: string;
  level?: string;
  placement?: string; // "top" | "center"
};

const DISMISS_KEY = "mn_ann_dismissed";

export function AnnouncementBanner() {
  const [items, setItems] = useState<Ann[]>([]);
  const [dismissed, setDismissed] = useState<number[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(DISMISS_KEY) || "[]");
    } catch {
      return [];
    }
  });

  async function load() {
    try {
      const r = await fetch("/api/announcements", { cache: "no-store" });
      const data = await r.json().catch(() => ({}));
      const list: Ann[] = Array.isArray(data)
        ? data
        : Array.isArray(data?.announcements)
          ? data.announcements
          : [];
      setItems(list.filter((a) => a && a.id != null));
    } catch {
      /* keep previous */
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  const visible = items.filter((a) => !dismissed.includes(a.id));
  if (!visible.length) return null;

  function dismiss(id: number) {
    const next = [...dismissed, id];
    setDismissed(next);
    try {
      sessionStorage.setItem(DISMISS_KEY, JSON.stringify(next));
    } catch {}
  }

  const topOnes = visible.filter((a) => (a.placement || "center") === "top").slice(0, 3);
  const centerOnes = visible.filter((a) => (a.placement || "center") !== "top").slice(0, 1);

  return (
    <>
      {/* TOP: fixed under header, full width */}
      {topOnes.length > 0 && (
        <div className="fixed top-16 left-0 right-0 z-40 pointer-events-none">
          <div className="container mx-auto max-w-3xl px-3 space-y-2 pointer-events-auto">
            {topOnes.map((a) => (
              <div
                key={a.id}
                className="relative flex gap-3 rounded-xl border border-amber-500/40 bg-zinc-950/95 backdrop-blur-md px-3 py-2.5 shadow-xl"
              >
                <div className="mt-0.5 rounded-lg bg-amber-500/15 p-2 text-amber-400 shrink-0">
                  <Megaphone className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1 pr-6">
                  <p className="text-sm font-semibold text-white">{a.title}</p>
                  <p className="text-xs text-zinc-300 mt-0.5 whitespace-pre-wrap">{a.body}</p>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss"
                  onClick={() => dismiss(a.id)}
                  className="absolute top-2 right-2 p-1 rounded-full text-zinc-400 hover:text-white hover:bg-white/10"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CENTER: modal overlay */}
      {centerOnes.map((a) => (
        <div
          key={a.id}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="relative w-full max-w-md rounded-2xl border border-amber-500/30 bg-zinc-950 px-5 py-6 shadow-2xl">
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismiss(a.id)}
              className="absolute top-3 right-3 p-1.5 rounded-full text-zinc-400 hover:text-white hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
            <div className="flex items-start gap-3">
              <div className="rounded-xl bg-amber-500/15 p-3 text-amber-400 shrink-0">
                <Megaphone className="w-5 h-5" />
              </div>
              <div className="min-w-0 pt-1">
                <p className="text-base font-semibold text-white">{a.title}</p>
                <p className="text-sm text-zinc-300 mt-2 whitespace-pre-wrap leading-relaxed">
                  {a.body}
                </p>
                <button
                  type="button"
                  onClick={() => dismiss(a.id)}
                  className="mt-4 w-full rounded-xl bg-primary text-white text-sm font-semibold py-2.5 hover:opacity-90"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>
        </div>
      ))}
    </>
  );
}
