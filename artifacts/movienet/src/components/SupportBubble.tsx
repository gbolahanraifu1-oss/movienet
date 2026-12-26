import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth, useUser } from "@clerk/react";
import { X, Send, GripVertical } from "lucide-react";

type Msg = {
  id: number | string;
  body: string;
  from: "user" | "admin";
  createdAt?: string;
  adminName?: string;
  adminImageUrl?: string;
};

const POS_KEY = "mn_support_bubble_pos_v2";

export function SupportBubble() {
  const { isSignedIn, getToken } = useAuth();
  const { user } = useUser();
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [unread, setUnread] = useState(0);
  const [sending, setSending] = useState(false);
  const [ticketId, setTicketId] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Free position: left/top in px from viewport origin
  const [pos, setPos] = useState<{ left: number; top: number }>(() => {
    try {
      const raw = localStorage.getItem(POS_KEY);
      if (raw) {
        const p = JSON.parse(raw);
        if (typeof p.left === "number" && typeof p.top === "number") return p;
      }
    } catch {
      /* ignore */
    }
    // default bottom-right
    if (typeof window !== "undefined") {
      return {
        left: Math.max(16, window.innerWidth - 72),
        top: Math.max(16, window.innerHeight - 120),
      };
    }
    return { left: 16, top: 400 };
  });
  const drag = useRef<{
    ox: number;
    oy: number;
    pl: number;
    pt: number;
    moved: boolean;
  } | null>(null);
  const [dragging, setDragging] = useState(false);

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

  const loadThread = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const r = await authFetch("/api/support/thread");
      const j = await r.json().catch(() => ({}));
      const list: Msg[] = Array.isArray(j?.messages) ? j.messages : j?.msgs || [];
      setMsgs(list);
      if (j?.ticketId) setTicketId(j.ticketId);
      const unreadN = list.filter((m) => m.from === "admin" && (m as any).unread).length;
      setUnread(unreadN || Number(j?.unread) || 0);
    } catch {
      /* optional */
    }
  }, [authFetch, isSignedIn]);

  useEffect(() => {
    void loadThread();
    const t = setInterval(() => void loadThread(), 45000);
    return () => clearInterval(t);
  }, [loadThread]);

  useEffect(() => {
    if (open) {
      setUnread(0);
      void loadThread();
    }
  }, [open, loadThread]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [msgs, open]);

  const onPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = {
      ox: e.clientX,
      oy: e.clientY,
      pl: pos.left,
      pt: pos.top,
      moved: false,
    };
    setDragging(true);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const dx = e.clientX - drag.current.ox;
    const dy = e.clientY - drag.current.oy;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) drag.current.moved = true;
    const left = Math.max(8, Math.min(window.innerWidth - 64, drag.current.pl + dx));
    const top = Math.max(8, Math.min(window.innerHeight - 64, drag.current.pt + dy));
    setPos({ left, top });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const wasDrag = drag.current.moved;
    drag.current = null;
    setDragging(false);
    try {
      localStorage.setItem(POS_KEY, JSON.stringify(pos));
    } catch {
      /* ignore */
    }
    if (!wasDrag) setOpen((o) => !o);
  };

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    if (!isSignedIn) {
      setMsgs((m) => [
        ...m,
        { id: Date.now(), body: "Please sign in to message support.", from: "admin" },
      ]);
      return;
    }
    setSending(true);
    setText("");
    try {
      const r = await authFetch("/api/support/message", {
        method: "POST",
        body: JSON.stringify({ body, ticketId }),
      });
      const j = await r.json().catch(() => ({}));
      if (j?.ticketId) setTicketId(j.ticketId);
      await loadThread();
    } catch {
      setMsgs((m) => [
        ...m,
        { id: Date.now(), body: "Could not send — try again.", from: "admin" },
      ]);
    } finally {
      setSending(false);
    }
  };

  const adminAvatar =
    msgs.find((m) => m.from === "admin")?.adminImageUrl ||
    "/logo.png";
  const adminName =
    msgs.find((m) => m.from === "admin")?.adminName || "Support";
  const userAvatar = user?.imageUrl || "/logo.png";

  // Panel sits above/left of bubble when near edges
  return (
    <>
      <button
        type="button"
        aria-label="Support"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={
          "fixed z-[70] w-14 h-14 rounded-full shadow-xl border border-white/20 flex items-center justify-center touch-none select-none " +
          (dragging ? "cursor-grabbing scale-105" : "cursor-grab")
        }
        style={{
          left: pos.left,
          top: pos.top,
          background:
            "linear-gradient(145deg, rgba(139,92,246,0.95), rgba(109,40,217,0.95))",
        }}
      >
        <img
          src="/logo.png"
          alt="Support"
          className="w-9 h-9 rounded-full object-cover bg-zinc-900/40 pointer-events-none"
          draggable={false}
        />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-[10px] font-bold flex items-center justify-center text-white">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
        <span className="absolute -left-1 top-1/2 -translate-y-1/2 text-white/50 pointer-events-none">
          <GripVertical className="w-3 h-3" />
        </span>
      </button>

      {open && (
        <div
          className="fixed z-[71] w-[min(100vw-1.5rem,22rem)] rounded-2xl overflow-hidden border border-white/10 shadow-2xl"
          style={{
            left: typeof window !== "undefined"
              ? Math.min(pos.left, Math.max(8, window.innerWidth - 360))
              : pos.left,
            top: Math.max(8, pos.top - 320),
            background: "rgba(24,24,27,0.97)",
          }}
        >
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-white/10 bg-zinc-900/80">
            <img
              src={adminAvatar}
              alt=""
              className="w-8 h-8 rounded-full object-cover bg-zinc-700"
              onError={(e) => {
                (e.target as HTMLImageElement).src = "/logo.png";
              }}
            />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white truncate">{adminName}</p>
              <p className="text-[10px] text-emerald-400">MovieNet Support</p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="p-1.5 rounded-full hover:bg-white/10"
            >
              <X className="w-4 h-4 text-zinc-300" />
            </button>
          </div>

          <div ref={listRef} className="h-64 overflow-y-auto px-3 py-3 space-y-2">
            {msgs.length === 0 && (
              <p className="text-xs text-zinc-500 text-center py-8">
                Say hi — we usually reply within a few hours.
              </p>
            )}
            {msgs.map((m) => {
              const mine = m.from === "user";
              return (
                <div key={m.id} className={`flex gap-2 ${mine ? "flex-row-reverse" : ""}`}>
                  <img
                    src={mine ? userAvatar : m.adminImageUrl || adminAvatar}
                    alt=""
                    className="w-7 h-7 rounded-full object-cover bg-zinc-700 shrink-0"
                    onError={(e) => {
                      (e.target as HTMLImageElement).src = "/logo.png";
                    }}
                  />
                  <div
                    className={
                      "max-w-[75%] rounded-2xl px-3 py-2 text-sm " +
                      (mine
                        ? "bg-violet-600 text-white rounded-tr-sm"
                        : "bg-zinc-800 text-zinc-100 rounded-tl-sm")
                    }
                  >
                    {m.body}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex items-center gap-2 p-2 border-t border-white/10">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void send();
              }}
              placeholder={isSignedIn ? "Message…" : "Sign in to chat"}
              disabled={!isSignedIn || sending}
              className="flex-1 rounded-full bg-zinc-800 border border-white/10 px-3 py-2 text-sm text-white placeholder:text-zinc-500 outline-none focus:border-violet-500/50"
            />
            <button
              type="button"
              disabled={!isSignedIn || sending || !text.trim()}
              onClick={() => void send()}
              className="w-10 h-10 rounded-full bg-violet-600 flex items-center justify-center disabled:opacity-40"
            >
              <Send className="w-4 h-4 text-white" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}

export default SupportBubble;
