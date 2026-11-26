/** Escapes a user-supplied string so it matches literally inside a MongoDB `$regex` (no injection, no ReDoS). */
export const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
