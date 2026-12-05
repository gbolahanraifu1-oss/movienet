import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/react";
import { Button } from "@/components/ui/button";

type Item = {
  contentId: string;
  contentType: string;
  title: string;
  posterUrl?: string | null;
  requestCount: number;
  lastRequested?: string;
};

export function AdminRequests() {
  const { getToken } = useAuth();
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setErr("");
    try {
      const token = await getToken?.();
      const r = await fetch("/api/admin/requests?status=open", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d?.error || "Failed to load");
      setItems(Array.isArray(d?.items) ? d.items : []);
    } catch (e: any) {
      setErr(e?.message || "Failed");
    } finally {
      setLoading(false);
    }
  }, [getToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const mark = async (item: Item, status: "fulfilled" | "closed") => {
    const token = await getToken?.();
    await fetch("/api/admin/requests", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        contentId: item.contentId,
        contentType: item.contentType,
        status,
      }),
    });
    void load();
  };

  if (loading) return <p className="text-sm text-zinc-400">Loading requests…</p>;
  if (err) return <p className="text-sm text-red-400">{err}</p>;
  if (!items.length) {
    return <p className="text-sm text-zinc-500">No open requests yet.</p>;
  }

  return (
    <div className="space-y-3">
      {items.map((it) => (
        <div
          key={`${it.contentType}:${it.contentId}`}
          className="flex items-center gap-3 rounded-xl border border-white/10 bg-white/5 p-3"
        >
          {it.posterUrl ? (
            <img
              src={it.posterUrl}
              alt=""
              className="w-12 h-16 object-cover rounded-md bg-zinc-900"
            />
          ) : (
            <div className="w-12 h-16 rounded-md bg-zinc-900" />
          )}
          <div className="flex-1 min-w-0">
            <p className="font-medium text-sm truncate">{it.title}</p>
            <p className="text-[11px] text-zinc-500 uppercase">
              {it.contentType} · {it.requestCount} request
              {it.requestCount === 1 ? "" : "s"}
            </p>
          </div>
          <div className="flex flex-col gap-1">
            <Button
              size="sm"
              variant="secondary"
              className="text-xs"
              onClick={() => void mark(it, "fulfilled")}
            >
              Done
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="text-xs text-zinc-500"
              onClick={() => void mark(it, "closed")}
            >
              Close
            </Button>
          </div>
        </div>
      ))}
    </div>
  );
}
