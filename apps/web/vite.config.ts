import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from 'vite';
import { prerenderPlugin, prerenderedRoutesPlugin } from './build/prerender.ts';
import { buildCsp } from './src/lib/csp.ts';
import { OCR_LANGUAGES } from '@pdfshush/pdf-core/ocr/languages';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const nodeRequire = createRequire(import.meta.url);
const OCR_VARIANT = '4.0.0_best_int';

/**
 * The OCR model/font paths are intentionally stable so browsers don't
 * re-download megabytes on every deploy. Their *bytes* therefore have to be part
 * of the service-worker build id, or a model-only upgrade leaves an installed
 * app serving the old model from `cacheFirst` forever.
 */
function ocrAssetFiles(): string[] {
  const files: string[] = [];
  for (const language of OCR_LANGUAGES) {
    try {
      const pkg = nodeRequire.resolve(`@tesseract.js-data/${language.code}/package.json`);
      const file = path.join(path.dirname(pkg), OCR_VARIANT, `${language.code}.traineddata.gz`);
      if (existsSync(file)) files.push(file);
    } catch {
      // The emitting plugin reports the real build error with a full message.
    }
  }
  try {
    const pkg = nodeRequire.resolve('dejavu-fonts-ttf/package.json');
    const font = path.join(path.dirname(pkg), 'ttf', 'DejaVuSans.ttf');
    if (existsSync(font)) files.push(font);
  } catch {
    // Same: let the emitting plugin own the failure.
  }
  return files;
}

/**
 * The Content-Security-Policy is part of the product, not of a deploy config:
 * the trust page explains the policy the app is actually running under, and the
 * offline e2e suite asserts it. Injecting it here means `vite build` output is
 * self-describing, and a deployment cannot forget it.
 *
 * Build only. The dev server needs HMR's websocket and its inline client, and
 * injecting the production policy there would make the two environments behave
 * differently in a way that hides breakage until deploy.
 */
/**
 * Guides as a virtual module.
 *
 * `import.meta.glob` cannot see frontmatter, so an eager glob would ship every
 * draft's full text inside the production bundle even though it is never listed
 * or routed. This resolves the directory at build time and includes a draft only
 * in `serve` (so a writer can preview it). The bundle a visitor downloads
 * therefore contains published articles and nothing else.
 */
function guidesPlugin(rootDir: string): Plugin {
  const virtualId = 'virtual:guides';
  const resolved = `\0${virtualId}`;
  let serve = false;

  return {
    name: 'pdfshush-guides',
    configResolved(config) {
      serve = config.command === 'serve';
    },
    resolveId(id) {
      return id === virtualId ? resolved : undefined;
    },
    load(id) {
      if (id !== resolved) return undefined;

      const directory = path.join(rootDir, 'src', 'content', 'guides');
      let files: string[] = [];
      try {
        files = readdirSync(directory).filter((file) => file.endsWith('.md'));
      } catch {
        return 'export default {}';
      }

      const entries = files
        .map((file) => ({
          file,
          source: readFileSync(path.join(directory, file), 'utf8'),
        }))
        .map((entry) => ({
          ...entry,
          draft: /^draft:\s*(true|"true")\s*$/m.test(entry.source),
        }))
        .filter((entry) => serve || !entry.draft);

      return `export default {${entries
        .map((entry) => `${JSON.stringify(entry.file)}:${JSON.stringify(entry.source)}`)
        .join(',')}};`;
    },
  };
}

function cspPlugin(extraOrigins: readonly string[]): Plugin {
  return {
    name: 'pdfshush-csp',
    apply: 'build',
    transformIndexHtml(html) {
      // `head-prepend` matters: a meta CSP only constrains requests made after
      // it is parsed, so it has to be the first thing in `<head>`.
      return {
        html,
        tags: [
          {
            tag: 'meta',
            attrs: {
              'http-equiv': 'Content-Security-Policy',
              content: buildCsp(extraOrigins),
            },
            injectTo: 'head-prepend',
          },
        ],
      };
    },
  };
}

/**
 * Emits `sw.js` with `__BUILD_ID__` replaced by a hash of the emitted asset
 * names. The asset names are content hashes, so the cache version changes
 * exactly when the build does; a deploy can never serve a stale engine from the
 * previous cache.
 *
 * The hash also covers the public shell files that the worker caches under a
 * stable name. Those are copied to `dist` rather than emitted into the bundle,
 * so a repainted icon or an edited manifest changes no bundle key at all; with
 * the bundle keys alone the new worker would be byte-identical to the old one,
 * never install, and leave an installed app on the previous artwork. The OCR
 * models and text-layer face are hashed too: their URLs are stable by design,
 * so a dependency-only update would otherwise be invisible to this version.
 */
