import { randomUUID } from 'crypto';
import type { RequestHandler } from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { createApp, type AppDeps } from '../app';
import { fakeGateway } from './fakeGateway';

let mongo: MongoMemoryServer | null = null;

export async function startDb(): Promise<void> {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
}

export async function stopDb(): Promise<void> {
    await mongoose.disconnect();
    await mongo?.stop();
    mongo = null;
}

export async function clearDb(): Promise<void> {
    const collections = await mongoose.connection.db!.collections();
    await Promise.all(collections.map((c) => c.deleteMany({})));
}

/** Test stand-in for Clerk: trusts the `x-test-user` header. */
export const fakeAuth: RequestHandler = (req, _res, next) => {
    const user = req.get('x-test-user');
    if (user) req.userId = user;
    next();
};

export function makeApp(overrides: Partial<AppDeps> = {}) {
    return createApp({ authenticate: fakeAuth, payments: fakeGateway(), ...overrides });
}

/** Headers for a signed-in test user. Each call carries a fresh Idempotency-Key, like a new client action. */
export const as = (userId: string) => ({ 'x-test-user': userId, 'Idempotency-Key': randomUUID() });
