/**
 * Dependency resolution for the OCR benchmark.
 *
 * The benchmark lives at the repo root, but its dependencies are declared by
 * the packages that own them: canvas by pdf-core (it renders the fixtures) and
 * tesseract.js by the web app (it is the engine under test). Resolving through
 * those package.json files keeps the benchmark honest: it always runs the exact
 * versions the product ships, and nothing has to be duplicated at the root.
 */

import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const coreRequire = createRequire(path.join(ROOT, 'packages', 'pdf-core', 'package.json'));
const webRequire = createRequire(path.join(ROOT, 'apps', 'web', 'package.json'));

export const canvas = coreRequire('@napi-rs/canvas');
export const tesseract = webRequire('tesseract.js');
export const webResolve = webRequire;