function serviceWorkerPlugin(): Plugin {
  const SHELL_FILES = [
    'favicon.ico',
    'manifest.webmanifest',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
    'icons/apple-touch-icon.png',
  ];

  return {
    name: 'pdfshush-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const hash = createHash('sha256').update(Object.keys(bundle).sort().join('\n'));
      for (const file of SHELL_FILES) {
        const absolute = path.resolve(rootDir, 'public', file);
        // A missing shell file must not fail the build; `no file` is still a
        // distinct input, so its removal changes the id too.
        hash.update(existsSync(absolute) ? readFileSync(absolute) : Buffer.from(file));
      }
      for (const file of ocrAssetFiles()) hash.update(readFileSync(file));
      const buildId = hash.digest('hex').slice(0, 12);
      const source = readFileSync(path.resolve(rootDir, 'service-worker.js'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'sw.js',
        source: source.replaceAll('__BUILD_ID__', buildId),
      });
    },
  };
}

/**
 * Serves the OCR models and the Unicode text-layer face at stable, same-origin
 * paths.
 *
 * Two things matter here and they are both about *not* re-downloading:
 *
 * 1. **Fixed paths, not content hashes.** Tesseract asks for
 *    `<langPath>/<lang>.traineddata.gz` and the text-layer code asks for
 *    `/fonts/DejaVuSans.ttf`. A content-hashed name would change on every build
 *    and force several megabytes down the wire again for an unchanged model.
 *
 * 2. **Every shipped language, but only one is ever fetched.** The recognizer
 *    requests one language per run, so listing twelve costs the visitor nothing
 *    until they pick a non-English document.
 *
 * The `_best_int` traineddata variant is used deliberately: it is the integer
 * requantization of the "best" model, roughly a third of the download and
 * several times faster, with no measured accuracy difference on the benchmark
 * corpus in `tests/ocr`.
 *
 * Responses deliberately carry no `Content-Encoding: gzip` header. Tesseract
 * gunzips the bytes itself; letting the browser decompress them first would
 * make the model look corrupt.
 */
function ocrAssetsPlugin(): Plugin {
  const trainedDataDir = 'tessdata';
  const fontAssetName = 'fonts/DejaVuSans.ttf';
  const variant = '4.0.0_best_int';
  const require = createRequire(import.meta.url);
  const cache: { trained: Map<string, string | null>; font: string | null } = {
    trained: new Map(),
    font: null,
  };

  const resolveTrainedData = (language: string): string | null => {
    if (!/^[a-z]{3}$/.test(language)) return null;
    if (cache.trained.has(language)) return cache.trained.get(language) ?? null;
    let resolved: string | null = null;
    try {
      const packageJson = require.resolve(`@tesseract.js-data/${language}/package.json`);
      const candidate = path.join(path.dirname(packageJson), variant, `${language}.traineddata.gz`);
      if (existsSync(candidate)) resolved = candidate;
    } catch {
      resolved = null;
    }
    cache.trained.set(language, resolved);
    return resolved;
  };

  const resolveFont = (): string | null => {
    if (cache.font) return cache.font;
    try {
      const packageJson = require.resolve('dejavu-fonts-ttf/package.json');
      const candidate = path.join(path.dirname(packageJson), 'ttf', 'DejaVuSans.ttf');
      if (existsSync(candidate)) cache.font = candidate;
    } catch {
      cache.font = null;
    }
    return cache.font;
  };

  const send = (response: import('node:http').ServerResponse, file: string, type: string) => {
    const body = readFileSync(file);
    response.setHeader('Content-Type', type);
    response.setHeader('Content-Length', String(body.byteLength));
    // Versioned by the dependency, not by the build; a long cache is correct.
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    response.end(body);
  };

  return {
    name: 'pdfshush-ocr-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' || !request.url) return next();
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        } catch {
          return next();
        }

        if (pathname === `/${fontAssetName}`) {
          const file = resolveFont();
          if (!file) {
            response.statusCode = 404;
            response.end('Font not installed');
            return;
          }
          send(response, file, 'font/ttf');
          return;
        }

        const match = pathname.match(/^\/tessdata\/([a-z]{3})\.traineddata\.gz$/);
        if (match) {
          const file = resolveTrainedData(match[1]!);
          if (!file) {
            response.statusCode = 404;
            response.end('Language model not installed');
            return;
          }
          send(response, file, 'application/gzip');
          return;
        }

        next();
      });
    },
    generateBundle() {
      for (const language of OCR_LANGUAGES) {
        const file = resolveTrainedData(language.code);
        if (!file) {
          this.error(
            `Missing OCR language data for "${language.code}". Add @tesseract.js-data/${language.code} as a devDependency.`,
          );
        }
        this.emitFile({
          type: 'asset',
          fileName: `${trainedDataDir}/${language.code}.traineddata.gz`,
          source: readFileSync(file!),
        });
      }

      const font = resolveFont();
      if (!font) {
        this.error(
          'Missing the Unicode text-layer font. Add dejavu-fonts-ttf as a devDependency.',
        );
      }
      this.emitFile({ type: 'asset', fileName: fontAssetName, source: readFileSync(font!) });
    },
  };
}

