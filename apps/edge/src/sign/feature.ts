/**
 * The one switch for Sign & route.
 *
 * Sign & route is the only surface on this Origin that needs object storage:
 * the original PDF, every signature PNG and the sealed copy live in R2, and the
 * email path needs a queue binding. The zero-cost production shape has neither,
 * so the feature is off unless *both* the explicit switch and the binding are
 * present. That is deliberately stricter than "binding exists": a stray R2
 * binding in a local config must not expose a half-configured workflow.
 *
 * Re-enabling it:
 *   1. create the R2 bucket and (optionally) the sign-email queue,
 *   2. restore the bindings in `wrangler.jsonc`,
 *   3. set `SIGN_ROUTE_ENABLED` to "on",
 *   4. in the web app, move `sign-workflow` back to `LIVE`, restore the
 *      `/sign/:token` route, its FAQ and limit copy, and remove its
 *      `ARCHIVED_COPY` entry.
 *
 * The implementation itself stays in the tree while the switch is off.
 */

import type { Env } from '../env.js';

export function signRouteEnabled(env: Env): boolean {
  return env.SIGN_ROUTE_ENABLED === 'on' && env.DOCUMENTS !== undefined;
}
