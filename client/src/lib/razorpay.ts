/** Razorpay Checkout (test mode). Loads checkout.js once and wraps the modal in a promise. */

const SCRIPT_URL = "https://checkout.razorpay.com/v1/checkout.js";

export type CheckoutSuccess = {
    razorpay_payment_id: string;
    razorpay_order_id: string;
    razorpay_signature: string;
};

type RazorpayInstance = { open: () => void };
type RazorpayConstructor = new (options: Record<string, unknown>) => RazorpayInstance;

let loading: Promise<RazorpayConstructor> | null = null;

function loadCheckout(): Promise<RazorpayConstructor> {
    const existing = (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
    if (existing) return Promise.resolve(existing);
    loading ??= new Promise<RazorpayConstructor>((resolve, reject) => {
        const script = document.createElement("script");
        script.src = SCRIPT_URL;
        script.async = true;
        script.onload = () => {
            const ctor = (window as unknown as { Razorpay?: RazorpayConstructor }).Razorpay;
            if (ctor) resolve(ctor);
            else reject(new Error("Razorpay checkout did not load"));
        };
        script.onerror = () => {
            loading = null; // allow a retry
            reject(new Error("Couldn't load the payment window. Check your connection and try again."));
        };
        document.body.appendChild(script);
    });
    return loading;
}

/**
 * Opens checkout for an order the server created. Resolves with the signed result on success,
 * or "dismissed" when the rider closes the window without paying.
 */
export async function openRazorpayCheckout(opts: {
    keyId: string;
    orderId: string;
    amountPaise: number;
    name: string;
    description: string;
    prefill?: { name?: string; contact?: string; email?: string };
}): Promise<CheckoutSuccess | "dismissed"> {
    const Razorpay = await loadCheckout();
    return new Promise((resolve) => {
        const checkout = new Razorpay({
            key: opts.keyId,
            order_id: opts.orderId,
            amount: opts.amountPaise,
            currency: "INR",
            name: opts.name,
            description: opts.description,
            prefill: opts.prefill,
            handler: (res: CheckoutSuccess) => resolve(res),
            modal: { ondismiss: () => resolve("dismissed") },
        });
        checkout.open();
    });
}
