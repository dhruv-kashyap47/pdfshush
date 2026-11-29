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

/** The R2 surface used by the sign workflow. */
export interface R2ObjectBody {
  body: ReadableStream | null;
  arrayBuffer(): Promise<ArrayBuffer>;
  size: number;
}
export interface R2Bucket {
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string | ReadableStream,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBody | null>;
  delete(key: string | string[]): Promise<void>;
}

/** A queue producer/consumer, structurally typed. */
export interface Queue<T> {
  send(message: T, options?: { delaySeconds?: number }): Promise<void>;
}
export interface QueueMessage<T> {
  body: T;
  ack(): void;
  retry(options?: { delaySeconds?: number }): void;
}
export interface MessageBatch<T> {
  queue: string;
  messages: QueueMessage<T>[];
}

/** Email Service binding. Absent until a sender domain is onboarded. */
export interface SendEmail {
  send(message: {
    to: string | { email: string; name: string } | Array<string | { email: string; name: string }>;
    from: string | { email: string; name: string };
    subject: string;
    html?: string;
    text?: string;
  }): Promise<{ messageId: string }>;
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
   * Managed AI. Off unless an OpenRouter or OpenCode key resolves. OpenRouter
   * is tried first; OpenCode Go and the OpenCode free route follow. Chat/
   * summarize use Beam Free on the OpenCode legs; edit/redact use DeepSeek
   * because they must call tools.
   */
  AI_MANAGED_API_KEY?: string;
  AI_MANAGED_CHAT_MODEL?: string;
  AI_MANAGED_TOOLS_MODEL?: string;
  AI_MANAGED_FREE_CHAT_MODEL?: string;
  AI_MANAGED_FREE_TOOLS_MODEL?: string;
  /** OpenRouter key (primary). `AI_MANAGED_FALLBACK_API_KEY` remains an alias. */
  AI_MANAGED_OPENROUTER_API_KEY?: string;
  AI_MANAGED_FALLBACK_API_KEY?: string;
  AI_MANAGED_FALLBACK_MODEL?: string;
  AI_MANAGED_GO_BASE_URL?: string;
  AI_MANAGED_FREE_BASE_URL?: string;
  AI_MANAGED_FALLBACK_BASE_URL?: string;
  AI_MANAGED_MAX_OUTPUT_TOKENS?: string;
  /**
   * Deployment-wide daily ceilings. The OpenRouter fallback is the only leg
   * limited by request count (50/day below $10 of credit, 1,000/day at $10+),
   * so keep these below that quota. The Go leg is limited by the Go plan's
   * usage allowance instead.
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

  /**
   * Sign workflow. R2 stores the original, signatures and sealed file; D1
   * stores state and the audit trail. The queue and email binding are optional:
   * without them the sender still gets copyable links.
   *
   * R2 is not part of the zero-cost deployment, so the whole surface is off
   * unless `SIGN_ROUTE_ENABLED` is "on" *and* this binding exists. See
   * `sign/feature.ts` for the re-enable steps.
   */
  DOCUMENTS?: R2Bucket;
  /** Explicit kill switch for Sign & route. `"on"` plus DOCUMENTS enables it. */
  SIGN_ROUTE_ENABLED?: string;
  SIGN_EMAIL_QUEUE?: Queue<{ outboxId: string }>;
  EMAIL?: SendEmail;
  /** A verified sender address, e.g. `sign@pdfshush.com`. */
  SIGN_FROM_EMAIL?: string;
  /** 64 hex chars (32 bytes) for AES-GCM at-rest token encryption. */
  SIGN_TOKEN_KEY?: string;
  /** Days a signing link stays live. Default 14. */
  SIGN_LINK_TTL_DAYS?: string;
  /** Days the document and signatures are kept after sending. Default 30. */
  SIGN_RETENTION_DAYS?: string;
  /** New documents accepted per IP per UTC day. Default 10. */
  SIGN_DAILY_DOCS_PER_IP?: string;
  /** Hard upload ceiling, in bytes. Default 20 MB. */
  SIGN_MAX_DOC_BYTES?: string;
}
