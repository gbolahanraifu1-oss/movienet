import { Router } from "express";

interface SitemapItem {
  id?: string | number;
  slug?: string;
}

interface SitemapResponse {
  header: (field: string, value: string) => unknown;
  send: (body?: unknown) => unknown;
  status: (code: number) => { end: () => unknown };
}

const router = Router();
const BASE_URL = "https://movienet.dpdns.org";

router.get("/sitemap.xml", async (_req: unknown, res: SitemapResponse) => {
  try {
    const staticRoutes = [
      { path: "/", freq: "daily", priority: "1.0" },
      { path: "/movies", freq: "daily", priority: "0.9" },
      { path: "/series", freq: "daily", priority: "0.9" },
      { path: "/anime", freq: "daily", priority: "0.9" },
      { path: "/sports", freq: "hourly", priority: "0.9" },
      { path: "/trending", freq: "daily", priority: "0.8" },
      { path: "/calendar", freq: "daily", priority: "0.7" },
    ];

    let urls = staticRoutes
      .map(
        (r) => `
  <url>
    <loc>${BASE_URL}${r.path}</loc>
    <changefreq>${r.freq}</changefreq>
    <priority>${r.priority}</priority>
  </url>`
      )
      .join("");

    // Replace with your actual typed service/DB calls
    const [movies, series, anime] = await Promise.allSettled([
      Promise.resolve([] as SitemapItem[]), // e.g. getMovies()
      Promise.resolve([] as SitemapItem[]), // e.g. getSeries()
      Promise.resolve([] as SitemapItem[]), // e.g. getAnime()
    ]);

    const addItems = (
      result: PromiseSettledResult<SitemapItem[]>,
      type: string
    ): string => {
      if (result.status !== "fulfilled" || !Array.isArray(result.value)) {
        return "";
      }
      return result.value
        .map((item) => {
          const slug = item.slug ?? item.id;
          if (!slug) return "";
          return `
  <url>
    <loc>${BASE_URL}/${type}/${slug}</loc>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`;
        })
        .join("");
    };

    urls += addItems(movies, "movies");
    urls += addItems(series, "series");
    urls += addItems(anime, "anime");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}
</urlset>`;

    res.header("Content-Type", "application/xml");
    res.send(xml);
  } catch (err) {
    console.error("Sitemap error:", err);
    res.status(500).end();
  }
});

export default router;
