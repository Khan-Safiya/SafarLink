import express, { Request, Response } from 'express';
import { z } from 'zod';
import { requireUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import Ride from '../models/Ride';

import { sendError } from '../utils/httpError';
import { escapeRegex } from '../utils/text';
const router = express.Router();

const listQuery = z.object({
  to: z.string().max(200).optional(),
  womenOnly: z.enum(['true', 'false']).optional(),
});

const rideBody = z.object({
  driverName: z.string().min(1).max(100),
  vehicleType: z.enum(['car', 'bike', 'scooter']),
  from: z.string().min(1).max(200),
  to: z.string().min(1).max(200),
  departureTime: z.coerce.date(),
  availableSeats: z.coerce.number().int().min(1).max(6),
  costPerSeat: z.coerce.number().min(0).max(10_000).default(0),
  womenOnly: z.boolean().default(false),
});

/**
 * @swagger
 * components:
 *   schemas:
 *     Ride:
 *       type: object
 *       required:
 *         - driverId
 *         - driverName
 *         - from
 *         - to
 *         - departureTime
 *         - costPerSeat
 *       properties:
 *         id:
 *           type: string
 *           description: The auto-generated id of the ride
 *         driverId:
 *           type: string
 *           description: The driver's user id
 *         driverName:
 *           type: string
 *           description: The driver's name
 *         vehicleType:
 *           type: string
 *           description: Type of vehicle
 *         from:
 *           type: string
 *           description: Starting point
 *         to:
 *           type: string
 *           description: Destination
 *         departureTime:
 *           type: string
 *           format: date-time
 *           description: Departure time
 *         availableSeats:
 *           type: number
 *           description: Number of available seats
 *         costPerSeat:
 *           type: number
 *           description: Cost per seat
 *         womenOnly:
 *           type: boolean
 *           description: If the ride is for women only
 *         status:
 *           type: string
 *           enum: [active, completed, cancelled]
 *           description: Status of the ride
 */

/**
 * @swagger
 * tags:
 *   name: Rides
 *   description: Ride Pooling API
 */

/**
 * @swagger
 * /api/rides:
 *   post:
 *     summary: Create a new ride (Driver)
 *     tags: [Rides]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/Ride'
 *     responses:
 *       201:
 *         description: The created ride
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Ride'
 *   get:
 *     summary: Get available rides
 *     tags: [Rides]
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: to
 *         schema:
 *           type: string
 *         description: Filter by destination
 *       - in: query
 *         name: womenOnly
 *         schema:
 *           type: boolean
 *         description: Filter for women-only rides
 *     responses:
 *       200:
 *         description: List of available rides
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 $ref: '#/components/schemas/Ride'
 */

// Post a new ride (Driver)
router.post('/', requireUser, validate({ body: rideBody }), async (req: Request, res: Response) => {
  try {
    const savedRide = await Ride.create({ ...(req.body as z.infer<typeof rideBody>), driverId: req.userId });
    res.status(201).json(savedRide);
  } catch (err) {
    sendError(res, err, 'Failed to create ride');
  }
});

// Get available rides (Rider)
// Filters: to (destination), womenOnly, minSeats
router.get('/', requireUser, validate({ query: listQuery }), async (_req: Request, res: Response) => {
  try {
    const { to, womenOnly } = res.locals.query as z.infer<typeof listQuery>;

    const query: Record<string, unknown> = { status: 'active', availableSeats: { $gt: 0 } };

    if (to) {
        query.to = { $regex: escapeRegex(to), $options: 'i' };
    }

    if (womenOnly === 'true') {
        query.womenOnly = true;
    }

    const rides = await Ride.find(query).sort({ departureTime: 1 });
    res.json(rides);
  } catch (err) {
    sendError(res, err, 'Failed to fetch rides');
  }
});

export default router;
