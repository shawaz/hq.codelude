/**
 * Pure OTP rules shared by the Convex auth gate, the Next.js request route,
 * and tests. No Convex imports — this file must stay safe to import from
 * client components.
 */

export const OTP_PROVIDER_ID = "resend-otp";

export const OTP_NOT_MEMBER_MESSAGE = "This email isn't on the Codelude team.";

export function otpSentMessage(email: string): string {
  return `We sent a code to ${email}`;
}

export const OTP_RATE_LIMIT_MESSAGE = "Too many attempts, try again later.";

export const OTP_INVALID_EMAIL_MESSAGE = "Enter a valid email address.";

export const OTP_INVALID_CODE_MESSAGE =
  "That code is invalid or has expired.";

/** Thrown for every rejected sign-in. Same text for unknown, inactive, and stale tickets. */
export const SIGN_IN_FAILED = "Sign-in failed";

/** Convex Auth `maxAge` is in seconds. Codes are single-use on top of this. */
export const OTP_MAX_AGE_SECONDS = 10 * 60;

/** Wrong codes are counted by Convex Auth's sign-in limiter (see auth.ts). */
export const OTP_MAX_VERIFY_ATTEMPTS_PER_HOUR = 5;

export const SEND_WINDOW_MS = 15 * 60 * 1000;
export const MAX_SENDS_PER_EMAIL = 5;
export const MAX_SENDS_PER_IP = 20;

/** How long a request may follow `prepare` into `signIn`. Not the code lifetime. */
export const TICKET_TTL_MS = 2 * 60 * 1000;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return email.length <= 254 && EMAIL_RE.test(email);
}

export function bootstrapAdminEmails(): string[] {
  const seen = new Set<string>();
  for (const part of (process.env.HQ_ADMIN_EMAILS ?? "").split(",")) {
    const email = normalizeEmail(part);
    if (isValidEmail(email)) seen.add(email);
  }
  return [...seen];
}

export function isBootstrapAdmin(email: string): boolean {
  return bootstrapAdminEmails().includes(normalizeEmail(email));
}

export interface RateState {
  windowStart: number;
  count: number;
}

/**
 * Fixed window. The first request opens the window; once `max` is reached,
 * further requests are limited until the window ends and do not extend it.
 */
export function bumpRate(
  state: RateState | null,
  now: number,
  windowMs: number,
  max: number,
): { limited: boolean; next: RateState } {
  if (state === null || now - state.windowStart >= windowMs) {
    return { limited: false, next: { windowStart: now, count: 1 } };
  }
  if (state.count >= max) {
    return {
      limited: true,
      next: { windowStart: state.windowStart, count: state.count },
    };
  }
  return {
    limited: false,
    next: { windowStart: state.windowStart, count: state.count + 1 },
  };
}

/** Constant-time compare for equal-length strings. Different lengths never match. */
export function secretsMatch(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const left = enc.encode(a);
  const right = enc.encode(b);
  if (left.length !== right.length || left.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i]! ^ right[i]!;
  return diff === 0;
}
