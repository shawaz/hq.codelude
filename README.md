# hq.codelude

Internal dashboard for Codelude. Production is [hq.codelude.com](https://hq.codelude.com).

Sign-in is a one-time code emailed only to an active team member. If the address is not on the team, or the member has been deactivated, the login page says so and does not send a code. Pending invites and `HQ_ADMIN_EMAILS` can still receive a code. There is no sign-up. Admins add and deactivate people on the Team page. Addresses in `HQ_ADMIN_EMAILS` can sign in before a user row exists, so the first admin is not created by whoever happens to visit. A deactivated member cannot sign in even if that address is still in `HQ_ADMIN_EMAILS`.

The variables, and where each one has to be set, are listed in [`.env.example`](.env.example). Do not commit real values or the admin list — this repository is public.

`HR_NOTIFY_EMAILS` (Convex only, comma-separated) receives the "Already onboarded? Notify HR" mail from `/join`. When it is empty, those messages go to `HQ_ADMIN_EMAILS`.

Schema changes (`users.status`, `otpTickets`, `otpRateLimits`, public fields on `positions`, `applications.positionId`, and `accessRequests`) ship with `npx convex deploy`. No backfill is required: a user with no `status` is active, and a position with no `description` simply has no public blurb.
