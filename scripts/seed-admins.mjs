/**
 * Create or promote the admins listed in HQ_ADMIN_EMAILS on the Convex deployment.
 *
 * The variable is read inside Convex, not from this file. Set it first:
 *
 *   npx convex env set HQ_ADMIN_EMAILS name@codelude.com
 *   node scripts/seed-admins.mjs
 *   node scripts/seed-admins.mjs --prod
 *
 * Signing in with one of those addresses also creates the admin if this script
 * has not been run. Run it when you want them on the Team page before that.
 */
import { execFileSync } from 'node:child_process';

const prod = process.argv.includes('--prod');
const args = ['convex', 'run', ...(prod ? ['--prod'] : []), 'otp:seedBootstrapAdmins'];
execFileSync('npx', args, { stdio: 'inherit' });
