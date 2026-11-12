import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { exportRuntimeFunctionsXml } from '@xtea/legacy-import';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';

test('G07.4 logical source paths restore under spaces/Japanese alternate roots; Windows and POSIX absolute/traversal spellings fail closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea portable 日本語-'));
  const source = new ProjectStore(join(root, 'source root 元'));
  const target = new ProjectStore(join(root, 'alternate root 復元'));
  try {
    const f = reportFixture('PortablePaths');
    const id = source.importLegacy({
      name: 'Portable import',
      files: [
        {
          name: 'original.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    }).id;
    const state = source.application(id);
    source.saveApplication(id, 0, state.definition);
    const bundle = source.exportBackup(id);
    const sourceFiles = bundle.files.filter((file) => file.path.startsWith('sources/'));
    expect(sourceFiles).toHaveLength(2);
    expect(sourceFiles.every((file) => !file.path.includes('\\'))).toBe(true);
    const sentinel = target.create({ name: 'Never replace' });
    const untouched = target.application(sentinel.id);
    for (const path of [
      '/tmp/escape',
      'C:/escape',
      'C:\\escape',
      '\\\\server\\share\\escape',
      '../escape',
      'sources/../../escape',
      'sources\\escape.json',
    ]) {
      const invalid = structuredClone(bundle);
      invalid.files[0]!.path = path;
      expect(() => target.previewBackup(Buffer.from(JSON.stringify(invalid))), path).toThrow(
        /パス|形式/,
      );
      expect(target.application(sentinel.id)).toEqual(untouched);
      expect(readdirSync(join(target.root, '.project-restores'))).toEqual([]);
    }
    const restored = target.confirmRestore(
      target.previewBackup(Buffer.from(JSON.stringify(bundle))).id,
    );
    expect(restored.id).not.toBe(id);
    expect(new ProjectStore(target.root).application(restored.id)).toEqual(source.application(id));
    for (const file of sourceFiles)
      expect(readFileSync(join(target.root, restored.id, file.path))).toEqual(
        Buffer.from(file.base64, 'base64'),
      );
    expect(target.application(sentinel.id)).toEqual(untouched);
    expect(source.exportBackup(id).files).toEqual(bundle.files);
  } finally {
    await source.closeExecutions();
    await target.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
