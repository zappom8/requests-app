// Busking mode: while it's on (toggled on the Live Queue), song requests need
// a tip of at least the minimum. Shared by the request page, the Settings
// editor and the server actions that enforce it.
export type BuskingRules = { minCents: number; message: string };

export const DEFAULT_BUSKING_MIN_CENTS = 200;

// Ready-made pop-up wordings offered on the Settings page. {min} becomes the
// current minimum tip. The first is used until one is picked.
export const BUSKING_MESSAGE_PRESETS = [
  "I'm busking today, so requests are {min} or more. Every bit helps, thank you! 💛",
  "This is free at gigs, but not when I'm busking, sorry!!! {min} minimum 🙏",
  "Busking mode needs tips! {min} gets your song in the queue 🎸",
  "No tip, no tune! 😜 Requests start at {min} while I'm busking.",
];

export function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
}

export function fillBuskingMessage(template: string, minCents: number): string {
  return template.replaceAll("{min}", formatDollars(minCents));
}

// The rules in force right now, or null when busking mode is off.
export function getBuskingRules(
  settings: { buskingMode?: boolean; buskingMinTipCents?: number; buskingMessage?: string | null } | null | undefined
): BuskingRules | null {
  if (!settings?.buskingMode) return null;
  const minCents = settings.buskingMinTipCents ?? DEFAULT_BUSKING_MIN_CENTS;
  return { minCents, message: fillBuskingMessage(settings.buskingMessage || BUSKING_MESSAGE_PRESETS[0], minCents) };
}
