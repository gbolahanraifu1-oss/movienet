import { registerMedia } from "./lib/media.js";
import express from "express";
import cors from "cors";
import { clerkMiddleware } from "@clerk/express";
import pinoHttp from "pino-http";
import type { IncomingMessage, ServerResponse } from "node:http";
import router from "./routes/index.js";
import { logger } from "./lib/logger.js";
import { CLERK_PROXY_PATH, clerkProxyMiddleware } from "./middlewares/clerkProxyMiddleware.js";

// ✅ FIX 1: Added `.js` extensions to these 4 relative imports
import watchlist from "./routes/watchlist.js";
import reminders from "./routes/reminders.js";
import badges from "./routes/badges.js";
import supportThread from "./routes/support-thread.js"; 

const app = express();

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req: IncomingMessage) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res: ServerResponse) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);

// Clerk Frontend API proxy must run before body parsers so authentication
// requests and callbacks are forwarded untouched in production.
app.use(CLERK_PROXY_PATH, clerkProxyMiddleware());

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ✅ FIX 2: Clerk Middleware moved BEFORE the routes
// This ensures `req.auth` is populated before any `requireAuth` checks run.
const clerkPublishableKey =
  process.env.CLERK_PUBLISHABLE_KEY ?? process.env.VITE_CLERK_PUBLISHABLE_KEY;
app.use(clerkMiddleware({ publishableKey: clerkPublishableKey }));

// Mount your custom routes (now auth context is ready)
app.use(watchlist);
app.use(reminders);
app.use(badges);
app.use(supportThread);

// Nkiri download proxy
registerMedia(app);

app.use("/api", router);

export default app;