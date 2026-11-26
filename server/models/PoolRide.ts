import mongoose, { Document, Schema } from 'mongoose';

export interface IPoolPassenger {
    userId: string;
    userName: string;
    userPhone: string;
    bookedAt: Date;
    /** `held` while the rider pays the advance (until `holdExpiresAt`), `confirmed` once paid. */
    status: 'held' | 'confirmed';
    holdExpiresAt?: Date;
    /** The Payment document for the advance, if one was needed. */
    paymentId?: string;
    advancePaise: number;
}

export interface IPoolRide extends Document {
    hostId: string;
    hostName: string;
    hostPhone: string;
    vehicleType: 'Bike' | 'Car' | 'Scooter';
    vehicleDetails: string; // e.g., Model, License Plate
    from: string;
    to: string;
    departureTime: Date; // validated to be <= 24h
    totalSeats: number;
    availableSeats: number;
    farePerSeat: number;
    paymentDetails: string; // UPI ID or similar
    womenOnly: boolean;
    riders: IPoolPassenger[];
    status: 'active' | 'full' | 'departed' | 'cancelled';
    demo?: boolean;
    createdAt: Date;
}

const PoolPassengerSchema = new Schema<IPoolPassenger>({
    userId: { type: String, required: true },
    userName: { type: String, required: true },
    userPhone: { type: String, required: true },
    bookedAt: { type: Date, default: Date.now },
    status: { type: String, enum: ['held', 'confirmed'], default: 'confirmed' },
    holdExpiresAt: { type: Date },
    paymentId: { type: String },
    advancePaise: { type: Number, required: true, min: 0 }
}, { _id: false });

const PoolRideSchema: Schema = new Schema({
    hostId: { type: String, required: true },
    hostName: { type: String, required: true },
    hostPhone: { type: String, required: true },
    vehicleType: { type: String, enum: ['Bike', 'Car', 'Scooter'], required: true },
    vehicleDetails: { type: String, required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    departureTime: { type: Date, required: true },
    totalSeats: { type: Number, required: true, min: 1, max: 6 },
    availableSeats: { type: Number, required: true },
    farePerSeat: { type: Number, required: true, min: 0 },
    paymentDetails: { type: String, required: true },
    womenOnly: { type: Boolean, default: false },
    demo: { type: Boolean, default: undefined },
    riders: { type: [PoolPassengerSchema], default: [] },
    status: { type: String, enum: ['active', 'full', 'departed', 'cancelled'], default: 'active' },
    createdAt: { type: Date, default: Date.now }
});

export default mongoose.model<IPoolRide>('PoolRide', PoolRideSchema);
