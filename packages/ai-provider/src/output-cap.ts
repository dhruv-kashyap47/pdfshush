/**
 * Providers 400 (not clamp) a max_tokens above the model's output ceiling, and
 * the 32k default is above gpt-4o / claude-3.5 / deepseek-chat. The rejection
 * body names the ceiling: retry once there and remember it per endpoint+model.
 */

const MODEL_CAPS = new Map<string, number>()

const CAP_ERROR_PATTERN =
  /\bHTTP 4(00|22)\b[\s\S]*(max_?tokens|max_completion_tokens|max_?output_?tokens|output tokens|completion tokens)/i

// round like 8192 / 64000 / 128000, unlike model-name dates such as 2024
function looksLikeCeiling(n: number): boolean {
  return n >= 1024 && (n % 1024 === 0 || n % 1000 === 0)
}

/**
 * Rejection bodies are short in practice (`httpBodyDetail` already truncates the
 * provider's echo). Scanning an unbounded error string — a streamed error event
 * can carry arbitrary payload — would make every non-retryable 400 pay an O(n)
 * regex walk for nothing, so only the head is inspected.
 */
const MAX_CAP_SCAN_CHARS = 4_096

// phrasing varies per vendor ("32768 > 8192, which is the maximum", "supports at most 16384",
// "valid range is [1, 8192]"): the tightest round number below the request is the ceiling.
//
// Tightest, not largest: a rejection often quotes more than one limit (the
// requested value echoed back, the completion ceiling, the context window).
// The completion ceiling is the *smallest* qualifying number below the
// request. Picking the largest latches the context window in messages such as
// "supports at most 8000 output tokens. Context window: 128000 tokens.", which
// then retries with a still-too-large value and fails a second time.
export function parseOutputCapRejection(message: string, requested: number): number | null {
  if (!CAP_ERROR_PATTERN.test(message)) return null
  const text =
    message.length > MAX_CAP_SCAN_CHARS ? message.slice(0, MAX_CAP_SCAN_CHARS) : message
  let smallest = 0
  for (const m of text.matchAll(/\d[\d,]*/g)) {
    const n = Number(m[0].replace(/,/g, ''))
    if (n < requested && looksLikeCeiling(n)) {
      smallest = smallest === 0 ? n : Math.min(smallest, n)
    }
  }
  return smallest > 0 ? smallest : null
}

function capKey(baseUrl: string, model: string): string {
  return `${baseUrl} ${model}`
}

/**
 * One long-lived process parses rejections for every endpoint+model it ever
 * sees; an unbounded Map leaks slowly, keyed by data it cannot trust. Retries
 * are rare, so a small LRU keeps the hot ceilings and drops the rest. Tests
 * clear the table with `resetOutputCaps`.
 */
const MAX_CACHED_CAPS = 512

function rememberCap(key: string, ceiling: number): void {
  // Delete + re-insert keeps recency: Map iteration order is the LRU order.
  MODEL_CAPS.delete(key)
  MODEL_CAPS.set(key, ceiling)
  while (MODEL_CAPS.size > MAX_CACHED_CAPS) {
    const oldest = MODEL_CAPS.keys().next().value
    if (oldest === undefined) break
    MODEL_CAPS.delete(oldest)
  }
}

export function resetOutputCaps(): void {
  MODEL_CAPS.clear()
}

export interface OutputCapOptions {
  /**
   * True once any text/tool call has reached the caller. A retry after that
   * would duplicate visible output (and bill the prompt twice for nothing), so
   * the original error is surfaced instead. 400s arrive before streaming, but a
   * gateway can also fail mid-turn; this keeps the retry honest.
   */
  hasOutput?: () => boolean
}

// a 400 arrives before any delta reaches the caller, so the retry is invisible
export async function withOutputCapFallback<T>(
  baseUrl: string,
  model: string,
  requested: number,
  run: (maxTokens: number) => Promise<T>,
  options: OutputCapOptions = {},
): Promise<T> {
  const key = capKey(baseUrl, model)
  const known = MODEL_CAPS.get(key)
  if (known !== undefined) {
    // Reading is also use: keep the entry at the fresh end of the LRU.
    MODEL_CAPS.delete(key)
    MODEL_CAPS.set(key, known)
  }
  const first = known !== undefined && known < requested ? known : requested
  try {
    return await run(first)
  } catch (e) {
    if (options.hasOutput?.()) throw e
    const message = e instanceof Error ? e.message : String(e)
    const ceiling = parseOutputCapRejection(message, first)
    if (ceiling === null) throw e
    // Remember before retrying: a concurrent turn for the same model then
    // skips its own doomed round trip even if this retry is aborted.
    rememberCap(key, ceiling)
    return run(ceiling)
  }
}
