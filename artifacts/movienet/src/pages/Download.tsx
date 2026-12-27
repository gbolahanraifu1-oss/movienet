/** MovieNet Download UI — web v2.5 (proxy keeps VPS http links; no fake VPS-down errors) */
import { useEffect, useState, useRef } from "react";
import { Link } from "wouter";
import { useAuth } from "@clerk/react";
import {
  Download,
  Copy,
  Check,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AdSlot } from "@/components/AdSlot";

const COUNTDOWN = 5;
const GUEST_DOWNLOAD_LIMIT = 3;
const GUEST_DL_KEY = "movienet_guest_downloads";

function guestCanDownload(): boolean {
  try {
    const n = Number(localStorage.getItem(GUEST_DL_KEY) || "0");
    return n < GUEST_DOWNLOAD_LIMIT;
  } catch {
    return true;
  }
}

function bumpGuestDownload() {
  try {
    const n = Number(localStorage.getItem(GUEST_DL_KEY) || "0");
    localStorage.setItem(GUEST_DL_KEY, String(n + 1));
  } catch {
    /* ignore */
  }
}

function fileBase(title: string) {
  return (
    String(title || "download")
      .replace(/['']/g, "")
      .replace(/&/g, "and")
      .replace(/[^\w\s.\-]+/g, " ")
      .trim()
      .replace(/\s+/g, ".")
      .replace(/\.+/g, ".")
      .replace(/^\.|\.$/g, "")
      .slice(0, 48) || "download"
  );
}

function pad2(n: string | number) {
  const x = Math.max(0, parseInt(String(n || "0"), 10) || 0);
  return x < 10 ? `0${x}` : String(x);
}

/** Short useful names: Supernatural.S01E01.MovieNet.mp4 · Dune.Part.Three.360p.MovieNet.mp4 */
function videoFilename(
  title: string,
  opts?: {
    quality?: number | string | null;
    format?: string | null;
    season?: string | number | null;
    episode?: string | number | null;
    episodeTitle?: string | null; // ignored — keep names short
  }
) {
  const o = opts || {};
  let base = fileBase(title);
  const se =
    o.season != null && String(o.season).trim() !== "" ? pad2(o.season) : "";
  const ep =
    o.episode != null && String(o.episode).trim() !== "" ? pad2(o.episode) : "";
  if (se && ep) base = `${base}.S${se}E${ep}`;
  if (o.quality != null && o.quality !== "") base = `${base}.${o.quality}p`;
  const fmt = String(o.format || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "");
  const ext = fmt === "mkv" ? "mkv" : "mp4";
  return `${base}.MovieNet.${ext}`.replace(/\.+/g, ".");
}


/** Keep scheme as returned by VPS/Mongo. Proxy is same-origin so HTTP CDN is fine. */
function secureUrl(url: string) {
  return String(url || "").trim();
}

/** True host "create download link" pages only (Nkiri / FZ / DownloadWella / Sabishare). */
function isCreateLinkLanding(url: string) {
  return /downloadwella|sabishare|wideshares|thenkiri|nkiri\.|thefzmovies|fzmovies/i.test(
    String(url || "")
  );
}

/**
 * Never open CDN / MP4 hosts in a new tab (Chrome SSL / unsafe warnings).
 * Direct files → always same-origin /api/proxy-download.
 * Landing create-link pages → same tab only when no direct file URL exists.
 */
function openLandingOnly(url: string) {
  const href = secureUrl(url);
  if (!href || !isCreateLinkLanding(href)) return false;
  window.location.assign(href);
  return true;
}

type Quality = {
  resolution: number;
  format?: string;
  size?: number;
  url: string;
  id?: string;
};

type Caption = {
  lan: string;
  lanName?: string;
  url: string;
  size?: number;
};

