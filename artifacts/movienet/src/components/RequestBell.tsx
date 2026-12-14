import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@clerk/react";
import { Bell, BellRing, Loader2, Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

type Props = {
  contentId: string;
  contentType: string;
  title: string;
  posterUrl?: string | null;
  season?: string;
  episode?: string;
  className?: string;
  /** Called when live scrape found a link — parent can flip to Watch */
  onFound?: () => void;
};

function normType(t: string) {
  const x = String(t || "movie").toLowerCase();
  if (x === "tv" || x === "series") return "series";
  if (x === "anime") return "anime";
  return "movie";
}

export function RequestBell({
  contentId,
  contentType,
  title,
  posterUrl,
  season = "1",
  episode = "1",
  className,
  onFound,
}: Props) {
  const { isSignedIn, isLoaded, getToken } = useAuth();
  const { toast } = useToast();
  const type = normType(contentType);

  const [busy, setBusy] = useState(false);
  const [hydrating, setHydrating] = useState(true);
  const [done, setDone] = useState(false);
  const [found, setFound] = useState(false);
  const [count, setCount] = useState<number>(0);
  const [ring, setRing] = useState(false);

  // Load live count + whether this user already requested (survives navigation)
  useEffect(() => {
    let cancelled = false;
    const id = String(contentId || "").trim();
    if (!id) {
      setHydrating(false);
      return;
    }

    (async () => {
      setHydrating(true);
      try {
        // Public count
        const cr = await fetch(
          `/api/requests/count?contentId=${encodeURIComponent(id)}&type=${encodeURIComponent(type)}`
        );
        const cd = await cr.json().catch(() => ({}));
        if (!cancelled && typeof cd.count === "number") {
          setCount(cd.count);
        }

        // User already requested?
        if (isLoaded && isSignedIn) {
          try {
            const token = await getToken?.();
            const mr = await fetch("/api/requests/me", {
              headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            const md = await mr.json().catch(() => ({}));
            const items: any[] = Array.isArray(md?.items) ? md.items : [];
            const mine = items.some(
              (it) =>
                String(it.contentId) === id &&
                normType(it.contentType || it.type) === type
            );
            if (!cancelled && mine) {
              setDone(true);
            }
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      } finally {
        if (!cancelled) setHydrating(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [contentId, type, isSignedIn, isLoaded, getToken]);

  const onRequest = useCallback(async () => {
    if (busy || done || found) return;
    if (!isSignedIn) {
      toast({
        title: "Sign in required",
        description: "Sign in to request this title.",
        variant: "destructive",
      });
      return;
    }
    setBusy(true);
    setRing(true);
    try {
      const token = await getToken?.();
      const r = await fetch("/api/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({
          contentId,
          contentType: type,
          title,
          posterUrl: posterUrl || null,
          season,
          episode,
        }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(d?.error || "Request failed");
      }

      if (d.found || d.available) {
        setFound(true);
        setDone(true);
        toast({
          title: "Now available",
          description: `${title} is ready — you can watch or download.`,
        });
        onFound?.();
      } else {
        const next =
          typeof d.requestCount === "number" ? d.requestCount : Math.max(1, count + 1);
        setCount(next);
        setDone(true);
        toast({
          title: "Request sent",
          description: `${title} — ${next} request${next === 1 ? "" : "s"}.`,
        });
      }
    } catch (e: any) {
      toast({
        title: "Could not complete",
        description: e?.message || "Try again later",
        variant: "destructive",
      });
      setRing(false);
    } finally {
      setBusy(false);
      setTimeout(() => setRing(false), 900);
    }
  }, [
    busy,
    done,
    found,
    isSignedIn,
    getToken,
    contentId,
    type,
    title,
    posterUrl,
    season,
    episode,
    count,
    toast,
    onFound,
  ]);

  if (hydrating) {
    return (
      <Button
        type="button"
        disabled
        className={
          className ||
          "w-full h-12 text-lg font-bold bg-zinc-800 text-zinc-400"
        }
      >
        <Loader2 className="w-5 h-5 mr-2 animate-spin" />
        Loading…
      </Button>
    );
  }

  return (
    <Button
      type="button"
      onClick={onRequest}
      disabled={busy || done || found}
      className={
        className ||
        (found
          ? "w-full h-12 text-lg font-bold bg-emerald-600 hover:bg-emerald-500 text-white"
          : done
            ? "w-full h-12 text-lg font-bold bg-amber-600/90 text-black cursor-default"
            : "w-full h-12 text-lg font-bold bg-amber-500 hover:bg-amber-400 text-black shadow-lg shadow-amber-500/20")
      }
    >
      {busy ? (
        <>
          <Loader2 className="w-5 h-5 mr-2 animate-spin" />
          Requesting…
        </>
      ) : found ? (
        <>
          <Check className="w-5 h-5 mr-2" />
          Available now
        </>
      ) : done ? (
        <>
          <BellRing className={`w-5 h-5 mr-2 ${ring ? "animate-bounce" : ""}`} />
          Requested · {count > 0 ? count : 1}
        </>
      ) : (
        <>
          <Bell className={`w-5 h-5 mr-2 ${ring ? "animate-bounce" : ""}`} />
          {count > 0 ? `Request this title · ${count}` : "Request this title"}
        </>
      )}
    </Button>
  );
}
