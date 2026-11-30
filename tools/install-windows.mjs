// Shared local installer; direct CLI entry is Windows x64. No downloads or export profile.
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
const commonRuntime = [
  '@img/colour',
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

export function localRuntimeTrees(platform, arch) {
  if (platform === 'win32' && arch === 'x64') return [...commonRuntime, '@img/sharp-win32-x64'];
  if (platform === 'darwin' && ['x64', 'arm64'].includes(arch))
    return [...commonRuntime, `@img/sharp-darwin-${arch}`, `@img/sharp-libvips-darwin-${arch}`];
  throw new Error('Unsupported local installer target. Use Windows x64 or macOS arm64/x64.');
}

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

export function localRuntimeEvidence(platform, arch, manifest, lock, observe) {
  const runtime = localRuntimeTrees(platform, arch);
  return runtime.map((name) => {
    const path = 'node_modules/' + name;
    const entry = manifest.dependencies[path];
    const locked = lock.packages[path];
    if (
      !locked ||
      entry?.classification !== 'external' ||
      entry.version !== locked.version ||
      entry.integrity !== locked.integrity ||
      (locked.os && !locked.os.includes(platform)) ||
      (locked.cpu && !locked.cpu.includes(arch))
    )
      throw new Error(`Unexpected runtime package: ${path}`);
    for (const dep of Object.keys(locked.dependencies ?? {}))
      if (!runtime.includes(dep) || lock.packages[path + '/node_modules/' + dep])
        throw new Error(`Unexpected runtime dependency resolution: ${path} -> ${dep}`);
    const locallyObserved =
      !entry.treeSha256 &&
      platform === 'darwin' &&
      name.startsWith('@img/sharp-') &&
      manifest.dependencyObservations[path]?.installed &&
      manifest.dependencyObservations[path]?.targetApplicable;
    if (!entry.treeSha256 && !locallyObserved) throw new Error(`Unreviewed runtime tree: ${path}`);
    const treeSha256 = observe(path, name, entry.version);
    if (entry.treeSha256 && treeSha256 !== entry.treeSha256)
      throw new Error(`Runtime payload hash mismatch: ${path}`);
    return {
      path,
      version: entry.version,
      treeSha256,
      evidence: locallyObserved ? 'observed-local-native-only' : 'reviewed-tree',
      notices: entry.notices.map(({ path }) => path.replace(/^docs\/distribution\//, '')),
      blocker: entry.blocker ?? null,
    };
  });
}

function installPayload(checkout, directory, platform, arch) {
  const { files, manifest, manifestSha256, lock } = localStage(checkout);
  for (const [path, bytes] of files) {
    const dest = join(directory, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes, { flag: 'wx' });
  }
  const components = localRuntimeEvidence(platform, arch, manifest, lock, (path, name, version) => {
    const source = join(checkout, path);
    if (lstatSync(source).isSymbolicLink()) throw new Error(`Linked runtime tree: ${path}`);
    const before = treeDigest(source);
    const identity = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'));
    if (identity.name !== name || identity.version !== version)
      throw new Error(`Runtime package identity mismatch: ${path}`);
    const target = join(directory, path);
    for (const file of walk(source)) {
      const destination = join(target, file);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(join(source, file), destination);
    }
    if (treeDigest(target) !== before)
      throw new Error(`Runtime source changed during copy: ${path}`);
    return before;
  });
  writeFileSync(
    join(directory, 'LOCAL-INSTALL.json'),
    json({
      format: 'xtea-local-install',
      platform,
      arch,
      externalPrerequisites: ['Node >=24.19.0 <25', 'modern browser'],
      externalOptional: ['pg (not copied; PostgreSQL unavailable in the default local install)'],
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

export async function runLocalInstaller(
  platform,
  [action, installRoot, dataRoot, option, ...rest],
) {
  assertNode();
  if (process.platform !== platform) throw new Error(`Run this installer on ${platform}.`);
  localRuntimeTrees(platform, process.arch);
  if (
    !installRoot ||
    !dataRoot ||
    !['install', 'rollback', 'stage', 'rehearse', 'promote', 'recover'].includes(action) ||
    (['install', 'stage'].includes(action) && (option || rest.length)) ||
    (action === 'rollback' && (!option || rest.length !== 1)) ||
    (['rehearse', 'recover'].includes(action) && (!option || rest.length < 2 || rest.length > 3)) ||
    (action === 'promote' && (!option || rest.length !== 2 || rest[1] !== '--backup-confirmed'))
  )
    throw new Error(
      'Usage after <action> <absolute install root> <absolute source data root>: install | stage | rehearse <candidate ID> or recover <retained ID> <alternate absolute data root> <owner-setup|owner-recover|start> [port] | promote <candidate ID> <expected active ID> --backup-confirmed | rollback <retained ID> <expected active ID>',
    );
  const [root, data] = separateRoots(installRoot, dataRoot);
  const checkout = dirname(dirname(fileURLToPath(import.meta.url)));
  separateRoots(root, checkout);
  if (action === 'rehearse' || action === 'recover') {
    const [alternate, lane, port = '4328'] = rest;
    separateRoots(data, alternate);
    separateRoots(checkout, alternate);
    await launch(root, [lane, alternate, port], option, action === 'recover');
    return;
  }
  if (action === 'promote') {
    await promoteRelease(root, option, rest[0]);
    console.log(`Selected release ${option}. Project data was not modified.`);
    return;
  }
  mkdirSync(root, { recursive: true });
  if (action === 'rollback') {
    await promoteRelease(root, option, rest[0]);
    console.log(
      `Selected release ${option}; data was not rolled back. Use recover with a separate data root.`,
    );
    return;
  }
  const id = await installRelease(
    root,
    (pending) => {
      if (action === 'stage' && !existsSync(join(root, 'active.txt')))
        throw new Error('Install an initial release before staging an update.');
      if (action === 'install' && existsSync(join(root, 'active.txt')))
        throw new Error(
          'An active release exists. Back up projects, then stage, rehearse and promote.',
        );
      installPayload(checkout, pending, platform, process.arch);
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
  await runLocalInstaller('win32', process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
