import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'http';
import type { AddressInfo } from 'net';
import request from 'supertest';
import { Server } from 'socket.io';
import { io as connect, type Socket as ClientSocket } from 'socket.io-client';
import { createApp } from '../app';
import Ride from '../models/Ride';
import SharedAuto from '../models/SharedAuto';
import { setupSocket } from '../socket';
import { socketEmitter } from '../socket/emitter';
import { as, clearDb, fakeAuth, startDb, stopDb } from './helpers';

beforeAll(startDb);
afterAll(stopDb);
beforeEach(clearDb);

let server: http.Server;
let url: string;
let app: ReturnType<typeof createApp>;
const clients: ClientSocket[] = [];

beforeEach(async () => {
    server = http.createServer();
    const io = new Server(server);
    // Fake verifier: the token *is* the user id; "bad" is rejected.
    setupSocket(io, { verify: async (token) => (token && token !== 'bad' ? token : null) });
    app = createApp({ authenticate: fakeAuth, emit: socketEmitter(io) });
    server.on('request', app);
    await new Promise<void>((r) => server.listen(0, r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
    clients.splice(0).forEach((c) => c.close());
    await new Promise<void>((r) => server.close(() => r()));
});

function client(token?: string): ClientSocket {
    const c = connect(url, { auth: token ? { token } : {}, transports: ['websocket'], reconnection: false });
    clients.push(c);
    return c;
}

const connected = (c: ClientSocket) => new Promise<void>((resolve, reject) => {
    c.once('connect', () => resolve());
    c.once('connect_error', reject);
});

/** Resolves with the payload, or with `undefined` if nothing arrives in `ms`. */
const next = <T>(c: ClientSocket, event: string, ms = 300) => new Promise<T | undefined>((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    c.once(event, (data: T) => { clearTimeout(t); resolve(data); });
});

/** Joins a room and waits until the server has processed the join. */
async function join(c: ClientSocket, event: string, id: string) {
    c.emit(event, id);
    await new Promise((r) => setTimeout(r, 50));
}

async function makeAuto(driverId = 'driver') {
    return SharedAuto.create({
        driverId, driverName: 'Sunil', driverPhone: '9000000001', vehicleNumber: 'MH 12 AB 1234',
        from: 'Bibwewadi', to: 'Swargate', farePerSeat: 15, estimatedMinutes: 12, distanceKm: 2.8,
        totalSeats: 3, availableSeats: 3,
    });
}

describe('socket authentication', () => {
    it('rejects a connection without a token', async () => {
        await expect(connected(client())).rejects.toThrow('Unauthenticated');
    });

    it('rejects a connection with an invalid token', async () => {
        await expect(connected(client('bad'))).rejects.toThrow('Unauthenticated');
    });

    it('accepts a connection with a valid token', async () => {
        await expect(connected(client('alice'))).resolves.toBeUndefined();
    });
});

describe('shared auto events', () => {
    it('ignores seat updates emitted by clients', async () => {
        const auto = await makeAuto();
        const watcher = client('watcher');
        const forger = client('forger');
        await Promise.all([connected(watcher), connected(forger)]);
        await join(watcher, 'join_auto_room', String(auto._id));
        const received = next(watcher, 'auto_seats_changed');
        forger.emit('auto_seat_update', { autoId: String(auto._id), availableSeats: 0, status: 'full', passengers: [] });
        expect(await received).toBeUndefined();
    });

    it('pushes the new seat count after a booking over REST', async () => {
        const auto = await makeAuto();
        const watcher = client('watcher');
        await connected(watcher);
        await join(watcher, 'join_auto_room', String(auto._id));
        const received = next<{ autoId: string; availableSeats: number }>(watcher, 'auto_seats_changed', 2000);
        const res = await request(app).post(`/api/shared-autos/${auto._id}/book`).set(as('rider')).send({ userName: 'Ravi' });
        expect(res.status).toBe(200);
        expect(await received).toMatchObject({ autoId: String(auto._id), availableSeats: 2 });
    });
});

describe('incident events', () => {
    it('ignores incident reports emitted by clients', async () => {
        const watcher = client('watcher');
        const forger = client('forger');
        await Promise.all([connected(watcher), connected(forger)]);
        await join(watcher, 'join_route_watch', 'r1');
        const received = next(watcher, 'incident_alert');
        forger.emit('report_incident', { id: 'x', routeId: 'r1', type: 'accident', lat: 0, lng: 0 });
        expect(await received).toBeUndefined();
    });

    it('alerts route watchers when an incident is reported over REST', async () => {
        const watcher = client('watcher');
        await connected(watcher);
        await join(watcher, 'join_route_watch', 'r1');
        const received = next<{ id: string; type: string; routeId: string }>(watcher, 'incident_alert', 2000);
        const res = await request(app).post('/api/incidents').set(as('alice'))
            .send({ lat: 18.53, lng: 73.84, type: 'accident', routeId: 'r1' });
        expect(res.status).toBe(201);
        expect(await received).toMatchObject({ id: res.body._id, type: 'accident', routeId: 'r1' });
    });

    it('tells watchers when the reporter resolves an incident', async () => {
        const watcher = client('watcher');
        await connected(watcher);
        await join(watcher, 'join_route_watch', 'r1');
        const created = await request(app).post('/api/incidents').set(as('alice'))
            .send({ lat: 18.53, lng: 73.84, type: 'accident', routeId: 'r1' });
        const received = next<{ incidentId: string }>(watcher, 'incident_resolved', 2000);
        await request(app).delete(`/api/incidents/${created.body._id}`).set(as('alice'));
        expect(await received).toEqual({ incidentId: created.body._id, routeId: 'r1' });
    });
});

describe('live location', () => {
    it("relays the driver's location to riders in the ride room", async () => {
        const ride = await Ride.create({
            driverId: 'driver', driverName: 'Asha', vehicleType: 'car', from: 'A', to: 'B',
            departureTime: new Date(), availableSeats: 2,
        });
        const rider = client('rider');
        const driver = client('driver');
        await Promise.all([connected(rider), connected(driver)]);
        await join(rider, 'join_ride', String(ride._id));
        const received = next(rider, 'location_update', 2000);
        driver.emit('update_location', { rideId: String(ride._id), lat: 18.5, lng: 73.8 });
        expect(await received).toEqual({ rideId: String(ride._id), lat: 18.5, lng: 73.8 });
    });

    it('drops location updates from someone who is not the driver', async () => {
        const auto = await makeAuto('driver');
        const rider = client('rider');
        const impostor = client('impostor');
        await Promise.all([connected(rider), connected(impostor)]);
        await join(rider, 'join_ride', String(auto._id));
        const received = next(rider, 'location_update');
        impostor.emit('update_location', { rideId: String(auto._id), lat: 1, lng: 1 });
        expect(await received).toBeUndefined();
    });
});
