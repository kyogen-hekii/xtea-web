import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Real TrueType fixture already shipped in our pinned Playwright dependency. Read
// in Node tests only; do not redistribute a system font or use it in production.
const assets = join(
  dirname(fileURLToPath(import.meta.resolve('playwright-core/package.json'))),
  'lib/vite/recorder/assets',
);
const font = readdirSync(assets).find((name) => /^codicon-.*\.ttf$/.test(name));
if (!font) throw new Error('Pinned Playwright TrueType test fixture is missing');
export const assetFontFixture = readFileSync(join(assets, font));
export const assetImageFixture = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==',
  'base64',
);
export const assetAttachmentFixture = Buffer.from([0, 255, 1, 128, 13, 10]);
