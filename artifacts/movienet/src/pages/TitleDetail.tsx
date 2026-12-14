import { useGetMovie, useGetAnime, useCreateReminder, getGetMovieQueryKey, getGetAnimeQueryKey } from "@workspace/api-client-react";
import { useParams } from "wouter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Star, Clock, CalendarIcon, Download, Bell, Play, Zap, ListVideo } from "lucide-react";
import { Link } from "wouter";
import { ContentCard } from "../components/ContentCard";
import { AdSlot } from "../components/AdSlot";
import { format } from "date-fns";
import { Show, useAuth } from "@clerk/react";
import { useToast } from "@/hooks/use-toast";
import { WatchlistButton } from "@/components/WatchlistButton";
import { RequestBell } from "@/components/RequestBell";

export function TitleDetail({ type, id }: { type: 'movie' | 'anime' | 'series', id: string }) {
  const { toast } = useToast();
  const { getToken, isSignedIn } = useAuth();
  const [selectedSeason, setSelectedSeason] = useState<number | null>(null);

  // Conditionally fetch based on type — series uses /api/series/:id (NOT anime)
  const { data: movieData, isLoading: movieLoading } = useGetMovie(id, { query: { enabled: type === 'movie', queryKey: getGetMovieQueryKey(id) } });
  const { data: animeData, isLoading: animeLoading } = useGetAnime(id, { query: { enabled: type === 'anime', queryKey: getGetAnimeQueryKey(id) } });
  const { data: seriesData, isLoading: seriesLoading } = useQuery({
    queryKey: ["series", id],
    enabled: type === "series",
    queryFn: async () => {
      const r = await fetch(`/api/series/${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error("Series not found");
      return r.json();
    },
  });

  const createReminder = useCreateReminder();

  const data = type === "movie" ? movieData : type === "series" ? seriesData : animeData;
  const isLoading =
    type === "movie" ? movieLoading : type === "series" ? seriesLoading : animeLoading;
  // Scraper cluster: anime → anime, series → series, movie → movie
  const scraperSource = type === "anime" ? "anime" : type === "series" ? "series" : "movie";
  const isTv = type === "anime" || type === "series";

  const [linkAvailable, setLinkAvailable] = useState<boolean | null>(null);
  const [availChecking, setAvailChecking] = useState(false);
  const [reminded, setReminded] = useState(false);
  const [remindBusy, setRemindBusy] = useState(false);

  useEffect(() => {
    if (!data?.title || !data?.isReleased) {
      setLinkAvailable(null);
      return;
    }
    let cancelled = false;
    (async () => {
      setAvailChecking(true);
      try {
        const q = new URLSearchParams({
          q: String(data.title),
          source: scraperSource,
          type: scraperSource,
        });
        if (isTv) {
          q.set("season", "1");
          q.set("episode", "1");
        }
        const r = await fetch(`/api/availability?${q.toString()}`);
        const d = await r.json().catch(() => ({}));
        if (!cancelled) setLinkAvailable(!!d?.available);
      } catch {
        if (!cancelled) setLinkAvailable(false);
      } finally {
        if (!cancelled) setAvailChecking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.title, data?.isReleased, scraperSource, isTv]);

  // Anime seasons (extra fields from API; typed loosely until schema regen)
  const seasons: Array<{
    id: string;
    name: string;
    seasonNumber: number;
    episodeCount: number;
    airDate?: string | null;
    posterUrl?: string | null;
    episodes?: Array<{ episodeNumber: number; airDate?: string | null; name?: string }>;
  }> = (data as any)?.seasons ?? [];

  const activeSeason = useMemo(() => {
    if (!seasons.length) return null;
    if (selectedSeason != null) {
      return seasons.find((s) => s.seasonNumber === selectedSeason) ?? seasons[0];
    }
    return seasons[0];
  }, [seasons, selectedSeason]);

  if (isLoading) {
    return <div className="min-h-[80vh] flex items-center justify-center"><div className="w-12 h-12 border-4 border-primary border-t-transparent rounded-full animate-spin"></div></div>;
  }

  if (!data) {
    return <div className="min-h-[80vh] flex items-center justify-center text-zinc-500">Title not found</div>;
  }


  // Hydrate "already reminded" so button is not static after save / return
  useEffect(() => {
    if (!data?.id) {
      setReminded(false);
      return;
    }
    const cid = String(data.id);
    try {
      const prev = JSON.parse(localStorage.getItem("mn_reminders") || "[]");
      if (Array.isArray(prev) && prev.some((x: any) => String(x.contentId) === cid)) {
        setReminded(true);
      }
    } catch {
      /* ignore */
    }
    let cancelled = false;
    (async () => {
      if (!isSignedIn) return;
      try {
        const token = await getToken?.();
        if (!token) return;
        const r = await fetch("/api/reminders", {
          headers: { Authorization: `Bearer ${token}` },
          credentials: "include",
        });
        const body = await r.json().catch(() => ({}));
        const items = Array.isArray(body?.items)
          ? body.items
          : Array.isArray(body)
            ? body
            : [];
        if (!cancelled && items.some((x: any) => String(x.contentId || x.content_id) === cid)) {
          setReminded(true);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [data?.id, isSignedIn, getToken]);

  const handleRemindMe = async () => {
    if (reminded || remindBusy) return;
    if (!data?.id || !data?.title) {
      toast({
        title: "Can't set reminder",
        description: "Missing title data.",
        variant: "destructive",
      });
      return;
    }

    setRemindBusy(true);
    // Persist real media type (movie | series | anime)
    const contentType =
      type === "anime" ? "anime" : type === "series" ? "series" : "movie";
    const releaseDate =
      data.releaseDate ||
      new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const payload = {
      contentId: String(data.id),
      contentType,
      contentTitle: data.title,
      title: data.title,
      posterUrl: data.posterUrl || null,
      releaseDate:
        typeof releaseDate === "string"
          ? releaseDate
          : new Date(releaseDate).toISOString(),
    };

    // Always keep a local copy for Alerts dock
    try {
      const key = "mn_reminders";
      const prev = JSON.parse(localStorage.getItem(key) || "[]").filter(
        (x: any) => String(x.contentId) !== payload.contentId
      );
      localStorage.setItem(
        key,
        JSON.stringify([{ ...payload, at: Date.now() }, ...prev].slice(0, 80))
      );
      setReminded(true);
    } catch {
      /* ignore */
    }

    // Server sync with Clerk Bearer (api-client hook was posting without auth → 401)
    try {
      const token = await getToken?.();
      if (!token) {
        toast({
          title: "Reminder saved on this device",
          description: "Sign in to sync Alerts across devices.",
        });
        return;
      }
      const r = await fetch("/api/reminders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) {
        throw new Error(body?.error || `HTTP ${r.status}`);
      }
      setReminded(true);
      toast({
        title: "Reminder Set!",
        description: `Saved to your account — check Alerts in the dock.`,
      });
      window.dispatchEvent(new Event("mn:reminders-updated"));
    } catch (err: any) {
      setReminded(true); // local already saved
      toast({
        title: "Reminder saved on this device",
        description: String(err?.message || "Server sync failed; kept locally."),
      });
    } finally {
      setRemindBusy(false);
    }
  };

  return (
    <div className="w-full pb-20">
      {/* Cinematic Hero */}
      <div className="relative w-full h-[50vh] md:h-[70vh] bg-black">
        {data.backdropUrl && (
          <img 
            src={data.backdropUrl} 
            alt={data.title} 
            className="w-full h-full object-cover opacity-60"
          />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-background via-background/80 to-transparent" />
        <div className="absolute inset-0 bg-gradient-to-r from-background via-background/50 to-transparent" />
      </div>

      <div className="container mx-auto px-4 -mt-32 md:-mt-64 relative z-10 max-w-7xl">
        <div className="flex flex-col md:flex-row gap-8 lg:gap-12">

          {/* Poster Sidebar */}
          <div className="w-48 md:w-72 shrink-0 flex flex-col gap-6">
            <div className="aspect-[2/3] rounded-xl overflow-hidden shadow-2xl border border-white/10 bg-zinc-900">
              {data.posterUrl ? (
                <img src={data.posterUrl} alt={data.title} className="w-full h-full object-cover" />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-zinc-600">No Poster</div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col gap-3">
              {data.isReleased ? (
                <>
                  {availChecking || linkAvailable === null ? (
                    <Button disabled className="w-full h-12 bg-zinc-800 text-zinc-400 font-bold text-lg">
                      Checking availability…
                    </Button>
                  ) : linkAvailable ? (
                    <Button asChild className="w-full bg-primary hover:bg-primary/90 text-white font-bold h-12 text-lg shadow-lg shadow-primary/20">
                      <Link href={`/watch?${new URLSearchParams({
                        type: scraperSource,
                        source: scraperSource,
                        id: String(id),
                        title: data.title || "",
                        ...(isTv ? { season: "1", episode: "1" } : {}),
                        back: `/title/${type}/${id}`,
                      }).toString()}`}>
                        <Play className="w-5 h-5 mr-2 fill-current" /> Watch Now
                      </Link>
                    </Button>
                  ) : (
                    <RequestBell
                      contentId={String(id)}
                      contentType={type === "series" ? "series" : type}
                      title={data.title ?? ""}
                      posterUrl={data.posterUrl ?? undefined}
                      onFound={() => setLinkAvailable(true)}
                    />
                  )}

                  <WatchlistButton
                    contentId={String(id)}
                    contentType={type}
                    title={data.title ?? ""}
                    posterUrl={data.posterUrl ?? undefined}
                  />
                </>
              ) : (
                <Show when="signed-in" fallback={<Button disabled className="w-full h-12 bg-zinc-800 text-zinc-400">Sign in to set reminder</Button>}>
                  {reminded ? (
                    <Button
                      disabled
                      className="w-full bg-emerald-600 hover:bg-emerald-600 text-white font-bold h-12 text-lg shadow-lg shadow-emerald-600/20 cursor-default"
                    >
                      <Bell className="w-5 h-5 mr-2 fill-current" /> Reminder on
                    </Button>
                  ) : (
                    <Button
                      onClick={handleRemindMe}
                      disabled={remindBusy || createReminder.isPending}
                      className="w-full bg-white text-black hover:bg-zinc-200 font-bold h-12 text-lg shadow-lg shadow-white/10"
                    >
                      <Bell className="w-5 h-5 mr-2" />
                      {remindBusy ? "Saving…" : "Remind Me"}
                    </Button>
                  )}
                </Show>
              )}
            </div>

            {/* Meta facts sidebar */}
            <div className="bg-zinc-900/50 rounded-xl p-5 border border-white/5 space-y-4">
              {data.status && (
                <div>
                  <p className="text-xs text-zinc-500 uppercase font-semibold">Status</p>
                  <p className="font-medium text-zinc-200">{data.status}</p>
                </div>
              )}
              {data.releaseDate && (
                <div>
                  <p className="text-xs text-zinc-500 uppercase font-semibold">Release Date</p>
                  <p className="font-medium text-zinc-200">{format(new Date(data.releaseDate), 'MMMM d, yyyy')}</p>
                </div>
              )}
            </div>
          </div>

          {/* Main Content Info */}
          <div className="flex-1 flex flex-col gap-6 pt-4 md:pt-16">
            <div className="flex flex-col gap-2">
              <h1 className="text-4xl md:text-5xl lg:text-6xl font-display font-bold tracking-tight text-white leading-tight">
                {data.title}
              </h1>
              {data.tagline && (
                <p className="text-xl md:text-2xl text-zinc-400 font-display italic">"{data.tagline}"</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-sm font-medium">
              {data.rating && (
                <div className="flex items-center gap-1 bg-yellow-500/10 text-yellow-500 px-3 py-1 rounded-full border border-yellow-500/20">
                  <Star className="w-4 h-4 fill-yellow-500" />
                  <span>{data.rating.toFixed(1)}</span>
                </div>
              )}
              {data.runtime && (
                <div className="flex items-center gap-1 text-zinc-400">
                  <Clock className="w-4 h-4" />
                  <span>{data.runtime} min</span>
                </div>
              )}
              {data.year && (
                <div className="flex items-center gap-1 text-zinc-400">
                  <CalendarIcon className="w-4 h-4" />
                  <span>{data.year}</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-2">
              {data.genres?.map(g => (
                <Badge key={g} variant="secondary" className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 border-transparent">
                  {g}
                </Badge>
              ))}
            </div>

            <div className="max-w-3xl mt-4">
              <h3 className="text-lg font-bold font-display text-white mb-2">Overview</h3>
              <p className="text-zinc-400 leading-relaxed text-lg">
                {data.overview || "No overview available."}
              </p>
            </div>

            {/* Trailer */}
            {data.trailerUrl && (
              <div className="mt-8">
                <h3 className="text-lg font-bold font-display text-white mb-4">Trailer</h3>
                <div className="aspect-video w-full max-w-3xl rounded-xl overflow-hidden bg-black border border-white/10 shadow-2xl">
                  <iframe 
                    src={data.trailerUrl.replace('watch?v=', 'embed/')} 
                    title="Trailer"
                    className="w-full h-full"
                    allowFullScreen
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                  />
                </div>
              </div>
            )}

            {/* Cast */}
            {data.cast && data.cast.length > 0 && (
              <div className="mt-8">
                <h3 className="text-lg font-bold font-display text-white mb-4">Top Cast</h3>
                <div className="flex overflow-x-auto gap-4 pb-4 hide-scrollbar">
                  {data.cast.map((member, i) => (
                    <div key={i} className="flex-shrink-0 w-24 md:w-32 flex flex-col gap-2">
                      <div className="aspect-[2/3] rounded-lg bg-zinc-800 overflow-hidden border border-white/5">
                        {member.profileUrl ? (
                          <img src={member.profileUrl} alt={member.name} className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-zinc-600">?</div>
                        )}
                      </div>
                      <div className="flex flex-col">
                        <span className="text-sm font-semibold text-zinc-200 line-clamp-1">{member.name}</span>
                        <span className="text-xs text-zinc-500 line-clamp-1">{member.character}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Anime / series: season + episode selection */}
            {isTv && seasons.length > 0 && (
              <div className="mt-8 space-y-4">
                <div className="flex items-center gap-2">
                  <ListVideo className="w-5 h-5 text-primary" />
                  <h3 className="text-lg font-bold font-display text-white">Seasons & Episodes</h3>
                  {(data as any).numberOfSeasons != null && (
                    <span className="text-xs text-zinc-500">
                      {(data as any).numberOfSeasons} season{(data as any).numberOfSeasons === 1 ? "" : "s"}
                      {(data as any).numberOfEpisodes != null ? ` · ${(data as any).numberOfEpisodes} eps` : ""}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {seasons.map((s) => {
                    const active = (activeSeason?.seasonNumber ?? seasons[0].seasonNumber) === s.seasonNumber;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelectedSeason(s.seasonNumber)}
                        className={
                          active
                            ? "px-3 py-1.5 rounded-full text-sm font-medium bg-primary text-primary-foreground"
                            : "px-3 py-1.5 rounded-full text-sm font-medium bg-zinc-800 text-zinc-300 hover:bg-zinc-700 border border-white/5"
                        }
                      >
                        {s.name}
                        <span className="ml-1.5 text-[10px] opacity-70">{s.episodeCount} ep</span>
                      </button>
                    );
                  })}
                </div>

                {activeSeason && (
                  <div>
                    <p className="text-xs text-zinc-500 mb-3">
                      Select an episode — Watch or Download
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(activeSeason.episodes?.length
                        ? activeSeason.episodes.map((e) => e.episodeNumber)
                        : Array.from({ length: activeSeason.episodeCount }, (_, i) => i + 1)
                      ).map((ep) => {
                        const i = ep - 1;
                        const epLabel = `S${String(activeSeason.seasonNumber).padStart(2, "0")}E${String(ep).padStart(2, "0")}`;
                        const watchParams = new URLSearchParams({
                          type: scraperSource,
                          source: scraperSource,
                          id: String(id),
                          title: String(data.title || ""),
                          season: String(activeSeason.seasonNumber),
                          episode: String(ep),
                          back: `/title/${type}/${id}`,
                        });
                        const dlParams = new URLSearchParams({
                          type: scraperSource,
                          source: scraperSource,
                          id: String(id),
                          title: String(data.title || ""),
                          season: String(activeSeason.seasonNumber),
                          episode: String(ep),
                          poster: data.posterUrl ?? "",
                          back: `/title/${type}/${id}`,
                        });
                        return (
                          <div
                            key={ep}
                            className="flex items-center gap-2 bg-zinc-900 px-3 py-2.5 rounded-lg border border-white/5"
                          >
                            <span className="text-sm font-medium text-zinc-200 flex-1 min-w-0 truncate">
                              Episode {ep}
                            </span>
                            <Link
                              href={`/watch?${watchParams.toString()}`}
                              className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-md bg-primary/15 text-primary hover:bg-primary/25"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" /> Watch
                            </Link>
                            <Link
                              href={`/download?${dlParams.toString()}`}
                              className="inline-flex items-center gap-1 text-xs font-bold px-2.5 py-1.5 rounded-md bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-white"
                            >
                              <Download className="w-3.5 h-3.5" /> DL
                            </Link>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Movies: quality download packs */}
            {type === "movie" && data.isReleased && data.downloadLinks && data.downloadLinks.length > 0 && (
              <div className="mt-8">
                <h3 className="text-lg font-bold font-display text-white mb-1">Downloads</h3>
                <p className="text-xs text-zinc-500 mb-4">Resolves a direct file when available</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {data.downloadLinks.map((link: any, i: number) => {
                    // Nkiri resolves the real file — do not pass Curious CDN urls
                    const params = new URLSearchParams({
                      title: data.title,
                      quality: link.quality,
                      size: link.size ?? "",
                      format: link.format ?? "MKV",
                      id: String(id),
                      year: data.year != null ? String(data.year) : "",
                      poster: data.posterUrl ?? "",
                      back: `/title/${data.type}/${data.id}`,
                    });
                    return (
                      <Link
                        key={i}
                        href={`/download?${params.toString()}`}
                        className="flex items-center justify-between bg-zinc-900 hover:bg-zinc-800 p-4 rounded-xl border border-white/5 transition-all group hover:border-primary/30 hover:shadow-lg hover:shadow-primary/5"
                      >
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-white group-hover:text-primary transition-colors">{link.quality}</span>
                            {(link.seeds ?? 0) > 0 && (
                              <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-500/10 text-green-400 border border-green-500/20 font-medium">
                                {link.seeds} seeds
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-zinc-500">{link.format} • {link.size}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Zap className="w-4 h-4 text-zinc-600 group-hover:text-primary transition-colors" />
                          <Download className="w-5 h-5 text-zinc-400 group-hover:text-primary transition-colors" />
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </div>
            )}

          </div>
        </div>

        <div className="mt-20">
          <AdSlot />
        </div>

        {/* Similar Titles */}
        {data.similar && data.similar.length > 0 && (
          <div className="mt-12">
            <h3 className="text-2xl font-display font-bold text-white mb-6">You Might Also Like</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4 md:gap-6">
              {data.similar.map(item => (
                <ContentCard key={item.id} item={item} />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}