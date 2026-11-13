import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

type CapturedInputs = {
  o09Provenance: {
    inputAssetHashes: Record<string, string>;
    inputSnapshots?: { path: string; snapshot: string; sha256: string }[];
  };
};
/** Read the exact qualified capture input, not a later producer's mutable XML. */
export function readO09CapturedInput(capture: CapturedInputs, path: string, root = '.') {
  const digest = capture.o09Provenance.inputAssetHashes[path];
  if (!digest || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Invalid captured input hash: ' + path);
  const snapshot = capture.o09Provenance.inputSnapshots?.find((input) => input.path === path);
  if (snapshot && snapshot.sha256 !== digest)
    throw Error('Captured input snapshot/hash differs: ' + path);
  const bytes = readFileSync(resolve(root, snapshot?.snapshot ?? path));
  if (createHash('sha256').update(bytes).digest('hex') !== digest)
    throw Error('Stale captured input: ' + path);
  return bytes.toString('utf8');
}
