import { Router } from "express";
import animeRouter from "./anime.js";
import seriesRouter from "./series.js";
import calendarRouter from "./calendar.js";
import contactRouter from "./contact.js";
import healthRouter from "./health.js";
import moviesRouter from "./movies.js";
import remindersRouter from "./reminders.js";
import searchRouter from "./search.js";
import sportsRouter from "./sports.js";
import trendingRouter from "./trending.js";
import adminRouter from "./adminRoutes.js";
import supportRouter from "./support.js";
import watchlistRouter from "./watchlist.js";
import badgesRouter from "./badges.js";
import supportThreadRouter from "./support-thread.js";

const router = Router();

router.use(healthRouter);
router.use(animeRouter);
router.use(seriesRouter);
router.use(calendarRouter);
router.use(contactRouter);
router.use(moviesRouter);
router.use(remindersRouter);
router.use(searchRouter);
router.use(sportsRouter);
router.use(trendingRouter);
router.use(adminRouter);
router.use(supportRouter);
router.use(watchlistRouter);
router.use(badgesRouter);
router.use(supportThreadRouter);

export default router;
