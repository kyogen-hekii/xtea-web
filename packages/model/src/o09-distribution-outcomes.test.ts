import { expect, test } from 'vitest';
import { digest, json, verifyFiles } from '../../../tools/distribution.mjs';
import { o09ModelerDefinition } from '../../../tests/fixtures/o09-modeler-outcomes';

/** Verifier input fixture only: not an actual build, shipping profile or legal approval. */
function staged(imported: boolean) {
  const definition = o09ModelerDefinition(imported);
  const payload = Buffer.from(JSON.stringify(definition));
  const notice = Buffer.from('Unit fixture notice; not permission to distribute.');
  const files = new Map([
    ['definition.json', payload],
    ['licenses/fixture.txt', notice],
  ]);
  const manifest = {
    files: [...files].map(([path, bytes]) => ({
      path,
      bytes: bytes.length,
      sha256: digest(bytes),
      classification: 'bundled',
      contributors: ['unit-fixture'],
    })),
  };
  files.set('manifest.json', Buffer.from(json(manifest)));
  return { definition, files, manifest };
}

test.each(['Web', 'imported'] as const)(
  'O09 distribution %s verifies definition payloads, refuses missing attribution and detects stale artifacts',
  (route) => {
    const f = staged(route === 'imported'),
      before = JSON.stringify(f.definition);
    expect(verifyFiles(f.files, f.manifest)).toBe(true);
    for (const mutate of [
      (candidate: ReturnType<typeof staged>) => {
        candidate.files.delete('licenses/fixture.txt');
      },
      (candidate: ReturnType<typeof staged>) => {
        candidate.files.set('unclassified.bin', Buffer.from('extra'));
      },
      (candidate: ReturnType<typeof staged>) => {
        candidate.files.set('manifest.json', Buffer.from('{}'));
      },
      (candidate: ReturnType<typeof staged>) => {
        candidate.manifest.files[0]!.contributors = [];
        candidate.files.set('manifest.json', Buffer.from(json(candidate.manifest)));
      },
      (candidate: ReturnType<typeof staged>) => {
        candidate.manifest.files[0]!.classification = 'excluded';
        candidate.files.set('manifest.json', Buffer.from(json(candidate.manifest)));
      },
    ]) {
      const candidate = staged(route === 'imported');
      mutate(candidate);
      expect(() => verifyFiles(candidate.files, candidate.manifest)).toThrow();
    }
    // A previously valid envelope must not bless bytes changed after its inventory snapshot.
    f.files.set(
      'definition.json',
      Buffer.from(JSON.stringify({ ...f.definition, mappings: [{ stale: true }] })),
    );
    expect(() => verifyFiles(f.files, f.manifest)).toThrow('Artifact hash mismatch');
    expect(JSON.stringify(f.definition)).toBe(before);
    const fresh = staged(route === 'imported');
    expect(verifyFiles(fresh.files, fresh.manifest)).toBe(true);
  },
);
