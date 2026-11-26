import express, { Request, Response } from 'express';
import { z } from 'zod';
import { requireUser } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { User } from '../models/User';

import { sendError } from '../utils/httpError';
const router = express.Router();

/**
 * @swagger
 * components:
 *   schemas:
 *     User:
 *       type: object
 *       required:
 *         - clerkId
 *         - email
 *       properties:
 *         id:
 *           type: string
 *           description: The auto-generated id of the user
 *         clerkId:
 *           type: string
 *           description: The Clerk user id
 *         email:
 *           type: string
 *           description: The user email
 *         name:
 *           type: string
 *           description: The user name
 *         role:
 *           type: string
 *           enum: [user, driver, admin]
 *           description: The user role
 *         isVerifiedDriver:
 *           type: boolean
 *           description: If the user is a verified driver
 */

/**
 * @swagger
 * tags:
 *   name: Users
 *   description: User Management API
 */

/**
 * @swagger
 * /api/users/sync:
 *   post:
 *     summary: Sync User from Clerk to MongoDB
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               email:
 *                 type: string
 *               name:
 *                 type: string
 *     responses:
 *       200:
 *         description: The synced user
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/User'
 *
 * /api/users/me:
 *   get:
 *     summary: Get current user profile
 *     tags: [Users]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The current user profile
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/User'
 */

// Sync user from Clerk to MongoDB
const syncBody = z.object({
  email: z.string().email().max(254),
  name: z.string().max(100).nullish(),
});

router.post('/sync', requireUser, validate({ body: syncBody }), async (req: any, res: Response) => {
  try {
    const userId = req.userId!;
    const { email, name } = req.body as z.infer<typeof syncBody>;

    let user = await User.findOne({ clerkId: userId });

    if (!user) {
      user = new User({
        clerkId: userId,
        email,
        name,
      });
      await user.save();
    } else {
        // Update user info if needed
        if (email) user.email = email;
        if (name) user.name = name;
        await user.save();
    }

    res.json(user);
  } catch (error) {
    sendError(res, error, 'Server error');
  }
});

// Get current user profile
router.get('/me', requireUser, async (req: any, res: Response) => {
    try {
        const userId = req.userId!;
        const user = await User.findOne({ clerkId: userId });
        if (!user) {
            return res.status(404).json({ error: 'User not found' });
        }
        res.json(user);
    } catch (error) {
        sendError(res, error, 'Server error');
    }
});

export default router;
