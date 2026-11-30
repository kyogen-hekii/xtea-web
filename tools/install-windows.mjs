// Local Windows x64 install/update only. Never downloads or creates a runtime-inclusive archive.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { digest, json, treeDigest, verifyFiles, walk } from './distribution.mjs';
import {
  assertNode,
  launch,
  releaseDirectory,
  selectRelease,
  separateRoots,
  serverEnvironment,
  withInstallLock,
} from './launch-local.mjs';

// Reviewed runtime trees actually used by the Windows x64 build, not npm dev
// dependencies or any other target's optional/native payload. A lock change
// still requires a new local build and reinspection of this closure.
const runtime = [
  '@img/colour',
  '@img/sharp-win32-x64',
  '@jitl/quickjs-ffi-types',
  '@jitl/quickjs-wasmfile-debug-asyncify',
  '@jitl/quickjs-wasmfile-debug-sync',
  '@jitl/quickjs-wasmfile-release-asyncify',
  '@jitl/quickjs-wasmfile-release-sync',
  'detect-libc',
  'quickjs-emscripten',
  'quickjs-emscripten-core',
  'semver',
  'sharp',
];

function localStage(checkout) {
  const stage = join(checkout, '.scratch', 'distribution');
  const source = join(stage, 'current');
  if (lstatSync(source).isSymbolicLink()) throw new Error('Staging directory must not be a link.');
  const files = new Map(walk(source).map((path) => [path, readFileSync(join(source, path))]));
  const envelope = JSON.parse(readFileSync(join(stage, 'current.envelope.json'), 'utf8'));
  const manifestBytes = files.get('manifest.json');
  if (
    !manifestBytes ||
    digest(manifestBytes) !== envelope.manifestSha256 ||
    envelope.files !== files.size ||
    envelope.extractionVerified !== true
  )
    throw new Error('Staging envelope does not match the local build.');
  const manifest = JSON.parse(manifestBytes);
  if (
    manifest.format !== 'xtea-local-staging' ||
    manifest.profile !== 'current-build-local' ||
    manifest.distributionApproved !== false
  )
    throw new Error('Expected a blocked local inspection stage.');
  verifyFiles(files, manifest);
  const lock = readFileSync(join(checkout, 'package-lock.json'));
  const materials = readFileSync(join(checkout, 'docs/distribution/materials.json'));
  if (
    manifest.lockSha256 !== digest(lock) ||
    !manifest.buildInputs.some(
      (input) =>
        input.path === 'docs/distribution/materials.json' && input.sha256 === digest(materials),
    )
  )
    throw new Error('Local stage is stale: package lock or materials changed; rebuild first.');
  return { files, manifest, lock: JSON.parse(lock), manifestSha256: envelope.manifestSha256 };
}

