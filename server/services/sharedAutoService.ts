import SharedAuto, { type ISharedAuto } from '../models/SharedAuto';
import { HttpError } from '../utils/httpError';

const OPEN: ISharedAuto['status'][] = ['waiting', 'full'];

export type NewAuto = Pick<ISharedAuto,
    'driverName' | 'driverPhone' | 'vehicleNumber' | 'from' | 'to' | 'farePerSeat' | 'estimatedMinutes' | 'distanceKm' | 'totalSeats'>;

/** A driver starts filling an auto. A driver can have only one open (waiting or full) auto at a time. */
export async function createAuto(driverId: string, input: NewAuto): Promise<ISharedAuto> {
    if (await SharedAuto.exists({ driverId, status: { $in: OPEN } })) {
        throw new HttpError(409, 'You already have an auto filling seats. Depart or finish it first.');
    }
    return SharedAuto.create({ ...input, driverId, availableSeats: input.totalSeats, passengers: [], status: 'waiting' });
}

/**
 * Takes one seat for the rider. The filter and the update run as one atomic operation, so concurrent
 * bookings can never take more seats than exist or book the same rider twice.
 */
export async function bookSeat(autoId: string, rider: { userId: string; userName: string }): Promise<ISharedAuto> {
    const booked = await SharedAuto.findOneAndUpdate(
        {
            _id: autoId,
            status: 'waiting',
            availableSeats: { $gt: 0 },
            driverId: { $ne: rider.userId },
            'passengers.userId': { $ne: rider.userId },
        },
        {
            $inc: { availableSeats: -1 },
            $push: { passengers: { userId: rider.userId, userName: rider.userName, bookedAt: new Date() } },
        },
        { new: true },
    );
    if (!booked) throw await whyNotBookable(autoId, rider.userId);
    if (booked.availableSeats > 0) return booked;

    // Last seat taken: mark full (conditional, so a concurrent cancel can't be overwritten).
    return (await SharedAuto.findOneAndUpdate(
        { _id: autoId, availableSeats: 0, status: 'waiting' },
        { $set: { status: 'full' } },
        { new: true },
    )) ?? booked;
}

async function whyNotBookable(autoId: string, userId: string): Promise<HttpError> {
    const auto = await SharedAuto.findById(autoId);
    if (!auto) return new HttpError(404, 'Auto not found');
    if (auto.driverId === userId) return new HttpError(409, 'You drive this auto');
    if (auto.passengers.some((p) => p.userId === userId)) return new HttpError(409, 'Already booked');
    if (auto.status === 'departed' || auto.status === 'completed') return new HttpError(409, 'This auto has already left');
    return new HttpError(409, 'No seats available');
}

/** Gives the rider's seat back. Not possible once the auto has departed. */
export async function cancelSeat(autoId: string, userId: string): Promise<ISharedAuto> {
    const updated = await SharedAuto.findOneAndUpdate(
        { _id: autoId, status: { $in: OPEN }, 'passengers.userId': userId },
        {
            $pull: { passengers: { userId } },
            $inc: { availableSeats: 1 },
            $set: { status: 'waiting' },
        },
        { new: true },
    );
    if (updated) return updated;

    const auto = await SharedAuto.findById(autoId);
    if (!auto) throw new HttpError(404, 'Auto not found');
    if (!OPEN.includes(auto.status)) throw new HttpError(409, 'Auto already departed. You can no longer cancel.');
    throw new HttpError(404, 'Booking not found for this user');
}

/** The driver marks the auto as departed. */
export async function departAuto(autoId: string, driverId: string): Promise<ISharedAuto> {
    const auto = await SharedAuto.findById(autoId);
    if (!auto) throw new HttpError(404, 'Auto not found');
    if (auto.driverId !== driverId) throw new HttpError(403, 'Forbidden');
    if (!OPEN.includes(auto.status)) throw new HttpError(409, 'Auto has already departed');
    auto.status = 'departed';
    auto.departsAt = new Date();
    return auto.save();
}
