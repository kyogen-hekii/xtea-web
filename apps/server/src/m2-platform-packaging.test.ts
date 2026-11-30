import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { componentInventory, componentNotices } from '../../../tools/distribution-components.mjs';
import {
  installRelease,
  localRuntimeEvidence,
  localRuntimeTrees,
  promoteRelease,
} from '../../../tools/install-windows.mjs';
import { digest } from '../../../tools/distribution.mjs';
import {
  launch,
  separateRoots,
  serverEnvironment,
  withInstallLock,
} from '../../../tools/launch-local.mjs';

test('local update lock and failed preparation leave the prior release and separate data intact', async () => {
  const home = mkdtempSync(join(tmpdir(), 'xtea install 日本 '));
  const install = join(home, 'install');
  const data = join(home, 'business data');
  const active = () => readFileSync(join(install, 'active.txt'), 'utf8').trim();
  try {
    const canonical = realpathSync.native(home);
    expect(separateRoots(install, data)).toEqual([
      join(canonical, 'install'),
      join(canonical, 'business data'),
    ]);
    expect(() => separateRoots(install, join(install, 'data'))).toThrow(/must not contain/);
    expect(() => separateRoots(install, home)).toThrow(/must not contain/);
    mkdirSync(install);
    mkdirSync(data);
    writeFileSync(join(data, 'keep.txt'), 'keep');
    const first = await installRelease(install, (pending) =>
      writeFileSync(join(pending, 'version.txt'), 'v1'),
    );
    expect(active()).toBe(first);
    await withInstallLock(install, async () => {
      await expect(
        installRelease(install, () => {
          throw Error('must not run');
        }),
      ).rejects.toThrow('in use');
    });
    await expect(
      installRelease(install, (pending) => {
        writeFileSync(join(pending, 'version.txt'), 'broken');
        throw Error('native smoke failed');
      }),
    ).rejects.toThrow('native smoke failed');
    expect(active()).toBe(first);
    expect(readdirSync(join(install, 'releases'))).toEqual([first]);
    const second = await installRelease(install, (pending) =>
      writeFileSync(join(pending, 'version.txt'), 'v2'),
    );
    expect(active()).toBe(second);
    expect(readFileSync(join(install, 'releases', first, 'version.txt'), 'utf8')).toBe('v1');
    expect(readFileSync(join(data, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(install, 'operation.lock'))).toBe(false);
    expect(serverEnvironment(data, '4328')).toMatchObject({
      XTEA_HOST: '127.0.0.1',
      XTEA_DATA_DIR: data,
      XTEA_PORT: '4328',
    });
    expect(() => serverEnvironment(data, '65536')).toThrow(/Port/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('installed launcher uses the active release from another cwd and selects the explicit alternate root', async () => {
  const home = mkdtempSync(join(tmpdir(), 'xtea launch 日本 '));
  try {
    const install = join(realpathSync.native(home), 'installed app');
    const alternate = join(realpathSync.native(home), 'alternate 復元');
    mkdirSync(install);
    const launcher = join(install, 'launch-local.mjs');
    copyFileSync(new URL('../../../tools/launch-local.mjs', import.meta.url), launcher);
    const id = await installRelease(install, (pending) => {
      mkdirSync(join(pending, 'server'));
      writeFileSync(
        join(pending, 'server', 'index.mjs'),
        `
        console.log(JSON.stringify({ cwd: process.cwd(), args: process.argv.slice(2),
          root: process.env.XTEA_DATA_DIR, host: process.env.XTEA_HOST,
          port: process.env.XTEA_PORT, skip: process.env.XTEA_DEV_SKIP_LOGIN ?? null }));
        process.exitCode = 7;
      `,
      );
    });
    const result = spawnSync(process.execPath, [launcher, 'owner-setup', alternate, '4341'], {
      cwd: realpathSync.native(home),
      encoding: 'utf8',
      timeout: 10_000,
      env: { ...process.env, XTEA_DEV_SKIP_LOGIN: '1', XTEA_HOST: 'invalid' },
    });
    expect(result.status, result.stderr).toBe(7);
    expect(JSON.parse(result.stdout)).toEqual({
      cwd: join(install, 'releases', id),
      args: ['owner', 'setup'],
      root: alternate,
      host: '127.0.0.1',
      port: '4341',
      skip: null,
    });
    expect(existsSync(alternate)).toBe(true);
    expect(existsSync(join(install, 'operation.lock'))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a staged release rehearses on isolated data without replacing the active pointer; promotion is compare-and-swap', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea candidate 日本 '));
  const oldExit = process.exitCode;
  try {
    const install = join(root, 'installed');
    const data = join(root, 'main');
    const alternate = join(root, 'recovered');
    mkdirSync(install);
    mkdirSync(data);
    const previous = await installRelease(install, () => {});
    const active = () => readFileSync(join(install, 'active.txt'), 'utf8').trim();
    writeFileSync(join(data, 'original.txt'), 'unchanged');
    const candidate = await installRelease(
      install,
      (pending) => {
        mkdirSync(join(pending, 'server'));
        writeFileSync(join(pending, 'LOCAL-INSTALL.json'), '{}');
        writeFileSync(
          join(pending, 'server', 'index.mjs'),
          `import {writeFileSync} from 'node:fs';
        import {join} from 'node:path';
        writeFileSync(join(process.env.XTEA_DATA_DIR, 'rehearsed.txt'), process.env.XTEA_PORT);`,
        );
      },
      false,
    );
    expect(active()).toBe(previous);
    await launch(install, ['start', alternate, '4328'], candidate);
    expect(readFileSync(join(alternate, 'rehearsed.txt'), 'utf8')).toBe('4328');
    expect(active()).toBe(previous);
    await expect(promoteRelease(install, candidate, candidate)).rejects.toThrow('changed');
    expect(active()).toBe(previous);
    await promoteRelease(install, candidate, previous);
    expect(active()).toBe(candidate);
    await expect(launch(install, ['start', alternate], candidate)).rejects.toThrow(
      'already active',
    );
    await launch(install, ['start', alternate, '4340'], candidate, true);
    expect(readFileSync(join(alternate, 'rehearsed.txt'), 'utf8')).toBe('4340');
    expect(active()).toBe(candidate);
    expect(readFileSync(join(data, 'original.txt'), 'utf8')).toBe('unchanged');
    expect(existsSync(join(data, 'rehearsed.txt'))).toBe(false);
    expect(existsSync(join(install, 'operation.lock'))).toBe(false);
  } finally {
    process.exitCode = oldExit;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Mac target plan selects only the matching native trees and labels observed hashes without granting approval', () => {
  const { dependencies } = JSON.parse(
    readFileSync(new URL('../../../docs/distribution/materials.json', import.meta.url), 'utf8'),
  );
  const lock = JSON.parse(
    readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'),
  );
  for (const arch of ['arm64', 'x64']) {
    const names = localRuntimeTrees('darwin', arch);
    const local = [`@img/sharp-darwin-${arch}`, `@img/sharp-libvips-darwin-${arch}`];
    expect(names.filter((name) => name.startsWith('@img/sharp-'))).toEqual(local);
    expect(names).not.toContain('pg');
    const manifest = {
      dependencies,
      dependencyObservations: Object.fromEntries(
        local.map((name) => ['node_modules/' + name, { installed: true, targetApplicable: true }]),
      ),
    };
    const observe = (path: string) => dependencies[path].treeSha256 ?? 'a'.repeat(64);
    const evidence = localRuntimeEvidence('darwin', arch, manifest, lock, observe);
    expect(evidence.filter((entry) => entry.evidence === 'observed-local-native-only')).toEqual(
      local.map((name) =>
        expect.objectContaining({
          path: 'node_modules/' + name,
          treeSha256: 'a'.repeat(64),
          blocker: expect.any(String),
        }),
      ),
    );
    expect(() =>
      localRuntimeEvidence(
        'darwin',
        arch,
        { ...manifest, dependencyObservations: {} },
        lock,
        observe,
      ),
    ).toThrow('Unreviewed runtime tree');
  }
  expect(() => localRuntimeTrees('darwin', 'ia32')).toThrow('Unsupported');
  expect(() =>
    localRuntimeEvidence(
      'win32',
      'x64',
      { dependencies, dependencyObservations: {} },
      lock,
      () => 'stale',
    ),
  ).toThrow('hash mismatch');
});

test('server parser notices are version-pinned, distinct from external PostgreSQL terms', () => {
  const root = new URL('../../../', import.meta.url);
  const catalog = JSON.parse(
    readFileSync(new URL('docs/distribution/materials.json', root), 'utf8'),
  );
  const lock = JSON.parse(readFileSync(new URL('package-lock.json', root), 'utf8'));
  const output = 'server/index.mjs';
  const inventory = componentInventory(catalog, lock, [
    { path: output, contributors: ['node_modules/parse5', 'node_modules/entities'] },
  ]);
  for (const [name, classification, copyright] of [
    ['parse5', 'bundled', 'Ivan Nikulin'],
    ['entities', 'bundled', 'Felix Böhm'],
    ['pg', 'external', 'Brian Carlson'],
  ]) {
    const component = inventory.packages.find((entry) => entry.name === name)!;
    const [notice] = component.notices;
    const bytes = readFileSync(new URL('docs/distribution/' + notice!.path, root));
    expect(digest(bytes)).toBe(notice!.sha256);
    expect(bytes.toString()).toContain(copyright);
    expect(component.includedIn).toEqual(classification === 'bundled' ? [output] : []);
    expect(component.classification).toBe(classification);
    expect(componentNotices(inventory)).toContain(`Text: ${notice!.path}`);
  }
  expect(inventory.packages.filter((entry) => ['pg-types', 'pgpass'].includes(entry.name))).toEqual(
    [
      expect.objectContaining({
        classification: 'external',
        blocker: expect.any(String),
        notices: [],
      }),
      expect.objectContaining({
        classification: 'external',
        blocker: expect.any(String),
        notices: [],
      }),
    ],
  );
});

test('component inventory correlates lock and contributors while preserving font and native obligations', () => {
  const catalog = JSON.parse(
    readFileSync(new URL('../../../docs/distribution/materials.json', import.meta.url), 'utf8'),
  );
  const lock = JSON.parse(
    readFileSync(new URL('../../../package-lock.json', import.meta.url), 'utf8'),
  );
  const inventory = componentInventory(catalog, lock, [
    { path: 'server/index.mjs', contributors: ['node_modules/bwip-js', 'node_modules/bwip-js'] },
  ]);
  expect(inventory.distributionApproved).toBe(false);
  expect(inventory.packages).toHaveLength(Object.keys(catalog.dependencies).length);
  expect(inventory.packages.find((c) => c.name === 'bwip-js')).toMatchObject({
    version: lock.packages['node_modules/bwip-js'].version,
    includedIn: ['server/index.mjs'],
  });
  expect(inventory.packages.find((c) => c.name === '@img/sharp-win32-x64')?.includedIn).toEqual([]);
  expect(inventory.assets.find((a) => a.path.includes('noto-sans-jp'))?.includedIn).toEqual([]);
  const notices = componentNotices(inventory);
  for (const phrase of [
    'NOT APPROVED',
    'LGPLv3',
    'MPL-1.1',
    'patent',
    'libvips-42.dll',
    'INCONSOLATA',
    'standard-14-afm-metric-data',
    'noto-sans-jp',
    'Static resources',
  ])
    expect(notices).toContain(phrase);
  expect(
    componentNotices(
      componentInventory(catalog, lock, [
        { path: 'server/index.mjs', contributors: ['node_modules/bwip-js'] },
      ]),
    ),
  ).toBe(notices);
});
