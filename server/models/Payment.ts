import mongoose, { Document, Schema } from 'mongoose';

/**
 * One payment attempt with the provider. Every state change is a conditional update on `status`,
 * so concurrent paths (checkout callback, webhook, expiry sweep, cancel) can't apply the same change twice.
 *
 *   created ──paid──▶ paid ──claim──▶ refunding ──gateway ok──▶ refunded
 *      │                                  ▲  (retried by the sweep until Razorpay confirms)
 *      ├──failed──▶ failed (terminal failure only; declined attempts are just events)
 *      └──expired─▶ expired (hold ran out or was released before payment)
 */
export type PaymentStatus = 'created' | 'paid' | 'failed' | 'expired' | 'refunding' | 'refunded';

export interface IPayment extends Document {
    userId: string;
    purpose: 'pool_advance';
    refId: string; // pool ride id
    /** The payer's WhatsApp number, so a late-payment refund can still be explained to them. */
    contactPhone?: string;
    amountPaise: number;
    currency: 'INR';
    status: PaymentStatus;
    gatewayOrderId: string;
    gatewayPaymentId?: string;
    refundId?: string;
    events: { type: string; at: Date; detail?: string }[];
    createdAt: Date;
    updatedAt: Date;
}

// `typeKey` lets the audit entries keep a field literally named `type`.
const PaymentEventSchema = new Schema(
    { type: { $type: String, required: true }, at: { $type: Date, default: Date.now }, detail: { $type: String } },
    { _id: false, typeKey: '$type' },
);

const PaymentSchema = new Schema<IPayment>({
    userId: { type: String, required: true, index: true },
    purpose: { type: String, enum: ['pool_advance'], required: true },
    refId: { type: String, required: true, index: true },
    contactPhone: { type: String },
    amountPaise: { type: Number, required: true, min: 1, validate: { validator: Number.isInteger, message: 'amountPaise must be an integer' } },
    currency: { type: String, enum: ['INR'], default: 'INR' },
    status: { type: String, enum: ['created', 'paid', 'failed', 'expired', 'refunding', 'refunded'], default: 'created' },
    gatewayOrderId: { type: String, required: true, unique: true },
    gatewayPaymentId: { type: String },
    refundId: { type: String },
    events: { type: [PaymentEventSchema], default: [] },
}, { timestamps: true });

export default mongoose.model<IPayment>('Payment', PaymentSchema);
