/**
 * Shared Postgres pool for ESM api-server (Vercel).
 * Do NOT import @workspace/db — it does not resolve in production.
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let pool: any = null;

export async function getPool() {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) return null;
  try {
    const pg = require("pg") as { Pool: new (c: object) => any; default?: { Pool: new (c: object) => any } };
    const Pool = pg.Pool || pg.default?.Pool;
    if (!Pool) return null;
    pool = new Pool({
      connectionString: url,
      ssl: String(url).includes("localhost") ? false : { rejectUnauthorized: false },
    });
    return pool;
  } catch (e: any) {
    console.warn("[db] pg unavailable:", e?.message || e);
    return null;
  }
}

export function adminIds(): Set<string> {
  return new Set(
    (process.env.ADMIN_USER_IDS || process.env.ADMIN_IDS || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  );
}
