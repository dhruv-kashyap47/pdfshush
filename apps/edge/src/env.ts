/**
 * Bindings and the minimum Workers surface this Worker actually touches.
 *
 * These are structural declarations rather than `@cloudflare/workers-types`:
 * the repo does not depend on that package yet, and guessing a version would
 * make `pnpm install` the thing that breaks. Replace this file with the output
 * of `wrangler types` when wrangler becomes a pinned devDependency.
 */

export interface D1Meta {
  changes: number;
  last_row_id: number;
  duration: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(sql: string): D1Statement;
  batch<T = Record<string, unknown>>(statements: D1Statement[]): Promise<D1Result<T>[]>;
  exec(sql: string): Promise<{ count: number; duration: number }>;
}

/** Static Assets binding. Serving from it is free and unlimited. */
export interface AssetBinding {
  fetch(request: Request): Promise<Response>;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  /** Hono's own ExecutionContext requires this field; it is unused here. */
  props: unknown;
}

export interface Env {
  ASSETS: AssetBinding;
  DB: D1Database;

  /** Google OIDC. Sign-in is disabled until all three are present. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;

  /** Canonical origin of the SPA. Used to build absolute redirect targets. */
  WEB_ORIGIN?: string;
  /** `false` only for a deployment deliberately serving over plain http. */
  SESSION_COOKIE_SECURE?: string;

  /**
   * Managed AI. Off unless a key *and* a model resolve, so a deploy with neither
   * behaves exactly like the pre-AI shape.
   */
  AI_MANAGED_API_KEY?: string;
  AI_MANAGED_MODEL?: string;
  AI_MANAGED_PROVIDER?: string;
  AI_MANAGED_MAX_OUTPUT_TOKENS?: string;
  /**
   * Deployment-wide daily ceilings. They must stay below OpenRouter's free-model
   * quota for the whole account: 50/day below $10 of credit, 1,000/day at $10+.
   */
  AI_ANON_GLOBAL_PER_DAY?: string;
  AI_PRO_GLOBAL_PER_DAY?: string;

  /**
   * Billing. Dodo Payments is the merchant of record, so it owns tax and
   * receipts; this Worker only creates checkout sessions and verifies webhooks.
   * Every value is optional: an unconfigured deployment sells nothing and says
   * so, rather than rendering a button that lands on an error.
   */
  DODO_API_KEY?: string;
  /** 'test' or 'live'. Defaults to 'test' so a missing value cannot take money. */
  DODO_ENVIRONMENT?: string;
  DODO_WEBHOOK_SECRET?: string;
  /** Recurring Pro: `$6/mo` and `$48/yr`, two separate Dodo subscriptions. */
  DODO_PRODUCT_PRO_MONTHLY?: string;
  DODO_PRODUCT_PRO_YEARLY?: string;
  DODO_PRODUCT_SPONSOR_FEATURED?: string;
  DODO_PRODUCT_SPONSOR_STANDARD?: string;
  DODO_PRODUCT_CREDITS?: string;
  DODO_PRODUCT_PASS_30D?: string;
  DODO_PRODUCT_DONATE?: string;

  /**
   * HTML -> PDF via Cloudflare Browser Run. Off unless both values are set.
   * The token is a secret (`wrangler secret put BROWSER_RUN_API_TOKEN`); the
   * account id is not. `BROWSER_RUN_API_BASE` exists so a local E2E can point at
   * a mock without changing production code.
   */
  CLOUDFLARE_ACCOUNT_ID?: string;
  BROWSER_RUN_API_TOKEN?: string;
  BROWSER_RUN_API_BASE?: string;
  /** Attempts per UTC day across the deployment. Free Browser Run: 10 min/day. */
  HTML_TO_PDF_DAILY_CAP?: string;
  /** Attempts per IP per UTC day. Bounds one visitor after the 10s burst. */
  HTML_TO_PDF_IP_DAILY_CAP?: string;
}
