import { useState } from 'react';
import { PhoneCall, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import {
    EMERGENCY_NUMBER, callNumber, formatIndianMobile, getEmergencyContact, setEmergencyContact, toIndianMobile,
} from '@/lib/emergencyContact';

/**
 * Clearly labelled SOS action. Opening it never calls anyone by itself:
 * the dialog is the confirm step, and you choose who to call.
 * The emergency contact is the rider's own, saved on this device.
 */
export default function SOSButton() {
    const [isOpen, setIsOpen] = useState(false);
    const [contact, setContact] = useState<string | null>(() => getEmergencyContact());
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState('');
    const [error, setError] = useState<string | null>(null);

    const call = (phone: string) => {
        callNumber(phone);
        setIsOpen(false);
    };

    const saveContact = (e: React.FormEvent) => {
        e.preventDefault();
        const phone = toIndianMobile(draft);
        if (!phone) {
            setError('Enter a 10-digit mobile number, for example 98765 43210.');
            return;
        }
        setEmergencyContact(phone);
        setContact(phone);
        setEditing(false);
        setError(null);
    };

    const showForm = !contact || editing;

    return (
        <Dialog open={isOpen} onOpenChange={(o) => { setIsOpen(o); if (!o) { setEditing(false); setError(null); } }}>
            <DialogTrigger asChild>
                <Button variant="destructive" size="lg" className="w-full">
                    <ShieldAlert className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    SOS — call for help
                </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="text-[18px] text-ink">Call for help?</DialogTitle>
                    <DialogDescription className="text-[15px] text-muted">
                        Choose who to call. Your phone opens the dialler with the number filled in.
                    </DialogDescription>
                </DialogHeader>

                <div className="flex flex-col gap-2">
                    <Button variant="destructive" size="lg" className="w-full justify-between" onClick={() => call(EMERGENCY_NUMBER)}>
                        <span>Call emergency services ({EMERGENCY_NUMBER})</span>
                        <PhoneCall className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    </Button>
                    <Button variant="secondary" size="lg" className="w-full justify-between" onClick={() => call('100')}>
                        <span>Call police (100)</span>
                        <PhoneCall className="size-5" strokeWidth={1.75} aria-hidden="true" />
                    </Button>

                    {contact && !editing && (
                        <div className="flex items-stretch gap-2">
                            <Button variant="secondary" size="lg" className="h-auto flex-1 justify-between py-3" onClick={() => call(contact)}>
                                <span className="text-left">
                                    <span className="block">Call your emergency contact</span>
                                    <span className="block text-[13px] font-normal text-muted tabular">{formatIndianMobile(contact)}</span>
                                </span>
                                <PhoneCall className="size-5" strokeWidth={1.75} aria-hidden="true" />
                            </Button>
                            <Button variant="ghost" className="h-auto" onClick={() => { setDraft(contact.replace(/^\+91/, '')); setEditing(true); }}>
                                Change
                            </Button>
                        </div>
                    )}

                    {showForm && (
                        <form onSubmit={saveContact} className="mt-2 space-y-2 rounded-[var(--radius-sm)] bg-panel p-4" noValidate>
                            <Label htmlFor="sos-contact">{contact ? 'Change emergency contact' : 'Add an emergency contact'}</Label>
                            <div className="flex gap-2">
                                <Input
                                    id="sos-contact" name="tel" type="tel" inputMode="tel" autoComplete="tel"
                                    value={draft} onChange={(e) => setDraft(e.target.value)}
                                    placeholder="98765 43210" aria-describedby="sos-contact-hint" aria-invalid={!!error}
                                />
                                <Button type="submit" variant="secondary">Save</Button>
                            </div>
                            <p id="sos-contact-hint" role={error ? 'alert' : undefined} className={`text-[13px] ${error ? 'text-danger' : 'text-muted'}`}>
                                {error ?? 'Saved on this device only. You can call them from here in one tap.'}
                            </p>
                        </form>
                    )}
                </div>

                <DialogFooter>
                    <Button variant="ghost" onClick={() => setIsOpen(false)}>Cancel</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
