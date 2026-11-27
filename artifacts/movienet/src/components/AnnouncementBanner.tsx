import { useEffect, useState } from "react";
import { Megaphone, X } from "lucide-react";

type Ann = { id: number; title: string; body: string; level?: string };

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
    // refresh while user stays on site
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

  return (
    <div className="w-full space-y-2 px-3 pt-2">
      {visible.slice(0, 3).map((a) => (
        <div
          key={a.id}
          className="relative flex gap-3 rounded-xl border border-amber-500/30 bg-zinc-900/95 px-3 py-2.5 shadow-lg"
        >
          <div className="mt-0.5 rounded-lg bg-amber-500/15 p-2 text-amber-400">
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
  );
}
