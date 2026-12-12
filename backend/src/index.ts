import "dotenv/config";
import express from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";

// Fail fast if critical secrets are missing or still at default
if (!process.env.JWT_SECRET || process.env.JWT_SECRET === "change-this-secret-in-production") {
  console.error("FATAL: JWT_SECRET is not set or is using the insecure default. Set a strong secret in .env.");
  process.exit(1);
}

import authRoutes from "./routes/auth";
import contestRoutes from "./routes/contests";
import mockRoutes from "./routes/mocks";
import adminRoutes from "./routes/admin";
import adminDrillRoutes from "./routes/adminDrills";
import uploadRoutes from "./routes/upload";
import ratingRoutes from "./routes/rating";
import profileRoutes from "./routes/profile";
import followRoutes from "./routes/follows";
import reportRoutes from "./routes/reports";
import bookmarkRoutes from "./routes/bookmarks";
import practiceRoutes from "./routes/practice";
import drillRoutes from "./routes/drills";
import recoveryRoutes from "./routes/recovery";
import skillTreeRoutes from "./routes/skillTree";
import statsRoutes from "./routes/stats";
import communityRoutes from "./routes/community";
import notificationRoutes from "./routes/notifications";
import seoRoutes from "./routes/seo";
import prisma from "./lib/prisma";
import { computeFingerprint } from "./lib/fingerprint";
import { startContestNotifier } from "./lib/contestNotifier";
import { startDifficultyCalibration } from "./lib/drills/calibrateDifficulty";

// Backfill fingerprints for any questions missing one (pre-dedup rows).
async function backfillFingerprints() {
  const rows = await prisma.question.findMany({
    where: { fingerprint: null },
    select: { id: true, text: true, optionA: true, optionB: true, optionC: true, optionD: true },
  });
  if (rows.length === 0) return;
  for (const q of rows) {
    const fingerprint = computeFingerprint(q.text, [q.optionA, q.optionB, q.optionC, q.optionD]);
    await prisma.question.update({ where: { id: q.id }, data: { fingerprint } });
  }
  console.log(`Backfilled fingerprints for ${rows.length} question(s).`);
}

const app = express();

const allowedOrigins = (process.env.CORS_ORIGIN || "http://localhost:5173,http://localhost:5174").split(",");
app.use(cors({ origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)) }));
app.use(express.json());

// nginx is the only thing in front of us, and it sets X-Forwarded-For. Without
// this, Express ignores that header and req.ip is the proxy's own address —
// identical for every visitor — so the rate limiters below share ONE bucket
// across the entire site and a handful of sign-ins locks everybody out.
//
// The value is 1, not `true`: trust exactly one hop. Trusting all hops would
// let a client prepend its own X-Forwarded-For and pick a fresh bucket per
// request, which is worse than no limiter at all.
app.set("trust proxy", 1);

// Rate limiters
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many attempts, please try again later." },
  // GET /auth/me is a session read, not an attempt: the verification banner
  // fires it on every page that renders the navbar. Counting it meant a user
  // could exhaust their own login budget just by browsing ~20 pages.
  skip: (req) => req.method === "GET" && req.path === "/me",
});

const submitLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many submission attempts." },
});

// Community writes are user-generated content, so cap the posting rate to
// blunt spam. Reads (GET) are left alone.
const communityWriteLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  // Votes are exempt: they're idempotent per target, and someone reading
  // through the feed can legitimately cast a lot of them in a short spell.
  skip: (req) => req.method === "GET" || req.path.endsWith("/vote"),
  message: { error: "You're posting too fast, please slow down." },
});

// Daily drills are read far more often than they are written: the dashboard
// card, the room, a question at a time. The cap is sized for a candidate
// working through a fifteen-question session at speed — answer, read the
// solution, next — with room for the page reloads and the second tab that
// come with it, and is well under what a client could manage by hand.
//
// It is a load guard, not an integrity one: answering twice is already
// impossible, because an attempt is one row per drill question.
const drillLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Slow down a moment — too many drill requests." },
});

// Free practice is three queries a page — a count, a page of questions and a
// bookmark lookup — and an account can page through the whole open bank. This
// is a load guard, not an anti-scraping measure: the bank being readable is
// the feature, and the answer keys it hands out are only ever for questions
// no live contest or unpublished mock depends on. What it stops is one client
// hammering the endpoint faster than any human reading a question could.
const practiceLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 150,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Slow down a moment — too many practice requests." },
});

app.get("/health", (_req, res) => res.json({ ok: true }));

app.use("/auth", authLimiter, authRoutes);
app.use("/contests/:id/submit", submitLimiter);
app.use("/contests", contestRoutes);
app.use("/mocks", mockRoutes);
app.use("/admin/upload", uploadRoutes);
// Before the catch-all admin router, so /admin/drills/* reaches its own
// handlers rather than falling through to a 404 inside admin.ts.
app.use("/admin/drills", adminDrillRoutes);
app.use("/admin", adminRoutes);
app.use("/ratings", ratingRoutes);
app.use("/profile", profileRoutes);
app.use("/follows", followRoutes);
app.use("/reports", reportRoutes);
app.use("/bookmarks", bookmarkRoutes);
app.use("/practice", practiceLimiter, practiceRoutes);
app.use("/drills", drillLimiter, drillRoutes);
// Intelligent Upsolving. Behind the same limiter as drills: it is the same
// kind of traffic — one authenticated candidate answering questions — and
// the same reveal rules apply to its responses.
app.use("/recovery", drillLimiter, recoveryRoutes);

// The skill tree. Read-only and built from data the other features write,
// so it has no limiter of its own beyond the global one.
app.use("/skill-tree", skillTreeRoutes);
app.use("/stats", statsRoutes);
app.use("/community", communityWriteLimiter, communityRoutes);
app.use("/notifications", notificationRoutes);
// Served at the API origin; nginx proxies rankarenas.com/sitemap.xml here.
app.use("/", seoRoutes);

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  process.exit(1);
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));

// Contest announcements and start reminders. A sweep rather than a cron
// container: the work is idempotent at the database level, so the only thing
// a second replica costs is a wasted query, and a restart is not a gap.
startContestNotifier();

// Question difficulty, recomputed from how candidates actually perform.
// Same shape and the same reasoning: no scheduler in this deployment, and a
// pass is a pure function of the stored attempts, so running it twice is
// harmless and missing one is not a gap.
startDifficultyCalibration();

// One-time backfill: compute fingerprints for questions added before the
// dedup feature existed. Idempotent — only touches rows with NULL fingerprint.
backfillFingerprints().catch((e) => console.error("Fingerprint backfill failed:", e));
