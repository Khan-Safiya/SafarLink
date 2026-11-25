import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Share2, Check, Copy } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export default function ShareTrackingWidget() {
    const [copied, setCopied] = useState(false);
    const trackingLink = "https://safarlink.app/track/RIDE-12345";

    const copyToClipboard = () => {
        navigator.clipboard.writeText(trackingLink);
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
    };

    return (
        <Dialog>
            <DialogTrigger asChild>
                <Button variant="secondary" className="w-full">
                    <Share2 strokeWidth={1.75} aria-hidden="true" />
                    Share live location
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="text-[18px] text-ink">Share live location</DialogTitle>
                    <DialogDescription className="text-[15px] text-muted">
                        Anyone with this link can follow your trip until it ends. They don't need the app.
                    </DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-2">
                    <Label htmlFor="tracking-link">Tracking link</Label>
                    <div className="flex items-center gap-2">
                        <Input
                            id="tracking-link"
                            name="tracking-link"
                            type="url"
                            defaultValue={trackingLink}
                            readOnly
                            className="flex-1"
                        />
                        <Button type="button" variant="secondary" size="icon" onClick={copyToClipboard} aria-label={copied ? "Link copied" : "Copy link"}>
                            {copied
                                ? <Check className="text-ok" strokeWidth={1.75} aria-hidden="true" />
                                : <Copy strokeWidth={1.75} aria-hidden="true" />}
                        </Button>
                    </div>
                    <p className="min-h-5 text-[13px] text-ok" aria-live="polite">{copied ? "Link copied" : ""}</p>
                </div>
                <div className="flex flex-col gap-2 sm:flex-row">
                    <Button variant="secondary" className="flex-1">
                        Share on WhatsApp
                    </Button>
                    <Button variant="secondary" className="flex-1">
                        Share on Telegram
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
}
