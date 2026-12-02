# hq.codelude

Internal dashboard for Codelude. Production is [hq.codelude.com](https://hq.codelude.com).

Sign-in is a one-time code emailed to an address that is already on the team. There is no sign-up. Admins add and deactivate people on the Team page. Addresses in the Convex env var `HQ_ADMIN_EMAILS` can always sign in, so the first admin is not created by whoever happens to visit.

The variables, and where each one has to be set, are listed in [`.env.example`](.env.example). Do not commit real values or the admin list — this repository is public.

Schema changes (the `status` field on users, plus `otpTickets` and `otpRateLimits`) ship with `npx convex deploy`. No backfill is required: a user with no `status` is active.
