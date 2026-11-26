import express, { Request, Response } from 'express';
import crypto from 'crypto';
import { z } from 'zod';
import JourneyFeedback from '../models/JourneyFeedback';
import UserFeedbackStats, { LOYALTY_MILESTONES, MILESTONE_DISCOUNT_PCT } from '../models/UserFeedbackStats';
import { requireUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { HttpError, sendError } from '../utils/httpError';
import { escapeRegex } from '../utils/text';

const router = express.Router();

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateCouponCode(milestone: number): string {
  return `SAFARLINK${milestone}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function couponExpiryDate(): Date {
  const d = new Date();
  d.setMonth(d.getMonth() + 3); // 3-month expiry
  return d;
}

const nextMilestoneAfter = (total: number) => LOYALTY_MILESTONES.find((m) => m > total) ?? null;

/**
 * Mints a coupon for the highest milestone the user has crossed but not yet been rewarded for.
 * The `earnedMilestones: { $ne }` guard makes concurrent submissions mint it at most once.
 */
async function mintMilestoneCoupon(userId: string, total: number) {
  const milestone = [...LOYALTY_MILESTONES].reverse().find((m) => total >= m);
  if (!milestone) return null;
  const coupon = {
    code: generateCouponCode(milestone),
    discountPct: MILESTONE_DISCOUNT_PCT,
    milestone,
    earned: new Date(),
    expiresAt: couponExpiryDate(),
    used: false,
  };
  const updated = await UserFeedbackStats.findOneAndUpdate(
    { userId, earnedMilestones: { $ne: milestone } },
    { $push: { earnedMilestones: milestone, availableCoupons: coupon } },
  );
  return updated ? { milestone, coupon: { code: coupon.code, discountPct: coupon.discountPct, expiresAt: coupon.expiresAt } } : null;
}

const rating = z.number().int().min(1).max(5);

const journeyBody = z.object({
  journeyId: z.string().min(1).max(200),
  journeyType: z.enum(['bus', 'metro', 'auto', 'pool', 'walk']),
  origin: z.string().min(1).max(200),
  destination: z.string().min(1).max(200),
  routeAccuracy: rating,
  comfortRating: rating,
  waitTimeRating: rating,
  overallRating: rating,
  journeyTimeMatch: z.boolean(),
  fareMatch: z.boolean(),
  actualJourneyMinutes: z.number().nonnegative().optional(),
  estimatedJourneyMinutes: z.number().nonnegative().optional(),
  actualFare: z.number().nonnegative().optional(),
  estimatedFare: z.number().nonnegative().optional(),
  comment: z.string().max(500).optional(),
  hasDriverFeedback: z.boolean().default(false),
  driverId: z.string().optional(),
  driverName: z.string().optional(),
  driverPunctuality: rating.optional(),
  driverBehavior: rating.optional(),
  vehicleCondition: rating.optional(),
  driverOverallRating: rating.optional(),
});

// ── POST /api/feedback/journey ────────────────────────────────────────────────
// Submit journey feedback; returns loyalty milestone progress.
router.post('/journey', requireUser, validate({ body: journeyBody }), async (req: Request, res: Response) => {
  try {
    const body = req.body as z.infer<typeof journeyBody>;
    const userId = req.userId!;
    const feedback = await JourneyFeedback.create({ ...body, userId });

    const stats = await UserFeedbackStats.findOneAndUpdate(
      { userId },
      {
        $inc: {
          totalFeedbacks: 1,
          routeAccuracySum: body.routeAccuracy,
          comfortSum: body.comfortRating,
          waitTimeSum: body.waitTimeRating,
          fareMatchCount: body.fareMatch ? 1 : 0,
          timeMatchCount: body.journeyTimeMatch ? 1 : 0,
        },
        $set: { updatedAt: new Date() },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );

    const total = stats!.totalFeedbacks;
    const newMilestone = await mintMilestoneCoupon(userId, total);
    const next = nextMilestoneAfter(total);

    return res.status(201).json({
      feedback: feedback._id,
      totalFeedbacks: total,
      newMilestone,
      nextMilestone: next,
      feedbacksUntilNext: next ? next - total : 0,
    });
  } catch (err: any) {
    return sendError(res, err);
  }
});

// ── GET /api/feedback/stats/me ────────────────────────────────────────────────
// The caller's stats, unused coupons and progress to the next milestone.
router.get('/stats/me', requireUser, async (req: Request, res: Response) => {
  try {
    const stats = await UserFeedbackStats.findOne({ userId: req.userId });
    if (!stats) {
      return res.json({
        totalFeedbacks: 0,
        earnedMilestones: [],
        availableCoupons: [],
        nextMilestone: LOYALTY_MILESTONES[0],
        feedbacksUntilNext: LOYALTY_MILESTONES[0],
        progressPct: 0,
      });
    }
    const n = stats.totalFeedbacks;
    const next = nextMilestoneAfter(n);
    const prev = [...LOYALTY_MILESTONES].reverse().find((m) => m <= n) ?? 0;
    const avg = (sum: number) => (n > 0 ? +(sum / n).toFixed(2) : 0);
    const pct = (count: number) => (n > 0 ? Math.round((count / n) * 100) : 0);

    return res.json({
      totalFeedbacks: n,
      earnedMilestones: stats.earnedMilestones,
      availableCoupons: stats.availableCoupons.filter((c: any) => !c.used),
      nextMilestone: next,
      feedbacksUntilNext: next ? next - n : 0,
      progressPct: next ? Math.round(((n - prev) / (next - prev)) * 100) : 100,
      averages: {
        routeAccuracy: avg(stats.routeAccuracySum),
        comfort: avg(stats.comfortSum),
        waitTime: avg(stats.waitTimeSum),
        fareMatchRate: pct(stats.fareMatchCount),
        timeMatchRate: pct(stats.timeMatchCount),
      },
    });
  } catch (err: any) {
    return sendError(res, err);
  }
});

// ── GET /api/feedback/route-accuracy ──────────────────────────────────────────
// Aggregated accuracy by journey type (public, no personal data).
const accuracyQuery = z.object({
  origin: z.string().max(200).optional(),
  destination: z.string().max(200).optional(),
  journeyType: z.enum(['bus', 'metro', 'auto', 'pool', 'walk']).optional(),
});

router.get('/route-accuracy', validate({ query: accuracyQuery }), async (_req: Request, res: Response) => {
  try {
    const { origin, destination, journeyType } = res.locals.query as z.infer<typeof accuracyQuery>;
    const match: Record<string, unknown> = {};
    if (origin) match.origin = { $regex: escapeRegex(origin), $options: 'i' };
    if (destination) match.destination = { $regex: escapeRegex(destination), $options: 'i' };
    if (journeyType) match.journeyType = journeyType;

    const agg = await JourneyFeedback.aggregate([
      { $match: match },
      {
        $group: {
          _id: '$journeyType',
          avgRouteAccuracy: { $avg: '$routeAccuracy' },
          avgComfort: { $avg: '$comfortRating' },
          avgWaitTime: { $avg: '$waitTimeRating' },
          fareMatchRate: { $avg: { $cond: ['$fareMatch', 1, 0] } },
          timeMatchRate: { $avg: { $cond: ['$journeyTimeMatch', 1, 0] } },
          count: { $sum: 1 },
        },
      },
      { $sort: { avgRouteAccuracy: -1 } },
    ]);
    return res.json(agg);
  } catch (err: any) {
    return sendError(res, err);
  }
});

// ── POST /api/feedback/use-coupon ─────────────────────────────────────────────
// Redeems one of the caller's coupons. The conditional update makes double-redemption impossible.
router.post(
  '/use-coupon',
  requireUser,
  validate({ body: z.object({ code: z.string().min(1).max(64) }) }),
  async (req: Request, res: Response) => {
    try {
      const { code } = req.body as { code: string };
      const userId = req.userId!;
      const stats = await UserFeedbackStats.findOne({ userId });
      const coupon = stats?.availableCoupons.find((c: any) => c.code === code && !c.used);
      if (!coupon) throw new HttpError(404, 'Coupon not found or already used.');
      if (new Date() > coupon.expiresAt) throw new HttpError(400, 'Coupon has expired.');

      const redeemed = await UserFeedbackStats.findOneAndUpdate(
        { userId, availableCoupons: { $elemMatch: { code, used: false } } },
        {
          $pull: { availableCoupons: { code } },
          $push: { usedCoupons: { ...(coupon as any).toObject(), used: true } },
        },
      );
      if (!redeemed) throw new HttpError(404, 'Coupon not found or already used.');

      return res.json({ success: true, discountPct: coupon.discountPct });
    } catch (err: any) {
      return sendError(res, err);
    }
  },
);

// ── GET /api/feedback/history/me ──────────────────────────────────────────────
router.get('/history/me', requireUser, async (req: Request, res: Response) => {
  try {
    const feedbacks = await JourneyFeedback.find({ userId: req.userId }).sort({ createdAt: -1 }).limit(20);
    return res.json(feedbacks);
  } catch (err: any) {
    return sendError(res, err);
  }
});

// ── GET /api/feedback/wall ────────────────────────────────────────────────────
// Latest community feedback. User ids are never exposed; `isOwn` marks the caller's own entries.
router.get('/wall', async (req: Request, res: Response) => {
  try {
    const feedbacks = await JourneyFeedback.find().sort({ createdAt: -1 }).limit(20).lean();
    return res.json(
      feedbacks.map(({ userId, ...rest }) => ({ ...rest, isOwn: !!req.userId && userId === req.userId })),
    );
  } catch (err: any) {
    return sendError(res, err);
  }
});

export default router;
