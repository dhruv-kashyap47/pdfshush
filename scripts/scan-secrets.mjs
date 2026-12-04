/**
 * Repository secret scan.
 *
 * This is deliberately a high-confidence scanner, not a replacement for
 * GitHub secret scanning or gitleaks: it catches the credential shapes a
 * developer is most likely to paste (provider keys, private keys, webhook
 * secrets) and refuses to print the value it found. A hit means "stop and
 * rotate", so every rule is narrow enough that a clean tree stays clean.
 *
 * Fixtures and examples are allowlisted by path and by an explicit
 * `public-hygiene: fixture` / `secret-scan: allow` marker on the line. If a new
 * fixture needs a fake key, add the marker rather than widening a rule.
 *
 *   node scripts/scan-secrets.mjs
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 1_000_000;

const SKIP_PATH = [
  /(^|[\\/])node_modules([\\/]|$)/,
  /(^|[\\/])\.git([\\/]|$)/,
  /(^|[\\/])dist([\\/]|$)/,
  /(^|[\\/])archive([\\/]|$)/,
  /(^|[\\/])tests?([\\/]|$)/,
  /\.(test|spec)\.[^.]+$/,
  /\.example$/,
  /(^|[\\/])pnpm-lock\.yaml$/,
  /(^|[\\/])THIRD_PARTY_LICENSES(\.deps)?\.md$/,
  /(^|[\\/])(screenshots|shots|assets|logo)([\\/]|$)/,
  // The scanner carries synthetic samples for its own self-test.
  /(^|[\\/])scan-secrets\.mjs$/,
];

const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|pdf|zip|gz|woff2?|ttf|otf|wasm|mp4|webm|mov|map)$/i;

const RULES = [
  {
    name: 'private-key',
    pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/,
  },
  {
    name: 'aws-access-key',
    pattern: /\b(?:AKIA|ASIA|A3T[A-Z0-9])[A-Z0-9]{16}\b/,
  },
  {
    name: 'github-token',
    pattern: /\bgh[pousr]_[A-Za-z0-9]{36,255}\b/,
  },
  {
    name: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  },
  {
    name: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
  },
  {
    name: 'openai-or-openrouter-key',
    pattern: /\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{20,}\b/,
  },
  {
    name: 'stripe-secret-key',
    pattern: /\b(?:sk|rk)_(?:test|live)_[A-Za-z0-9]{16,}\b/,
  },
  {
    name: 'webhook-secret',
    pattern: /\bwhsec_[A-Za-z0-9+/=]{24,}\b/,
  },
  {
    name: 'generic-credential-assignment',
    // `password: "hunter2"` and friends. Values that clearly say "this is a
    // placeholder" are filtered below; the rest are reported without the value.
    pattern:
      /(?:\b(?:api[_-]?key|secret|password|passwd|client[_-]?secret|access[_-]?token|auth[_-]?token)\b)\s*[:=]\s*['"`]([^'"`\s]{12,})['"`]/i,
  },
];

const PLACEHOLDER =
  /(?:example|fixture|placeholder|changeme|change-me|redacted|dummy|sample|your[-_]|xxxx|<[^>]+>|\.{3}|public-hygiene|test[-_]?(?:key|secret|token)|not[-_]?a[-_]?secret)/i;

const ALLOW_MARKER = /(?:public-hygiene:\s*fixture|secret-scan:\s*allow)/i;

/** Every tracked file, so an ignored local `.env` is not a finding. */
function treeFiles(directory = ROOT, base = '') {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = base ? `${base}/${entry.name}` : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      // Git skips untracked/ignored directories; a tarball must skip the same
      // generated and private ones instead of silently scanning zero files.
      if (isSkipped(relative)) continue;
      files.push(...treeFiles(absolute, relative));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

function trackedFiles() {
  try {
    const output = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
    const files = output.split('\0').filter(Boolean);
    if (files.length > 0) return files;
  } catch {
    // Fall through: a source export has no `.git` but still needs scanning.
  }
  return treeFiles();
}

function isSkipped(file) {
  const normalised = file.split(path.sep).join('/');
  return SKIP_PATH.some((pattern) => pattern.test(normalised)) || BINARY.test(normalised);
}

/**
 * Prove the scanner is not blind. Each rule is exercised with a synthetic
 * value, and the placeholder filter is checked in both directions. Run with
 * `node scripts/scan-secrets.mjs --self-test`.
 */
function selfTest() {
  const samples = {
    'private-key': '-----BEGIN RSA PRIVATE KEY-----',
    'aws-access-key': 'AKIAIOSFODNN7EXAMPLE',
    'github-token': 'ghp_0123456789abcdef0123456789abcdef0123',
    'slack-token': 'xoxb-1234567890-abcdefghijkl',
    'google-api-key': 'AIzaSyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q',
    'openai-or-openrouter-key': 'sk-abcdef1234567890abcdef',
    'stripe-secret-key': 'sk_test_0123456789abcdef01234567',
    'webhook-secret': 'whsec_0123456789abcdefghijklmnopqrstuv',
    'generic-credential-assignment': 'password = "hunter2hunter2"',
  };

  for (const rule of RULES) {
    const sample = samples[rule.name];
    if (!sample || !rule.pattern.test(sample)) {
      throw new Error(`[secrets] self-test failed: ${rule.name} did not match its sample`);
    }
  }

  const generic = RULES.find((rule) => rule.name === 'generic-credential-assignment');
  const placeholder = 'password = "example-placeholder-1234"';
  const match = generic?.pattern.exec(placeholder);
  if (!match || !PLACEHOLDER.test(match[1] ?? '')) {
    throw new Error('[secrets] self-test failed: a placeholder was not filtered');
  }
  if (!isSkipped('apps/edge/test/fixture.ts') || !isSkipped('archive/example.md')) {
    throw new Error('[secrets] self-test failed: fixture paths are not allowlisted');
  }

  console.log(`[secrets] self-test ok (${RULES.length} rules)`);
}

if (process.argv.includes('--self-test')) {
  selfTest();
  process.exit(0);
}

const findings = [];
const tracked = trackedFiles();
if (tracked.length === 0) {
  console.error('[secrets] no files to scan; failing closed instead of reporting a clean tree');
  process.exit(1);
}

for (const sensitive of ['.env', '.env.local', '.dev.vars', 'wrangler.staging.jsonc']) {
  if (tracked.includes(sensitive) || tracked.some((file) => file.endsWith(`/${sensitive}`))) {
    findings.push({ file: sensitive, line: 0, rule: 'tracked-secret-file' });
  }
}

for (const file of tracked) {
  if (isSkipped(file)) continue;

  const absolute = path.join(ROOT, file);
  let size;
  try {
    size = statSync(absolute).size;
  } catch {
    continue;
  }
  if (size === 0 || size > MAX_BYTES) continue;

  let source;
  try {
    source = readFileSync(absolute, 'utf8');
  } catch {
    continue;
  }
  if (source.includes('\0')) continue;

  const lines = source.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (ALLOW_MARKER.test(line)) continue;

    for (const rule of RULES) {
      const match = rule.pattern.exec(line);
      if (!match) continue;
      if (rule.name === 'generic-credential-assignment' && PLACEHOLDER.test(match[1] ?? '')) {
        continue;
      }
      findings.push({ file, line: index + 1, rule: rule.name });
      break;
    }
  }
}

if (findings.length === 0) {
  console.log(`[secrets] no credential-shaped strings in ${tracked.length} tracked files`);
  process.exit(0);
}

for (const finding of findings) {
  console.error(`[secrets] ${finding.file}:${finding.line} ${finding.rule}`);
}
console.error(
  `\n[secrets] ${findings.length} finding(s). Remove the value, move it to a secret store, ` +
    'add the path to .gitignore, and rotate it. Do not paste the value into this log.',
);
process.exit(1);