function installPayload(checkout, directory) {
  const { files, manifest, manifestSha256, lock } = localStage(checkout);
  for (const [path, bytes] of files) {
    const dest = join(directory, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes, { flag: 'wx' });
  }
  const components = runtime.map((name) => {
    const path = 'node_modules/' + name;
    const entry = manifest.dependencies[path];
    const source = join(checkout, path);
    if (
      !entry?.treeSha256 ||
      entry.classification !== 'external' ||
      lstatSync(source).isSymbolicLink()
    )
      throw new Error(`Unreviewed Windows runtime tree: ${path}`);
    for (const dep of Object.keys(lock.packages[path].dependencies ?? {}))
      if (!runtime.includes(dep) || lock.packages[path + '/node_modules/' + dep])
        throw new Error(`Unexpected runtime dependency resolution: ${path} -> ${dep}`);
    const target = join(directory, path);
    for (const file of walk(source)) {
      const destination = join(target, file);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(source, file), destination);
    }
    if (treeDigest(target) !== entry.treeSha256)
      throw new Error(`Runtime payload hash mismatch: ${path}`);
    return { path, version: entry.version, treeSha256: entry.treeSha256 };
  });
  writeFileSync(
    join(directory, 'LOCAL-INSTALL.json'),
    json({
      format: 'xtea-local-install',
      platform: 'win32',
      arch: 'x64',
      distributionApproved: false,
      manifestSha256,
      externalNode: process.versions.node,
      locallyCopiedRuntimeTrees: components,
    }),
  );
  // Smoke the packed entry's syntax and actual native/WASM loading without
  // binding a port, opening a project, or pointing any process at user data.
  const options = {
    cwd: directory,
    env: serverEnvironment(directory, '4317'),
    timeout: 30_000,
    windowsHide: true,
  };
  execFileSync(process.execPath, ['--check', 'server/index.mjs'], options);
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import { DatabaseSync } from 'node:sqlite';
    import { getQuickJS } from 'quickjs-emscripten';
    import sharp from 'sharp';
    new DatabaseSync(':memory:').close();
    await getQuickJS();
    await sharp({create: {width: 1, height: 1, channels: 3, background: '#fff'}}).png().toBuffer();
  `,
    ],
    options,
  );
}

export async function installRelease(root, prepare, activate = true) {
  return withInstallLock(root, async () => {
    const releases = join(root, 'releases');
    mkdirSync(releases, { recursive: true });
    const info = lstatSync(releases);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error('Expected a plain releases directory.');
    const id = randomUUID();
    const pending = mkdtempSync(join(releases, '.pending-'));
    try {
      await prepare(pending);
      renameSync(pending, join(releases, id));
      if (activate) selectRelease(root, id);
      return id;
    } finally {
      rmSync(pending, { recursive: true, force: true });
    }
  });
}

export async function promoteRelease(root, candidate, expected) {
  return withInstallLock(root, () => {
    if (
      readFileSync(join(root, 'active.txt'), 'utf8').trim() !== expected ||
      candidate === expected
    )
      throw new Error('Active release has changed. Review the current selection before promoting.');
    const directory = releaseDirectory(root, candidate);
    const marker = lstatSync(join(directory, 'LOCAL-INSTALL.json'));
    if (!marker.isFile() || marker.isSymbolicLink())
      throw new Error('Not a completed local install.');
    selectRelease(root, candidate);
  });
}

async function main([action, installRoot, dataRoot, option, ...rest]) {
  assertNode();
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Local installer supports Windows x64 only.');
  if (
    !installRoot ||
    !dataRoot ||
    !['install', 'rollback', 'stage', 'rehearse', 'promote'].includes(action) ||
    (action === 'install' && (rest.length || (option && option !== '--backup-confirmed'))) ||
    (action === 'stage' && (option || rest.length)) ||
    (action === 'rollback' && (!option || rest.length)) ||
    (action === 'rehearse' && (!option || rest.length < 2 || rest.length > 3)) ||
    (action === 'promote' && (!option || rest.length !== 2 || rest[1] !== '--backup-confirmed'))
  )
    throw new Error(
      'Usage after <action> <absolute install root> <absolute source data root>: install [--backup-confirmed] | stage | rehearse <candidate ID> <alternate absolute data root> <owner-setup|owner-recover|start> [port] | promote <candidate ID> <expected active ID> --backup-confirmed | rollback <release ID>',
    );
  const [root, data] = separateRoots(installRoot, dataRoot);
  const checkout = dirname(dirname(fileURLToPath(import.meta.url)));
  separateRoots(root, checkout);
  if (action === 'rehearse') {
    const [alternate, lane, port = '4328'] = rest;
    separateRoots(data, alternate);
    separateRoots(checkout, alternate);
    await launch(root, [lane, alternate, port], option);
    return;
  }
  if (action === 'promote') {
    await promoteRelease(root, option, rest[0]);
    console.log(`Selected release ${option}. Project data was not modified.`);
    return;
  }
  mkdirSync(root, { recursive: true });
  if (action === 'rollback') {
    await withInstallLock(root, () => {
      const directory = releaseDirectory(root, option);
      if (!existsSync(join(directory, 'LOCAL-INSTALL.json')))
        throw new Error('Not a completed local install.');
      selectRelease(root, option);
      console.log(`Selected release ${option}; data was not rolled back.`);
    });
    return;
  }
  const id = await installRelease(
    root,
    (pending) => {
      if (action === 'stage' && !existsSync(join(root, 'active.txt')))
        throw new Error('Install an initial release before staging an update.');
      if (
        action === 'install' &&
        existsSync(join(root, 'active.txt')) &&
        option !== '--backup-confirmed'
      )
        throw new Error(
          'Back up each project and retain the prior release ID before updating; then pass --backup-confirmed.',
        );
      installPayload(checkout, pending);
      const launcher = join(root, 'launch-local.mjs');
      if (!existsSync(launcher))
        writeFileSync(launcher, readFileSync(join(checkout, 'tools/launch-local.mjs')), {
          flag: 'wx',
        });
    },
    action !== 'stage',
  );
  console.log(
    `${action === 'stage' ? 'Staged candidate' : 'Selected release'} ${id}. Local use only; no project data was modified.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
