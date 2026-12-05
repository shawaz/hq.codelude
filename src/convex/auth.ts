import { convexAuth } from "@convex-dev/auth/server";
import type { MutationCtx } from "./_generated/server";
import { finishVerification, redeemTicket } from "./otp";
import { ResendOTP } from "./otpProvider";
import {
  OTP_MAX_VERIFY_ATTEMPTS_PER_HOUR,
  SIGN_IN_FAILED,
  normalizeEmail,
} from "./otpLogic";

/**
 * Email OTP only. There is no password provider and no OAuth provider, so
 * there is no sign-up flow: `createOrUpdateUser` refuses any address that
 * `redeemTicket` does not already know as a team member, invite, or
 * bootstrap admin.
 */
export const { auth, signIn, signOut, store, isAuthenticated } = convexAuth({
  providers: [ResendOTP],
  signIn: {
    maxFailedAttempsPerHour: OTP_MAX_VERIFY_ATTEMPTS_PER_HOUR,
  },
  callbacks: {
    async beforeSessionCreation(ctx, { userId }) {
      const user = await (ctx as unknown as MutationCtx).db.get(userId);
      if (!user || user.status === "inactive") {
        throw new Error(SIGN_IN_FAILED);
      }
    },

    async createOrUpdateUser(ctx, args) {
      const db = ctx as unknown as MutationCtx;
      const email = normalizeEmail(
        typeof args.profile.email === "string" ? args.profile.email : "",
      );

      // The code has already matched. Do not require the request ticket again,
      // and do not create a user who was not created when the code was issued.
      if (args.type === "verification") {
        return await finishVerification(db, {
          existingUserId: args.existingUserId,
          email,
        });
      }

      if (args.type !== "email") throw new Error(SIGN_IN_FAILED);
      return await redeemTicket(db, email);
    },
  },
});
