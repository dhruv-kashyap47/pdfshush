/**
 * Resolve hook: let a `.js` specifier fall back to the `.ts` source beside it.
 *
 * pdf-core is written with NodeNext-style `.js` import specifiers, which is
 * correct for a package that is consumed through a bundler. Node's type
 * stripping can run those files, but it will not rewrite a specifier, so
 * `./preprocess.js` does not resolve to `./preprocess.ts`.
 *
 * Rather than duplicate product logic in the benchmark (which is exactly how a
 * benchmark stops measuring the product), the benchmark registers this hook and
 * imports the real modules.
 */

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (specifier.endsWith('.js')) {
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
    throw error;
  }
}
