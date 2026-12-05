import { useCallback, useState } from "react";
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
  const { isSignedIn, getToken } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [found, setFound] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  const [ring, setRing] = useState(false);

  const onRequest = useCallback(async () => {
    if (busy || done) return;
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
          contentType,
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
          description: `${title} was found on the scraper. You can watch/download.`,
        });
        onFound?.();
      } else {
        setDone(true);
        setCount(typeof d.requestCount === "number" ? d.requestCount : 1);
        toast({
          title: "Request sent",
          description: `${title} — ${d.requestCount || 1} request(s). We'll prioritize popular titles.`,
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
    isSignedIn,
    getToken,
    contentId,
    contentType,
    title,
    posterUrl,
    season,
    episode,
    toast,
    onFound,
  ]);

  return (
    <Button
      type="button"
      onClick={onRequest}
      disabled={busy || done}
      className={
        className ||
        (found
          ? "w-full h-12 text-lg font-bold bg-emerald-600 hover:bg-emerald-500 text-white"
          : "w-full h-12 text-lg font-bold bg-amber-500 hover:bg-amber-400 text-black shadow-lg shadow-amber-500/20")
      }
    >
      {busy ? (
        <>
          <Loader2 className="w-5 h-5 mr-2 animate-spin" />
          Checking scraper…
        </>
      ) : found ? (
        <>
          <Check className="w-5 h-5 mr-2" />
          Available now
        </>
      ) : done ? (
        <>
          <BellRing className={`w-5 h-5 mr-2 ${ring ? "animate-bounce" : ""}`} />
          {count != null ? `Requested · ${count}` : "Requested"}
        </>
      ) : (
        <>
          <Bell className={`w-5 h-5 mr-2 ${ring ? "animate-bounce" : ""}`} />
          Request this title
        </>
      )}
    </Button>
  );
}
