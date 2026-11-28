/**
 * The HTTP surface, separated from the Worker entry point so tests can call
 * `app.fetch()` directly with a binding-shaped environment: no `workerd`, no
 * network, no asset router.
 *
 * `index.ts` owns the two jobs the Worker itself does — split `/api` from the
 * static assets, and run the cron housekeeping.
 */

import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import type { AppEnv } from './app-env.js';
import { bodyLimitFor, fail } from './lib/http.js';
import { accountRoutes } from './routes/account.js';
import { aiRoutes } from './routes/ai.js';
import { authRoutes } from './routes/auth.js';
import { billingRoutes } from './routes/billing.js';
import { htmlToPdfRoutes } from './routes/html-to-pdf.js';
import { metaRoutes } from './routes/meta.js';
import { signRoutes } from './routes/sign.js';
import { sponsorRoutes } from './routes/sponsors.js';
import { signRouteEnabled } from './sign/feature.js';

export const app = new Hono<AppEnv>();

/**
 * Sign & route is off on the zero-cost deployment because it needs R2. Keep the
 * routes registered (the implementation stays easy to re-enable) but answer the
 * same 404 as any unknown API path while the switch or the binding is absent.
 * The gate runs before the body-size middleware so a disabled endpoint does not
 * parse or buffer anything.
 */
const signGate: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (signRouteEnabled(c.env)) return next();
  return fail(c, 404, 'not_found', 'No such endpoint.');
};
app.use('/api/sign', signGate);
app.use('/api/sign/*', signGate);

/**
 * Declaration-level body ceiling.
 *
 * A Worker has a 128 MB memory budget and every JSON handler parses its whole
 * body, so a declared `content-length` over the route's limit is refused before
 * any handler allocates it. This is deliberately not the only lock: the AI,
 * webhook, HTML and sign routes also count streamed bytes, which covers a
 * chunked request that omits the header.
 */
app.use('*', async (c, next) => {
  const method = c.req.method;
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return next();

  const limit = bodyLimitFor(new URL(c.req.url).pathname);
  if (limit === undefined) return next();

  const declared = Number(c.req.header('content-length') ?? '');
  if (Number.isFinite(declared) && declared > limit) {
    return fail(c, 413, 'payload_too_large', 'That request body is larger than this endpoint accepts.');
  }

  return next();
});

/**
 * Sign and billing responses are scoped to a bearer token or a session. Without
 * an explicit directive a shared cache may apply heuristic freshness to a 200
 * JSON body, which would let one visitor's signing session answer another's.
 * Account and auth routes set this themselves.
 */
const noStore: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header('cache-control', 'private, no-store');
};
app.use('/api/sign', noStore);
app.use('/api/sign/*', noStore);
app.use('/api/billing', noStore);
app.use('/api/billing/*', noStore);

// Registered before the gate table in `metaRoutes`, which owns the catch-all
// `/api/jobs/*`, `/api/v1/*` and friends. `/api/ai/chat` is a real route now.
app.route('/', aiRoutes);
app.route('/', htmlToPdfRoutes);
app.route('/', signRoutes);
app.route('/', metaRoutes);
app.route('/', authRoutes);
app.route('/', accountRoutes);
app.route('/', sponsorRoutes);
app.route('/', billingRoutes);

app.notFound((c) => fail(c, 404, 'not_found', 'No such endpoint.'));
app.onError((error, c) => {
  // The message can quote a request or a row; the log keeps it, the client does
  // not need it.
  console.error('unhandled error', error);
  return fail(c, 500, 'internal', 'Something went wrong on the server.');
});