function fmtSize(n?: number) {
  if (!n || n <= 0) return "";
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(0)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function DownloadPage() {
  const { isSignedIn, isLoaded } = useAuth();
  const [gate, setGate] = useState<"ok" | "need-auth" | "checking">("checking");
  const params = new URLSearchParams(window.location.search);

  const rawTitle = params.get("title") ?? "Unknown Title";
  const poster = params.get("poster") ?? "";
  const backHref = params.get("back") ?? "/";
  const type = (params.get("type") || "movie").toLowerCase();
  const source = (params.get("source") || type || "movie").toLowerCase();
  const scraperSource =
    source === "anime" || type === "anime"
      ? "anime"
      : source === "series" || source === "tv" || type === "series" || type === "tv"
        ? "series"
        : "movie";
  const season = params.get("season") || "1";
  const episode = params.get("episode") || params.get("ep") || "";
  const isMovie = scraperSource === "movie";

  const cleanTitle =
    rawTitle.replace(/\s*[—–-]\s*S\d+E\d+/i, "").trim() || rawTitle;

  const [seconds, setSeconds] = useState(COUNTDOWN);
  const [status, setStatus] = useState<
    "loading" | "pick" | "countdown" | "preparing" | "done" | "error"
  >(scraperSource !== "anime" ? "loading" : "countdown");
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState("");
  const [finalUrl, setFinalUrl] = useState("");
  const [resolvedTitle, setResolvedTitle] = useState(cleanTitle);
  const [copied, setCopied] = useState(false);
  const startedRef = useRef(false);

  const [qualities, setQualities] = useState<Quality[]>([]);
  const [captions, setCaptions] = useState<Caption[]>([]);
  const [pickQ, setPickQ] = useState<number | null>(null);
  const [pickCap, setPickCap] = useState<string>(""); // lan or ""

  useEffect(() => {
    if (!isLoaded) return;
    if (isSignedIn) {
      setGate("ok");
      return;
    }
    setGate(guestCanDownload() ? "ok" : "need-auth");
  }, [isLoaded, isSignedIn]);

  // Movies + series: live qualities from aoneroom when available
  useEffect(() => {
    if (gate !== "ok") return;
    if (scraperSource === "anime") return;
    let cancelled = false;
    (async () => {
      setStatus("loading");
      setErrorMsg("");
      try {
        const q = new URLSearchParams();
        q.set("title", cleanTitle);
        q.set("source", scraperSource === "series" ? "series" : "movie");
        if (scraperSource === "series") {
          if (season) q.set("season", season);
          if (episode) q.set("episode", episode);
        }
        const res = await fetch(`/api/media/resolve?${q.toString()}`);
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        const qs: Quality[] = Array.isArray(data?.qualities)
          ? data.qualities.filter((x: Quality) => x?.url)
          : [];
        const caps: Caption[] = Array.isArray(data?.captions)
          ? data.captions.filter((c: Caption) => c?.url)
          : [];
        if (!qs.length) {
          // fallback to classic /api/media
          setStatus("countdown");
          return;
        }
        setQualities(qs);
        setCaptions(caps);
        setResolvedTitle(data?.meta?.matchedTitle || data?.title || cleanTitle);
        const pref =
          qs.find((x) => x.resolution === 480) ||
          qs.find((x) => x.resolution === 360) ||
          qs[0];
        setPickQ(pref?.resolution ?? null);
        const en = caps.find((c) => c.lan === "en");
        setPickCap(en?.lan || "");
        setStatus("pick");
      } catch {
        if (!cancelled) setStatus("countdown");
      }
    })().catch(() => {
      if (!cancelled) setStatus("countdown");
    });
    return () => {
      cancelled = true;
    };
  }, [scraperSource, gate, cleanTitle, season, episode]);

  // 5s timer then fetch (series/anime classic, or movie after pick confirm)
  useEffect(() => {
    if (gate !== "ok" || status !== "countdown") return;
    if (seconds <= 0) {
      if (!startedRef.current) {
        startedRef.current = true;
        void runPrepare();
      }
      return;
    }
    const t = setTimeout(() => setSeconds((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [gate, status, seconds]);

  useEffect(() => {
    if (status !== "preparing") return;
    const t = setInterval(() => setElapsed((e) => e + 1), 1000);
    return () => clearInterval(t);
  }, [status]);

    async function safeProxyDownload(proxyUrl: string, filename: string) {
    // Probe first — never let the browser save a JSON error as .mp4 (0.11 KB junk)
    const probe = await fetch(proxyUrl, {
      credentials: "include",
      method: "GET",
      headers: { Range: "bytes=0-1023" },
      signal: AbortSignal.timeout(25000),
    });
    const ct = (probe.headers.get("content-type") || "").toLowerCase();
    const cr = probe.headers.get("content-range") || "";
    const cl = probe.headers.get("content-length");
    const fullFromRange = (() => {
      const m = /\/(\d+)\s*$/.exec(cr);
      return m ? Number(m[1]) : 0;
    })();
    const declared = fullFromRange || (cl ? Number(cl) : 0);

    if (ct.includes("application/json") || ct.includes("text/html") || ct.includes("text/plain")) {
      const j = await probe.json().catch(async () => {
        const txt = await probe.text().catch(() => "");
        try {
          return JSON.parse(txt);
        } catch {
          return { error: txt.slice(0, 120) || `Upstream ${probe.status}` };
        }
      });
      if (j?.error === "proxy_blocked" || j?.redirect) {
        throw new Error(
          "CDN blocked the server proxy. Tap Download again for a fresh signed link — file stays on MovieNet (no unsafe browser page)."
        );
      }
      throw new Error(
        j?.message || j?.error || j?.hint || `Download failed (${probe.status || "error"})`
      );
    }
    if (!probe.ok && probe.status !== 206 && probe.status !== 200) {
      if (probe.status === 429) throw new Error("CDN rate limit (429). Wait and retry.");
      throw new Error(`Upstream ${probe.status}`);
    }
    // Reject tiny "files" (error bodies mislabeled as video)
    if (declared > 0 && declared < 50_000) {
      throw new Error("Invalid file from host (too small). Link may be expired — try Download again.");
    }

    // Browser native download (no blob buffer)
    const a = document.createElement("a");
    a.href = proxyUrl;
    a.setAttribute("download", filename || "video.MovieNet.mp4");
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function downloadUrlFile(
    url: string,
    filename: string,
    sizeBytes?: number | null
  ) {
    const href = secureUrl(url);
    if (!href) throw new Error("No file url");
    if (/videodownloader\.site/i.test(href)) {
      throw new Error("Refusing host website — expected CDN file");
    }
    const sizeQ =
      sizeBytes && Number(sizeBytes) > 0
        ? `&size=${encodeURIComponent(String(Math.floor(Number(sizeBytes))))}`
        : "";
    const proxy = `/api/proxy-download?url=${encodeURIComponent(href)}&filename=${encodeURIComponent(
      filename
    )}&source=${encodeURIComponent(scraperSource)}${sizeQ}`;
    try {
      await safeProxyDownload(proxy, filename);
    } catch (e: any) {
      const msg = e?.message || "Download failed";
      if (/429|too many/i.test(msg)) {
        throw new Error("CDN rate limit (429). Wait a minute and try again — stays on MovieNet proxy.");
      }
      // Never openDirect / new tab — that triggers Chrome cert / unsafe pages
      throw e;
    }
  }

  async function runPrepare() {
    setStatus("preparing");
    setErrorMsg("");
    setElapsed(0);

    try {
      // Movie + series quality pick (aoneroom / live resolve)
      if (qualities.length && pickQ != null && scraperSource !== "anime") {
        let q = qualities.find((x) => x.resolution === pickQ) || qualities[0];
        if (!q?.url) throw new Error("No quality selected");
        // Fresh sign — cached CDN URLs expire and become 0.11KB junk files
        try {
          const rq = new URLSearchParams();
          rq.set("title", resolvedTitle || cleanTitle);
          rq.set("provider", "aoneroom");
          rq.set("source", isMovie ? "movie" : "series");
          rq.set("subjectType", isMovie ? "1" : "2");
          if (!isMovie) {
            if (season) rq.set("season", String(season));
            if (episode) rq.set("episode", String(episode));
          }
          const rr = await fetch(`/api/media/resolve?${rq.toString()}`);
          const rd = await rr.json().catch(() => ({}));
          const fresh: Quality[] = Array.isArray(rd?.qualities)
            ? rd.qualities.filter((x: Quality) => x?.url)
            : [];
          const match =
            fresh.find((x) => x.resolution === pickQ) ||
            fresh.find((x) => x.resolution === q.resolution) ||
            fresh[0];
          if (match?.url) q = match;
        } catch {
          /* use existing q */
        }
        setFinalUrl(secureUrl(q.url));
        await downloadUrlFile(
          q.url,
          videoFilename(resolvedTitle, {
            quality: q.resolution,
            format: q.format,
            season,
            episode,
          }),
          q.size
        );
        if (pickCap) {
          const cap = captions.find((c) => c.lan === pickCap);
          if (cap?.url) {
            await downloadUrlFile(
              cap.url,
              `${fileBase(resolvedTitle)}${season && episode ? `.S${String(season).padStart(2,"0")}E${String(episode).padStart(2,"0")}` : ""}.${cap.lan || "sub"}.MovieNet.srt`
            ).catch(() => {
              /* subtitle optional */
            });
          }
        }
        if (!isSignedIn) bumpGuestDownload();
        setStatus("done");
        return;
      }

      // Series / anime / fallback: existing /api/media
      const q = new URLSearchParams();
      q.set("q", cleanTitle);
      q.set("source", scraperSource);
      q.set("mode", "download");
      if (scraperSource === "anime" || scraperSource === "series") {
        q.set("episode", episode || "1");
        q.set("season", season || "1");
      }
      let res = await fetch(`/api/media?${q.toString()}`);
      let data = await res.json().catch(() => ({}));

      if ((!res.ok || !data?.success) && scraperSource !== "anime") {
        const q2 = new URLSearchParams();
        q2.set("q", cleanTitle);
        q2.set("source", "movie");
        res = await fetch(`/api/media?${q2.toString()}`);
        data = await res.json().catch(() => ({}));
      }

      // If media returned qualities (aoneroom path without picker)
      if (Array.isArray(data?.qualities) && data.qualities.length && !qualities.length) {
        setQualities(data.qualities);
        setCaptions(Array.isArray(data.captions) ? data.captions : []);
        const pref =
          data.qualities.find((x: Quality) => x.resolution === 480) ||
          data.qualities[0];
        setPickQ(pref?.resolution ?? null);
        setResolvedTitle(data.title || cleanTitle);
        startedRef.current = false;
        setSeconds(COUNTDOWN);
        setStatus("pick");
        return;
      }

      const downloadUrl =
        data?.downloadInfo?.url ||
        data?.download ||
        data?.sources?.[0]?.url ||
        "";

      // Landing ONLY for create-download hosts (FZ / Nkiri / DownloadWella / Sabishare)
      // Direct MP4/CDN never navigates the browser (avoids Chrome SSL / unsafe warnings)
      const land =
        data?.downloadwellaUrl ||
        data?.landing ||
        (data?.pageUrl && isCreateLinkLanding(String(data.pageUrl)) ? data.pageUrl : null) ||
        (downloadUrl && isCreateLinkLanding(String(downloadUrl)) ? downloadUrl : null);
      const looksDirectFile =
        downloadUrl &&
        !isCreateLinkLanding(String(downloadUrl)) &&
        (/\.(mp4|mkv|webm)(\?|$)/i.test(String(downloadUrl)) ||
          /hakunaymatata|bcdnw|cloudfront|cdn\./i.test(String(downloadUrl)));
      if (land && !looksDirectFile && !/\.(mp4|mkv|webm)(\?|$)/i.test(String(land))) {
        openLandingOnly(String(land));
        setStatus("done");
        return;
      }
      if (!res.ok || !data?.success || !downloadUrl) {
        setStatus("error");
        const apiErr = String(data?.error || data?.message || "").trim();
        if (apiErr) {
          setErrorMsg(apiErr);
        } else if (episode) {
          setErrorMsg("This episode isn’t available yet. Try Watch or another episode.");
        } else {
          setErrorMsg("Download isn’t available yet. Try Request or Watch.");
        }
        return;
      }

      const direct = secureUrl(String(downloadUrl));
      setFinalUrl(direct);
      setResolvedTitle(data?.title || cleanTitle);
      const fn = fileBase(data?.title || cleanTitle);

      if (isCreateLinkLanding(direct) || /videodownloader\.site/i.test(direct)) {
        if (openLandingOnly(direct)) {
          setStatus("done");
          return;
        }
        setStatus("error");
        setErrorMsg("No direct file link — try again in a moment.");
        return;
      }

      const knownSz =
        Number(data?.size || data?.fileSize || data?.downloadInfo?.size || 0) || 0;
      const fnFull = videoFilename(data?.title || cleanTitle, {
        quality: null,
        format: data?.format,
        season,
        episode,
      });
      await downloadUrlFile(direct, fnFull, knownSz || null);
      if (!isSignedIn) bumpGuestDownload();
      setStatus("done");
    } catch (e: any) {
      setStatus("error");
      const msg = String(e?.message || "Download failed");
      // Do NOT blame series VPS for every network blip — admin already proves VPS is up
      if (/CDN blocked|proxy_blocked|rate limit|429/i.test(msg)) {
        setErrorMsg(msg);
      } else if (/failed to fetch|networkerror|load failed/i.test(msg)) {
        setErrorMsg(
          "Download request failed (API or proxy). Series VPS is separate — retry; if it keeps failing, check /api/media on the web API logs."
        );
      } else {
        setErrorMsg(msg);
      }
    }
  }

  function handleOpenDownload(e?: React.MouseEvent) {
    e?.preventDefault();
    if (!finalUrl) return;
    // Landing create-link → same tab; direct files → proxy only (no Chrome SSL tab)
    if (isCreateLinkLanding(finalUrl)) {
      openLandingOnly(finalUrl);
      return;
    }
    const q = qualities.find((x) => x.resolution === pickQ) || qualities[0];
    void downloadUrlFile(
      finalUrl,
      videoFilename(resolvedTitle || cleanTitle, {
        quality: q?.resolution,
        format: q?.format,
        season,
        episode,
      }),
      q?.size
    ).catch((err: any) => {
      setStatus("error");
      setErrorMsg(err?.message || "Download failed");
    });
  }

  function handleCopy() {
    if (!finalUrl) return;
    void navigator.clipboard.writeText(finalUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  }

  function confirmPick() {
    if (pickQ == null) return;
    startedRef.current = false;
    setSeconds(COUNTDOWN);
    setStatus("countdown");
  }

  if (gate === "checking") {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center text-zinc-400">
        Loading…
      </div>
    );
  }

  if (gate === "need-auth") {
    return (
      <div className="min-h-screen bg-background text-white">
        <div className="max-w-lg mx-auto px-4 py-16 text-center space-y-4">
          <p className="text-white font-semibold text-lg">Sign in to download more</p>
          <p className="text-zinc-400 text-sm">
            Guests get {GUEST_DOWNLOAD_LIMIT} free downloads. Create a free account for unlimited
            access.
          </p>
          <Button asChild>
            <Link href="/">Back home</Link>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background text-white">
      <div className="max-w-2xl mx-auto px-4 py-8">
        <Link href={backHref} className="inline-flex items-center gap-2 text-sm text-zinc-400 hover:text-white mb-6">
          <ArrowLeft className="w-4 h-4" /> Back
        </Link>

        <div className="space-y-6">
          <div className="flex gap-4 items-start">
            {poster ? (
              <img
                src={poster}
                alt=""
                className="w-24 h-36 object-cover rounded-lg bg-zinc-800"
              />
            ) : null}
            <div>
              <h1 className="text-xl font-bold leading-tight">{resolvedTitle}</h1>
              {(scraperSource === "series" || scraperSource === "anime") && episode ? (
                <p className="text-sm text-zinc-400 mt-1">
                  S{season} · E{episode}
                </p>
              ) : null}
              <p className="text-xs text-zinc-500 mt-2">Direct CDN download — not a third-party site</p>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-6">
            <div className="flex flex-col items-center gap-4">
              {status === "loading" && (
                <p className="text-zinc-400 text-sm">Fetching download options…</p>
              )}

              {status === "pick" && (
                <div className="w-full space-y-5">
                  <div>
                    <p className="text-sm font-medium text-zinc-300 mb-2">Select quality</p>
                    <div className="grid grid-cols-2 gap-2">
                      {qualities.map((q) => (
                        <button
                          key={q.resolution}
                          type="button"
                          onClick={() => setPickQ(q.resolution)}
                          className={`rounded-xl border px-4 py-3 text-left transition ${
                            pickQ === q.resolution
                              ? "border-primary bg-primary/15 text-white"
                              : "border-white/10 bg-black/30 text-zinc-300 hover:border-white/25"
                          }`}
                        >
                          <div className="font-semibold">{q.resolution}P</div>
                          <div className="text-xs text-zinc-400">
                            {q.format || "MP4"}
                            {q.size ? ` · ${fmtSize(q.size)}` : ""}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {captions.length > 0 && (
                    <div>
                      <p className="text-sm font-medium text-zinc-300 mb-2">Subtitle (optional)</p>
                      <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                        <button
                          type="button"
                          onClick={() => setPickCap("")}
                          className={`rounded-xl border px-3 py-2 text-sm text-left ${
                            pickCap === ""
                              ? "border-primary bg-primary/15"
                              : "border-white/10 bg-black/30"
                          }`}
                        >
                          None
                        </button>
                        {captions.map((c) => (
                          <button
                            key={c.lan}
                            type="button"
                            onClick={() => setPickCap(c.lan)}
                            className={`rounded-xl border px-3 py-2 text-sm text-left ${
                              pickCap === c.lan
                                ? "border-primary bg-primary/15"
                                : "border-white/10 bg-black/30"
                            }`}
                          >
                            {c.lanName || c.lan}
                            {c.size ? (
                              <span className="block text-[10px] text-zinc-500">
                                {fmtSize(c.size)}
                              </span>
                            ) : null}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <Button
                    className="w-full rounded-full font-bold"
                    disabled={pickQ == null}
                    onClick={confirmPick}
                  >
                    Continue
                  </Button>
                </div>
              )}

              {status === "countdown" && (
                <>
                  <div className="w-20 h-20 rounded-full border-2 border-primary flex items-center justify-center text-3xl font-bold text-primary">
                    {seconds}
                  </div>
                  <p className="text-white font-semibold text-lg">Downloading</p>
                  <p className="text-zinc-400 text-sm text-center">
                    Preparing your file{pickQ ? ` (${pickQ}p)` : ""}…
                  </p>
                </>
              )}

              {status === "preparing" && (
                <>
                  <div className="w-12 h-12 border-2 border-primary border-t-transparent rounded-full animate-spin" />
                  <p className="text-white font-semibold text-lg">Downloading</p>
                  <p className="text-zinc-500 text-xs">{elapsed}s</p>
                </>
              )}

              {status === "done" && (
                <>
                  <div className="w-20 h-20 rounded-full bg-primary/10 border border-primary/30 flex items-center justify-center">
                    <CheckCircle2 className="w-10 h-10 text-primary" />
                  </div>
                  <p className="text-white font-semibold text-lg">Ready</p>
                  <a
                    href={finalUrl || "#"}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      e.preventDefault();
                      handleOpenDownload(e);
                    }}
                    className="btn-download mn-snow-btn flex items-center gap-2 bg-primary hover:bg-primary/90 rounded-full px-8 py-3 text-sm font-bold text-white"
                  >
                    <Download className="w-4 h-4" /> Download file
                  </a>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="flex items-center gap-2 text-xs text-zinc-400 hover:text-white"
                  >
                    {copied ? (
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    {copied ? "Link copied" : "Copy direct link"}
                  </button>
                </>
              )}

              {status === "error" && (
                <>
                  <div className="w-20 h-20 rounded-full bg-red-500/10 border border-red-500/30 flex items-center justify-center">
                    <AlertCircle className="w-10 h-10 text-red-400" />
                  </div>
                  <p className="text-white font-semibold text-lg">Unavailable</p>
                  <p className="text-zinc-400 text-sm text-center max-w-sm">{errorMsg}</p>
                  <div className="flex gap-3">
                    <Button
                      variant="secondary"
                      onClick={() => {
                        startedRef.current = false;
                        setSeconds(COUNTDOWN);
                        if (isMovie || scraperSource === "series") setStatus("loading");
                        else setStatus("countdown");
                        // remount movie resolve
                        if (isMovie || scraperSource === "series") {
                          setQualities([]);
                          window.location.reload();
                        }
                      }}
                    >
                      Try again
                    </Button>
                    <Button asChild variant="outline">
                      <Link href={backHref}>Back</Link>
                    </Button>
                  </div>
                </>
              )}
            </div>
          </div>

          <AdSlot label="Advertisement" />
        </div>
      </div>
    </div>
  );
}
