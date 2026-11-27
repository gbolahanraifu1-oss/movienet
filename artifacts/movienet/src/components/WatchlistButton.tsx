import { useEffect, useState } from "react";
import { useAuth } from "@clerk/react";
import { Bookmark, BookmarkCheck } from "lucide-react";

type Props = {
  contentId: string | number;
  contentType: "movie" | "series" | "tv" | "anime";
  title: string;
  posterUrl?: string | null;
  className?: string;
};

export function WatchlistButton({
  contentId,
  contentType,
  title,
  posterUrl,
  className = "",
}: Props) {
  const { isSignedIn, getToken } = useAuth();
  const [inList, setInList] = useState(false);
  const [busy, setBusy] = useState(false);
  const type =
    contentType === "tv" ? "series" : contentType === "series" ? "series" : contentType;

  useEffect(() => {
    if (!isSignedIn || !contentId) return;
    (async () => {
      try {
        const token = await getToken?.();
        const r = await fetch(
          `/api/watchlist/check?contentId=${encodeURIComponent(String(contentId))}&contentType=${type}`,
          { headers: token ? { Authorization: `Bearer ${token}` } : {} }
        );
        const d = await r.json().catch(() => ({}));
        setInList(!!d?.inList);
      } catch {
        /* */
      }
    })();
  }, [isSignedIn, contentId, type, getToken]);

  async function toggle() {
    if (!isSignedIn) {
      window.location.href = "/sign-in";
      return;
    }
    setBusy(true);
    try {
      const token = await getToken?.();
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      };
      if (inList) {
        await fetch(
          `/api/watchlist/${type}/${encodeURIComponent(String(contentId))}`,
          { method: "DELETE", headers }
        );
        setInList(false);
      } else {
        await fetch("/api/watchlist", {
          method: "POST",
          headers,
          body: JSON.stringify({
            contentId: String(contentId),
            contentType: type,
            title,
            posterUrl,
          }),
        });
        setInList(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      disabled={busy}
      onClick={toggle}
      className={
        className ||
        "inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-medium text-white hover:bg-white/10 transition disabled:opacity-50"
      }
    >
      {inList ? (
        <BookmarkCheck className="w-4 h-4 text-violet-400" />
      ) : (
        <Bookmark className="w-4 h-4" />
      )}
      {inList ? "In list" : "Add to list"}
    </button>
  );
}