/**
 * Preview only: a missing `/assets/*` file must be a 404, not the SPA shell.
 *
 * Vite preview's history fallback returns index.html for every unknown path. A
 * tab from an older build then receives HTML where it expected CSS or a module:
 * the stylesheet has zero rules (so `error` never fires) and the module fails as
 * a MIME error. Production servers already behave this way; preview should too.
 */
function previewAsset404Plugin(): Plugin {
  return {
    name: 'pdfshush-preview-assets-404',
    configurePreviewServer(server) {
      server.middlewares.use((request, response, next) => {
        if (request.method !== 'GET' || !request.url) return next();
        let pathname: string;
        try {
          pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        } catch {
          return next();
        }
        if (!pathname.startsWith('/assets/')) return next();
        const distDir = path.resolve(rootDir, 'dist');
        const file = path.resolve(distDir, `.${pathname}`);
        if (!file.startsWith(distDir + path.sep)) {
          response.statusCode = 404;
          response.end('Not found');
          return;
        }
        if (existsSync(file)) return next();
        response.statusCode = 404;
        response.setHeader('content-type', 'text/plain; charset=utf-8');
        response.end('Not found');
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, rootDir, '');
  // Comma-separated origins for self-hosters whose AI endpoint is not in the
  // shipped allowlist. Empty by default: the hosted build stays closed.
  const extraCspOrigins = (env.VITE_CSP_CONNECT_EXTRA ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  const edgeProxy = {
    '/api': {
      target: 'http://localhost:8787',
      changeOrigin: true,
    },
  };

  /**
   * `vite preview` falls back to `server.proxy`, so it used to forward `/api`
   * to a Worker that the preview command does not start. Every API call then
   * became a `502 Bad Gateway`, which Chromium and WebKit log as a console
   * error and the cross-browser gate fails on. The Worker is optional for every
   * tool, so preview is too: opt in with `VITE_PREVIEW_PROXY=http://localhost:8787`
   * when the Worker is running, otherwise let `/api` fall through to the SPA.
   */
  const previewProxyTarget = (env.VITE_PREVIEW_PROXY ?? '').trim();
  const previewProxy: Record<string, ProxyOptions> = previewProxyTarget
    ? {
        '/api': {
          target: previewProxyTarget,
          changeOrigin: true,
        },
      }
    : {};

  return {
    plugins: [
      react(),
      tailwindcss(),
      guidesPlugin(rootDir),
      cspPlugin(extraCspOrigins),
      ocrAssetsPlugin(),
      serviceWorkerPlugin(),
      previewAsset404Plugin(),
      prerenderPlugin({
        rootDir,
        ...(env.VITE_SITE_ORIGIN ? { siteOrigin: env.VITE_SITE_ORIGIN } : {}),
      }),
      prerenderedRoutesPlugin(rootDir),
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, './src'),
      },
    },
    worker: {
      // Module workers let us import pdf-core (and the pdf.js worker URL) with
      // static ESM syntax inside the worker file.
      format: 'es',
    },
    server: {
      port: 5173,
      host: true,
      // The SPA calls `/api/*` same-origin. Without this the browser would talk to
      // the Worker on :8787 cross-origin, which needs a CORS layer and
      // `SameSite=None` cookies (i.e. `Secure`, i.e. HTTPS even in dev). Proxying
      // keeps the session cookie `SameSite=Lax` and needs no CORS at all.
      // Production serves web and /api from one Worker on one origin the same way.
      // Start the Worker with `pnpm dev:edge`; the tools themselves do not need it.
      proxy: edgeProxy,
    },
    // Deliberately not inherited from `server.proxy`; see previewProxyTarget.
    preview: {
      proxy: previewProxy,
    },
    build: {
      target: 'es2022',
      sourcemap: true,
      rolldownOptions: {
        output: {
          // Vite 8/Rolldown: object and function `manualChunks` are gone, so the
          // vendor split is expressed as named code-splitting groups. Third-party
          // code changes on a different cadence than ours, so giving it stable
          // names keeps a tool deploy from invalidating the whole cache.
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](?:react|react-dom|scheduler|react-router|react-router-dom)[\\/]/,
              },
              {
                name: 'vendor-ui',
                test: /node_modules[\\/](?:@radix-ui|@dnd-kit|@floating-ui|sonner|lucide-react|tailwind-merge|clsx|class-variance-authority|cmdk)[\\/]/,
              },
              {
                name: 'vendor-motion',
                test: /node_modules[\\/](?:animejs|motion|framer-motion)[\\/]/,
              },
            ],
          },
        },
      },
    },
  };
});
