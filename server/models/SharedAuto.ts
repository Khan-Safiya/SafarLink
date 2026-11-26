import mongoose, { Schema, Document } from 'mongoose';

export interface IPassenger {
    userId: string;
    userName: string;
    bookedAt: Date;
}

export type SharedAutoStatus = 'waiting' | 'full' | 'departed' | 'completed';

export interface ISharedAuto extends Document {
    driverId: string;
    driverName: string;
    driverPhone: string;
    vehicleNumber: string;
    rating?: number;

    from: string;
    to: string;
    farePerSeat: number;
    estimatedMinutes: number;
    distanceKm: number;

    totalSeats: number;
    availableSeats: number;
    passengers: IPassenger[];

    status: SharedAutoStatus;
    departsAt: Date | null;
    /** Created by the seed script; lets the seed replace its own data without touching real records. */
    demo?: boolean;
    createdAt: Date;
}

const PassengerSchema = new Schema<IPassenger>({
    userId: { type: String, required: true },
    userName: { type: String, required: true },
    bookedAt: { type: Date, default: Date.now },
}, { _id: false });

const SharedAutoSchema = new Schema<ISharedAuto>({
    driverId:      { type: String, required: true, index: true },
    driverName:    { type: String, required: true },
    driverPhone:   { type: String, required: true },
    vehicleNumber: { type: String, required: true },
    rating:        { type: Number, min: 1, max: 5 },

    from:             { type: String, required: true },
    to:               { type: String, required: true },
    farePerSeat:      { type: Number, required: true, min: 0 },
    estimatedMinutes: { type: Number, required: true, min: 1 },
    distanceKm:       { type: Number, required: true, min: 0 },

    totalSeats:     { type: Number, required: true, min: 1, max: 6 },
    availableSeats: { type: Number, required: true, min: 0 },
    passengers:     { type: [PassengerSchema], default: [] },

    status:    { type: String, enum: ['waiting', 'full', 'departed', 'completed'], default: 'waiting' },
    departsAt: { type: Date, default: null },
    demo:      { type: Boolean, default: undefined },
}, { timestamps: true });

export default mongoose.model<ISharedAuto>('SharedAuto', SharedAutoSchema);
