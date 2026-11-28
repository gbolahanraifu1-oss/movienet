import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth, useUser } from "@clerk/react";
import { MessageCircle, X, Send, GripVertical } from "lucide-react";

type Msg = {
  id: number | string;
  body: string;
  from: "user" | "admin";
  createdAt?: string;
  adminName?: string;
  adminImageUrl?: string;
};

const POS_KEY = "mn_support_bubble_pos";
const DEFAULT_AVATAR =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect fill="#7c3aed" width="64" height="64" rx="32"/><circle cx="32" cy="24" r="12" fill="#fff"/><path fill="#fff" d="M8 56c4-14 16-20 24-20s20 6 24 20"/></svg>`
  );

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

  // draggable
  const [pos, setPos] = useState<{ x: number; y: number }>(() => {
    try {
      const raw = localStorage.getItem(POS_KEY);
      if (raw) return JSON.parse(raw);
    } catch {}
    return { x: 16, y: 96 };
  });
  
  // Keep a ref of the current position for the drag loop
  const posRef = useRef(pos);
  const drag = useRef<{ ox: number; oy: number; px: number; py: number } | null>(null);

  // Keep the ref in sync with state
  useEffect(() => {
    posRef.current = pos;
  }, [pos]);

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

  const load = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const r = await authFetch("/api/support/thread");
      const d = await r.json().catch(() => ({}));
      if (d?.ticketId) setTicketId(d.ticketId);
      const list: Msg[] = Array.isArray(d?.messages) ? d.messages : [];
      setMsgs(list);
      setUnread(Number(d?.unread || 0));
    } catch {
      /* */
    }
  }, [authFetch, isSignedIn]);

  useEffect(() => {
    load();
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [load]);

  useEffect(() => {
    if (open) {
      load();
      setTimeout(() => listRef.current?.scrollTo({ top: 99999 }), 50);
    }
  }, [open, load]);

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    if (!isSignedIn) {
      window.location.href = "/sign-in";
      return;
    }
    setSending(true);
    try {
      const r = await authFetch("/api/support/message", {
        method: "POST",
        body: JSON.stringify({ message: body, ticketId }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        setText("");
        if (d?.ticketId) setTicketId(d.ticketId);
        await load();
      }
    } finally {
      setSending(false);
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    drag.current = { ox: e.clientX, oy: e.clientY, px: pos.x, py: pos.y };
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    const dx = drag.current.ox - e.clientX;
    const dy = drag.current.oy - e.clientY;
    
    // Get window dimensions
    const maxW = window.innerWidth - 64; // 64px is the width of the button
    const maxH = window.innerHeight - 64; // 64px is the height
    
    // Calculate new position and clamp smoothly
    const nextX = Math.max(8, Math.min(maxW, drag.current.px + dx));
    const nextY = Math.max(8, Math.min(maxH, drag.current.py + dy));
    
    setPos({ x: nextX, y: nextY });
  }

  function onPointerUp() {
    if (!drag.current) return;
    drag.current = null;
    try {
      // Save the final position to local storage
      localStorage.setItem(POS_KEY, JSON.stringify(posRef.current));
    } catch {}
  }

  const adminAvatar =
    msgs.find((m) => m.from === "admin")?.adminImageUrl || DEFAULT_AVATAR;
  const adminName = msgs.find((m) => m.from === "admin")?.adminName || "Support";

  // Prevent the chat window from going off-screen if dragged too far left/up
  const chatRight = Math.max(8, Math.min(window.innerWidth - 360, pos.x - 4));
  const chatBottom = Math.max(8, Math.min(window.innerHeight - 400, pos.y + 64));

  return (
    <>
      {/* FAB */}
      <button
        type="button"
        aria-label="Support"
        onClick={() => setOpen((o) => !o)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        className="fixed z-[70] flex h-14 w-14 items-center justify-center rounded-full bg-violet-600 text-white shadow-xl shadow-violet-900/40 border border-white/10 active:scale-95 transition-transform cursor-grab active:cursor-grabbing touch-none"
        style={{ right: pos.x, bottom: pos.y }}
      >
        <MessageCircle className="w-6 h-6" />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-500 text-[10px] font-bold flex items-center justify-center">
            {unread > 9 ? "9+" : unread}
          </span>
        )}
        <span className="absolute -left-1 top-1/2 -translate-y-1/2 text-white/40">
          <GripVertical className="w-3 h-3" />
        </span>
      </button>

      {open && (
        <div
          className="fixed z-[71] w-[min(100vw-1.5rem,22rem)] rounded-2xl overflow-hidden border border-white/10 shadow-2xl"
          style={{
            right: chatRight,
            bottom: chatBottom,
            background: "rgba(24,24,27,0.97)",
          }}
        >
          <div className="flex items-center gap-2 px-3 py-2.5 border-b border-white/10 bg-zinc-900/80">
            <img src={adminAvatar} alt="" className="w-8 h-8 rounded-full object-cover bg-zinc-700" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-white truncate">{adminName}</p>
              <p className="text-[10px] text-emerald-400">MovieNet Support</p>
            </div>
            <button type="button" onClick={() => setOpen(false)} className="p-1.5 rounded-full hover:bg-white/10">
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
                    src={mine ? (user?.imageUrl || DEFAULT_AVATAR) : (m.adminImageUrl || adminAvatar || DEFAULT_AVATAR)}
                    alt=""
                    className="w-7 h-7 rounded-full object-cover bg-zinc-700 shrink-0"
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
              onKeyDown={(e) => e.key === "Enter" && send()}
              placeholder={isSignedIn ? "Message…" : "Sign in to chat"}
              disabled={!isSignedIn || sending}
              className="flex-1 rounded-full bg-zinc-800 border border-white/10 px-3 py-2 text-sm text-white outline-none focus:border-violet-500"
            />
            <button
              type="button"
              onClick={send}
              disabled={sending || !text.trim()}
              className="h-10 w-10 rounded-full bg-violet-600 flex items-center justify-center disabled:opacity-40"
            >
              <Send className="w-4 h-4 text-white" />
            </button>
          </div>
        </div>
      )}
    </>
  );
}