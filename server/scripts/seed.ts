/**
 * Demo data for local development and the hosted demo.
 *
 *   pnpm seed            (uses MONGO_URI)
 *   pnpm seed -- --force (also allowed when NODE_ENV=production)
 *
 * Every document it creates carries `demo: true`. Re-running first deletes the previous demo
 * documents, so the seed is idempotent and never touches real records.
 * Phone numbers are fake (9000000xxx) so nobody real gets WhatsApp messages.
 */
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import Incident from '../models/Incident';
import PoolRide from '../models/PoolRide';
import SharedAuto from '../models/SharedAuto';

const HOUR = 3_600_000;

// [from, to, distanceKm, estimatedMinutes, farePerSeat]
const AUTO_ROUTES: [string, string, number, number, number][] = [
    ['Bibwewadi', 'Swargate', 2.8, 12, 15],
    ['Kothrud Depot', 'Vanaz Metro Station', 1.6, 8, 12],
    ['Hinjewadi Phase 1', 'Wakad Chowk', 5.2, 18, 25],
    ['Shivajinagar', 'Savitribai Phule Pune University', 3.1, 14, 18],
    ['Swargate', 'Katraj', 6.0, 22, 25],
    ['Viman Nagar', 'Pune Airport', 3.4, 12, 20],
];

const DRIVER_NAMES = ['Sunil', 'Ganesh', 'Pooja', 'Imran', 'Mahesh', 'Lata'];

const POOLS = [
    { from: 'Kothrud', to: 'Hinjewadi Phase 2', vehicleType: 'Car', vehicleDetails: 'Maruti Swift, MH 12 KT 4521', totalSeats: 3, farePerSeat: 90, inHours: 2, womenOnly: false, hostName: 'Rohan' },
    { from: 'Wakad', to: 'Magarpatta City', vehicleType: 'Car', vehicleDetails: 'Hyundai i20, MH 14 GH 7781', totalSeats: 2, farePerSeat: 120, inHours: 4, womenOnly: true, hostName: 'Sneha' },
    { from: 'Aundh', to: 'Baner', vehicleType: 'Scooter', vehicleDetails: 'Honda Activa, MH 12 PQ 2210', totalSeats: 1, farePerSeat: 40, inHours: 1, womenOnly: true, hostName: 'Anjali' },
    { from: 'Viman Nagar', to: 'Kharadi EON IT Park', vehicleType: 'Bike', vehicleDetails: 'Bajaj Pulsar, MH 12 RS 9034', totalSeats: 1, farePerSeat: 35, inHours: 6, womenOnly: false, hostName: 'Aditya' },
] as const;

// [lat, lng, type, description, routeId]
const INCIDENTS: [number, number, string, string, string][] = [
    [18.5018, 73.8636, 'waterlogging', 'Water collected under the Swargate flyover', 'bibwewadi-swargate'],
    [18.5308, 73.8475, 'road_blocked', 'Metro work narrowing the road near Shivajinagar', 'global'],
    [18.5913, 73.7389, 'accident', 'Two-wheeler skid near Hinjewadi Phase 1 circle', 'hinjewadi-wakad'],
    [18.5074, 73.8077, 'police_naka', 'Checkpoint at Kothrud Depot junction', 'global'],
    [18.5679, 73.9143, 'other', 'Slow traffic near Viman Nagar Phoenix Mall', 'global'],
];

const fakePhone = (n: number) => `90000000${String(n).padStart(2, '0')}`;

export async function seed(now = Date.now()): Promise<void> {
    await Promise.all([
        SharedAuto.deleteMany({ demo: true }),
        PoolRide.deleteMany({ demo: true }),
        Incident.deleteMany({ demo: true }),
    ]);

    // One open auto per driver, matching the rule the API enforces.
    await SharedAuto.insertMany(AUTO_ROUTES.map(([from, to, distanceKm, estimatedMinutes, farePerSeat], i) => ({
        driverId: `demo_driver_${i + 1}`,
        driverName: DRIVER_NAMES[i],
        driverPhone: fakePhone(i + 1),
        vehicleNumber: `MH 12 DA ${1001 + i}`,
        rating: 4.5 + (i % 5) / 10,
        from, to, distanceKm, estimatedMinutes, farePerSeat,
        totalSeats: 3,
        availableSeats: 3,
        passengers: [],
        status: 'waiting',
        demo: true,
    })));

    await PoolRide.insertMany(POOLS.map((p, i) => ({
        hostId: `demo_host_${i + 1}`,
        hostName: p.hostName,
        hostPhone: fakePhone(20 + i),
        vehicleType: p.vehicleType,
        vehicleDetails: p.vehicleDetails,
        from: p.from,
        to: p.to,
        departureTime: new Date(now + p.inHours * HOUR),
        totalSeats: p.totalSeats,
        availableSeats: p.totalSeats,
        farePerSeat: p.farePerSeat,
        paymentDetails: `demo${i + 1}@upi`,
        womenOnly: p.womenOnly,
        demo: true,
    })));

    await Incident.insertMany(INCIDENTS.map(([lat, lng, type, description, routeId], i) => ({
        lat, lng, type, description, routeId,
        reportedBy: `demo_reporter_${i + 1}`,
        geo: { type: 'Point', coordinates: [lng, lat] },
        expiresAt: new Date(now + 24 * HOUR), // demo incidents outlive the usual 90-minute TTL
        demo: true,
    })));
}

async function main() {
    dotenv.config();
    if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
        console.error('Refusing to seed with NODE_ENV=production. Pass --force if you really mean it.');
        process.exit(1);
    }
    await mongoose.connect(process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/safarlink');
    await seed();
    const [autos, pools, incidents] = await Promise.all([
        SharedAuto.countDocuments({ demo: true }),
        PoolRide.countDocuments({ demo: true }),
        Incident.countDocuments({ demo: true }),
    ]);
    console.log(`Seeded ${autos} shared autos, ${pools} pool rides, ${incidents} incidents.`);
    await mongoose.disconnect();
}

if (require.main === module) {
    main().catch((err) => {
        console.error(err);
        process.exit(1);
    });
}
