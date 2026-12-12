import { Router, type Request, type Response } from "express";

const router = Router();
const BASE_URL = (process.env.PUBLIC_SITE_URL || "https://movienet.dpdns.org").replace(
  /\/+$/,
  ""
);
const TMDB_KEY = process.env.TMDB_API_KEY || process.env.VITE_TMDB_API_KEY || "";

type UrlRow = { path: string; freq: string; priority: string };

const STATIC: UrlRow[] = [
  { path: "/", freq: "daily", priority: "1.0" },
  { path: "/movies", freq: "daily", priority: "0.9" },
  { path: "/series", freq: "daily", priority: "0.9" },
  { path: "/anime", freq: "daily", priority: "0.9" },
  { path: "/trending", freq: "daily", priority: "0.8" },
  { path: "/browse", freq: "daily", priority: "0.8" },
  { path: "/sports", freq: "hourly", priority: "0.7" },
  { path: "/calendar", freq: "daily", priority: "0.6" },
  { path: "/about", freq: "monthly", priority: "0.4" },
  { path: "/contact", freq: "monthly", priority: "0.4" },
  { path: "/subscription", freq: "monthly", priority: "0.3" },
];

function urlXml(loc: string, freq: string, priority: string): string {
  return `
  <url>
    <loc>${loc}</loc>
    <changefreq>${freq}</changefreq>
    <priority>${priority}</priority>
  </url>`;
}

async function fetchPages(urlBase: string, pages: number): Promise<number[]> {
  if (!TMDB_KEY) return [];
  const ids: number[] = [];
  const sep = urlBase.includes("?") ? "&" : "?";
  for (let page = 1; page <= pages; page++) {
    try {
      const u = `\( {urlBase} \){sep}api_key=\( {encodeURIComponent(TMDB_KEY)}&page= \){page}`;
      const r = await fetch(u, { signal: AbortSignal.timeout(12000) });
      const text = await r.text();
      let d: { results?: Array<{ id?: number }> } = {};
      try {
        d = JSON.parse(text) as { results?: Array<{ id?: number }> };
      } catch {
        d = {};
      }
      for (const item of d.results || []) {
        if (item?.id) ids.push(Number(item.id));
      }
    } catch {
      break;
    }
  }
  return ids;
}

router.get("/sitemap.xml", async (_req: Request, res: Response): Promise<void> => {
  try {
    let body = "";
    for (const s of STATIC) {
      body += urlXml(`\( {BASE_URL} \){s.path}`, s.freq, s.priority);
    }

    const [movieIds, tvIds, animeIds] = await Promise.all([
      fetchPages("https://api.themoviedb.org/3/movie/popular", 3),
      fetchPages("https://api.themoviedb.org/3/tv/popular", 3),
      fetchPages(
        "https://api.themoviedb.org/3/discover/tv?with_genres=16&sort_by=popularity.desc",
        2
      ),
    ]);

    for (const id of movieIds) {
      body += urlXml(`\( {BASE_URL}/title/movie/ \){id}`, "weekly", "0.7");
    }
    for (const id of tvIds) {
      body += urlXml(`\( {BASE_URL}/title/tv/ \){id}`, "weekly", "0.7");
    }
    for (const id of animeIds) {
      body += urlXml(`\( {BASE_URL}/title/anime/ \){id}`, "weekly", "0.65");
    }

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${body}
</urlset>`;

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.send(xml);
  } catch (err) {
    console.error("Sitemap error:", err);
    res.status(500).end();
  }
});

export default router;