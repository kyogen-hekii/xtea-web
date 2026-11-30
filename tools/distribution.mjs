// Local-only build staging and reviewed dev resources. Not legal approval or deployment.
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getMimeType } from 'hono/utils/mime';
import { safeName, unzip, zip } from './distribution-zip.mjs';
import { validateCssBuild } from './distribution-css.mjs';
import {
  componentInventory,
  componentNotices,
  stagedNoticePath,
} from './distribution-components.mjs';

export const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const json = (value) => JSON.stringify(value, null, 2) + '\n';
const slash = (p) => p.replaceAll('\\', '/');
const fail = (message) => {
  throw new Error(message);
};
export function walk(root, prefix = '') {
  const result = [];
  if (!existsSync(root)) return result;
  for (const e of readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name, 'en'),
  )) {
    if (e.name === 'node_modules' || e.name === '.git') continue;
    const name = prefix + e.name;
    const path = resolve(root, e.name);
    if (lstatSync(path).isSymbolicLink()) fail(`Unclassified link: ${path}`);
    if (e.isDirectory()) result.push(...walk(path, name + '/'));
    else if (e.isFile()) result.push(name);
    else fail(`Unsupported file: ${path}`);
  }
  return result;
}
export function treeDigest(root) {
  return digest(json(walk(root).map((path) => [path, digest(readFileSync(resolve(root, path)))])));
}
// Optional target payloads can be absent (e.g. Windows sharp on Mac). External
// uninspected payloads never become permission to include them in this profile.
export function dependencyObservation(root, path, entry, reviewed, target = process) {
  const supports = (values, value) =>
    !values?.length ||
    (!values.includes('!' + value) &&
      (!values.some((v) => !v.startsWith('!')) || values.includes(value)));
  const installed = existsSync(resolve(root, safeName(path)));
  return {
    installed,
    targetApplicable: supports(entry.os, target.platform) && supports(entry.cpu, target.arch),
    optional: entry.optional === true,
    classification: reviewed.classification,
    payloadEvidence: !installed
      ? 'absent'
      : reviewed.treeSha256
        ? 'reviewed-tree'
        : 'uninspected-not-shipped',
  };
}
const assetPattern = /\.(?:ttf|otf|woff2?|wasm|png|jpe?g|gif|svg|webp|ico|pdf|afm|pfb)$/i;
export function checkoutInputs(root) {
  const code = [
    ...['apps', 'packages'].flatMap((p) => walk(resolve(root, p), p + '/')),
    'tools/subdb.ts',
  ].filter((p) => !/(?:^|\/)(?:dist|\.scratch)\//.test(p) && !/\.test\.[^/]+$/.test(p));
  const assets = ['apps', 'packages', 'tests', 'examples']
    .flatMap((p) => walk(resolve(root, p), p + '/'))
    .filter((p) => assetPattern.test(p));
  return { code: code.sort(), assets: [...new Set(assets)].sort() };
}
/** Explicit dependency-owned static payloads, never project-authored source or
 * arbitrary files copied out of node_modules. All output names and bytes are
 * reviewed; notices must belong to the same bundled dependency. */
export function dependencyResources(root, catalog) {
  const outputs = new Set(
    Object.keys(catalog.assets ?? {})
      .filter((p) => p.startsWith('apps/web/public/'))
      .map((p) => 'web/' + p.slice('apps/web/public/'.length)),
  );
  const result = [];
  for (const [owner, dependency] of Object.entries(catalog.dependencies)) {
    for (const resource of dependency.resources ?? []) {
      if (dependency.classification !== 'bundled' || !dependency.treeSha256)
        fail(`Unreviewed dependency resource owner: ${owner}`);
      const path = safeName(resource.path),
        shipPath = safeName(resource.shipPath);
      if (
        !path.startsWith(owner + '/') ||
        !shipPath.startsWith('web/assets/vendor/') ||
        outputs.has(shipPath)
      )
        fail(`Unsafe/duplicate dependency resource: ${path}: ${shipPath}`);
      if (!dependency.notices.some((notice) => notice.path === resource.notice))
        fail(`Absent dependency resource notice: ${path}`);
      const bytes = readFileSync(resolve(root, path));
      if (bytes.length !== resource.bytes || digest(bytes) !== resource.sha256)
        fail(`Stale dependency resource: ${path}`);
      outputs.add(shipPath);
      result.push({ ...resource, owner, data: bytes });
    }
  }
  return result;
}
export function distributionResourcePlugin(root = process.cwd()) {
  return {
    name: 'xtea-reviewed-dependency-resources',
    configureServer(server) {
      const { catalog } = loadInventory(root);
      // Snapshot only verified bytes, just as generateBundle does. Requests never
      // resolve filesystem paths or observe later unreviewed dependency changes.
      const resources = new Map(
        dependencyResources(root, catalog).map((resource) => [
          '/' + resource.shipPath.slice(4),
          resource.data,
        ]),
      );
      server.middlewares.use((request, response, next) => {
        // Match raw paths: no decoding/normalizing aliases or traversal. Reserve
        // this namespace so unlisted requests cannot turn into SPA HTML/redirects.
        const path = (request.url ?? '').split('?')[0];
        if (path !== '/assets/vendor' && !path.startsWith('/assets/vendor/')) return next();
        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Content-Type-Options', 'nosniff');
        const data = resources.get(path);
        if (!data) {
          response.statusCode = 404;
          response.end();
        } else if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.statusCode = 405;
          response.setHeader('Allow', 'GET, HEAD');
          response.end();
        } else {
          // Use the same MIME lookup/fallback as the production static server.
          response.setHeader('Content-Type', getMimeType(path) ?? 'application/octet-stream');
          response.setHeader('Content-Length', data.length);
          response.end(request.method === 'HEAD' ? undefined : data);
        }
      });
    },
    generateBundle() {
      const { catalog } = loadInventory(root);
      for (const resource of dependencyResources(root, catalog))
        this.emitFile({
          type: 'asset',
          fileName: resource.shipPath.slice(4),
          source: resource.data,
        });
    },
  };
}
export function validateInventory(root, catalog, originals) {
  const read = (p) => readFileSync(resolve(root, safeName(p)));
  const lockBytes = read('package-lock.json');
  if (digest(lockBytes) !== catalog.lockSha256) fail('Stale lockfile hash / unreviewed dependency');
  const lock = JSON.parse(lockBytes);
  const packages = Object.entries(lock.packages).filter(
    ([p, v]) => p.startsWith('node_modules/') && !v.link,
  );
  if (json(packages.map(([p]) => p).sort()) !== json(Object.keys(catalog.dependencies).sort()))
    fail('Unreviewed dependency coverage');
  for (const [path, entry] of packages) {
    const reviewed = catalog.dependencies[path];
    if (entry.version !== reviewed.version || (entry.integrity ?? null) !== reviewed.integrity)
      fail(`Stale dependency version/integrity: ${path}`);
    if (
      !['bundled', 'external', 'excluded'].includes(reviewed.classification) ||
      !reviewed.obligations
    )
      fail(`Unclassified dependency: ${path}`);
    const observation = dependencyObservation(root, path, entry, reviewed);
    if (
      !observation.installed &&
      reviewed.classification !== 'excluded' &&
      !(reviewed.classification === 'external' && observation.optional)
    )
      fail(`Absent required dependency: ${path}`);
    if (reviewed.classification === 'bundled' && !reviewed.treeSha256)
      fail(`Unreviewed included package payload: ${path}`);
    if (observation.installed) {
      if (reviewed.treeSha256 && treeDigest(resolve(root, path)) !== reviewed.treeSha256)
        fail(`Stale installed package hash: ${path}`);
      for (const payload of reviewed.nativeWasmPayloads ?? []) {
        const bytes = read(payload.path);
        if (
          payload.classification !== 'external' ||
          bytes.length !== payload.bytes ||
          digest(bytes) !== payload.sha256
        )
          fail(`Stale native/WASM payload mapping: ${payload.path}`);
      }
      if (
        reviewed.embeddedVersions &&
        json(JSON.parse(read(path + '/versions.json'))) !== json(reviewed.embeddedVersions)
      )
        fail(`Stale embedded library versions: ${path}`);
    }
    for (const notice of reviewed.notices) {
      if (digest(read(notice.path)) !== notice.sha256)
        fail(`Absent/stale license text: ${notice.path}`);
    }
    if (reviewed.classification !== 'excluded' && !reviewed.notices.length && !reviewed.blocker)
      fail(`Absent license text without blocker: ${path}`);
  }
  dependencyResources(root, catalog);
  const inputs = checkoutInputs(root);
  if (json(inputs.code) !== json(Object.keys(catalog.modifications).sort()))
    fail('Missing modification mapping / unreviewed source file');
  const ids = new Set(originals.materials.map((m) => m.id));
  for (const [path, mapping] of Object.entries(catalog.modifications)) {
    if (
      !mapping.change ||
      !['ported', 'project-authored'].includes(mapping.classification) ||
      !mapping.originals.length ||
      mapping.originals.some((id) => !ids.has(id))
    )
      fail(`Invalid modification mapping: ${path}`);
  }
  if (json(inputs.assets) !== json(Object.keys(catalog.assets).sort()))
    fail('Unreviewed asset/font');
  for (const [path, asset] of Object.entries(catalog.assets)) {
    if (digest(read(path)) !== asset.sha256) fail(`Stale asset/font hash: ${path}`);
    if (!['excluded', 'bundled'].includes(asset.classification) || !asset.obligations)
      fail(`Unclassified asset/font: ${path}`);
    if (/\.(ttf|otf|woff2?)$/i.test(path) && !asset.notice) fail(`Absent font license: ${path}`);
    if (asset.notice && digest(read(asset.notice.path)) !== asset.notice.sha256)
      fail(`Absent/stale font license: ${path}`);
  }
  const sourceBytes = read('docs/inventory/sources.json');
  if (digest(sourceBytes) !== originals.sourcesSha256) fail('Stale original source pins/hashes');
  const source = JSON.parse(sourceBytes);
  if (json(source.publicSourcePins) !== json(originals.pins)) fail('Stale original version');
  for (const item of source.items) {
    const material = originals.materials.find((m) => m.id === item.id);
    if (
      !material ||
      ['sha256', 'commit', 'baseline', 'bytes'].some((key) => material[key] !== item[key])
    )
      fail(`Missing/stale original source mapping: ${item.id}`);
  }
  for (const material of originals.materials) {
    if (!material.notice) {
      if (
        material.classification === 'reference-only' &&
        material.notBundled === true &&
        ids.has(material.termsRef)
      )
        continue;
      if (!material.status?.startsWith('blocked:')) fail(`Absent original license: ${material.id}`);
      continue;
    }
    if (digest(read(material.notice)) !== material.noticeSha256)
      fail(`Absent/stale original notice: ${material.id}`);
    if (
      material.readableNotice &&
      digest(read(material.readableNotice)) !== material.readableNoticeSha256
    )
      fail(`Absent/stale readable original notice: ${material.id}`);
  }
  return inputs;
}
export function loadInventory(root) {
  const catalog = JSON.parse(readFileSync(resolve(root, 'docs/distribution/materials.json')));
  const originals = JSON.parse(readFileSync(resolve(root, 'docs/distribution/originals.json')));
  const inputs = validateInventory(root, catalog, originals);
  const lock = JSON.parse(readFileSync(resolve(root, 'package-lock.json')));
  const dependencyObservations = Object.fromEntries(
    Object.entries(catalog.dependencies).map(([path, reviewed]) => [
      path,
      dependencyObservation(root, path, lock.packages[path], reviewed),
    ]),
  );
  return { catalog, originals, inputs, dependencyObservations };
}
export function buildInputs(root, inventory) {
  const paths = [
    ...inventory.inputs.code,
    ...inventory.inputs.assets,
    ...dependencyResources(root, inventory.catalog).map((resource) => resource.path),
    'package-lock.json',
    'package.json',
    'vite.config.ts',
    'tools/unit-sequencer.ts',
    'tsconfig.json',
    'tools/distribution.mjs',
    'tools/distribution-zip.mjs',
    'tools/distribution-components.mjs',
    'tools/distribution-css.mjs',
    'tools/distribution-css.d.mts',
    'tools/distribution.d.mts',
    'docs/distribution/materials.json',
    'docs/distribution/originals.json',
  ];
  return paths.sort().map((path) => ({ path, sha256: digest(readFileSync(resolve(root, path))) }));
}
function packageOwner(source, catalog) {
  const position = source.indexOf('node_modules/');
  if (position < 0) return null;
  const path = source.slice(position);
  return (
    Object.keys(catalog.dependencies)
      .sort((a, b) => b.length - a.length)
      .find((p) => path.startsWith(p + '/')) ?? fail(`Unreviewed bundled dependency: ${source}`)
  );
}
export function classifyBuild(root, inventory) {
  const { catalog } = inventory;
  const files = walk(resolve(root, 'dist'));
  if (
    !files.includes('server/index.mjs') ||
    !files.includes('server/subdb.mjs') ||
    !files.includes('web/index.html')
  )
    fail('Missing current build');
  const css = validateCssBuild(
    root,
    catalog,
    files.filter((p) => p.endsWith('.css')),
  );
  const resources = new Map(
    dependencyResources(root, catalog).map((resource) => [resource.shipPath, resource]),
  );
  for (const path of resources.keys())
    if (!files.includes(path)) fail(`Absent shipped dependency resource: ${path}`);
  const records = [];
  for (const path of files) {
    if (path.endsWith('.map')) {
      if (!files.includes(path.slice(0, -4))) fail(`Orphan provenance map: ${path}`);
      continue;
    }
    const bytes = readFileSync(resolve(root, 'dist', path));
    let contributors = [];
    let method;
    if (/\.(m?js)$/.test(path)) {
      const mapPath = resolve(root, 'dist', path + '.map');
      if (!existsSync(mapPath)) fail(`Missing build provenance map: ${path}`);
      const map = JSON.parse(readFileSync(mapPath));
      if (!map.sources?.length || map.sources.length !== map.sourcesContent?.length)
        fail(`Incomplete build provenance map: ${path}`);
      contributors = [
        ...new Set(
          map.sources.map((source, i) => {
            const normalized = slash(source);
            const owner = packageOwner(normalized, catalog);
            if (owner) {
              if (catalog.dependencies[owner].classification !== 'bundled')
                fail(`Unexpected bundled scope: ${owner}`);
              return owner;
            }
            const local = slash(
              relative(root, resolve(dirname(mapPath), map.sourceRoot ?? '', source)),
            );
            if (!catalog.modifications[local]) fail(`Unclassified build source: ${source}`);
            if (digest(readFileSync(resolve(root, local))) !== digest(map.sourcesContent[i]))
              fail(`Stale build source content: ${local}`);
            return local;
          }),
        ),
      ].sort();
      method =
        'actual hidden source-map contributors; module presence is conservative, not byte-level attribution';
    } else if (path === 'web/index.html') {
      // Vite can inline HTML src/srcset assets without a module contributor.
      // Inline HTML payloads are unsupported in this profile, not auto-approved.
      if (/\bdata:/i.test(bytes.toString())) fail(`Unsupported inline HTML asset: ${path}`);
      contributors = ['apps/web/index.html'];
      method = 'Vite HTML entry';
    } else if (css.has(path)) {
      contributors = css.get(path).inputs.map((input) => input.path);
      method =
        'actual Vite CSS output hash, chunk module inputs and validated literal CSS import graph';
    } else if (resources.has(path)) {
      const resource = resources.get(path);
      if (bytes.length !== resource.bytes || digest(bytes) !== resource.sha256)
        fail(`Stale shipped dependency resource: ${path}`);
      contributors = [resource.owner, resource.path];
      method = 'reviewed dependency resource exact bytes, size and retained notice';
    } else {
      const asset = Object.entries(catalog.assets).find(
        ([p, a]) =>
          p.startsWith('apps/web/public/') &&
          p.slice('apps/web/public/'.length) === path.slice(4) &&
          a.classification === 'bundled' &&
          a.sha256 === digest(bytes),
      );
      if (!path.startsWith('web/') || !asset) fail(`Unclassified shipped file: ${path}`);
      contributors = [asset[0]];
      method = 'reviewed public asset exact bytes';
    }
    if (!contributors.length) fail(`Missing attribution: ${path}`);
    records.push({
      path,
      bytes: bytes.length,
      sha256: digest(bytes),
      classification: 'bundled',
      contributors,
      method,
      ...(css.has(path) ? { cssProvenance: css.get(path) } : {}),
    });
  }
  return {
    records,
    excludedMaps: files
      .filter((p) => p.endsWith('.map'))
      .map((path) => ({
        path,
        sha256: digest(readFileSync(resolve(root, 'dist', path))),
        classification: 'excluded',
      })),
  };
}
export function createStageFiles(root, inventory, build) {
  const { catalog, originals } = inventory;
  const files = new Map();
  const records = [...build.records];
  const put = (path, bytes, contributors, classification = 'bundled') => {
    bytes = Buffer.from(bytes);
    if (files.has(path)) fail(`Duplicate staged file: ${path}`);
    files.set(safeName(path), bytes);
    records.push({
      path,
      bytes: bytes.length,
      sha256: digest(bytes),
      classification,
      contributors,
    });
  };
  for (const record of build.records)
    files.set(record.path, readFileSync(resolve(root, 'dist', record.path)));
  const noticePaths = new Set(
    originals.materials.flatMap((m) => [m.notice, m.readableNotice]).filter(Boolean),
  );
  for (const dep of Object.values(catalog.dependencies))
    for (const n of dep.notices) noticePaths.add(n.path);
  for (const asset of Object.values(catalog.assets))
    if (asset.notice) noticePaths.add(asset.notice.path);
  for (const path of [...noticePaths].sort())
    put(stagedNoticePath(path), readFileSync(resolve(root, path)), [path]);
  const blockers = [
    ...catalog.blockers,
    ...originals.materials
      .filter((m) => m.status?.startsWith('blocked:'))
      .map((m) => `${m.id}: ${m.status}`),
    ...Object.entries(catalog.dependencies)
      .filter(([, v]) => v.blocker)
      .map(([p, v]) => `${p}: ${v.blocker}`),
  ];
  const attribution =
    [
      'X-TEA Web — local current-build staging ONLY',
      'NOT APPROVED FOR DISTRIBUTION. No project/owner license has been selected.',
      'Third-party terms below remain their own terms; no endorsement is implied.',
      'Original Java semantics are reimplemented in TypeScript; pinned original headers and conditions are retained conservatively.',
      '',
      'BLOCKERS / OPEN CONDITIONS',
      ...blockers.map((b) => '- ' + b),
      '',
      'DEPENDENCIES (lockfile versions, not SPDX-only approval)',
      ...Object.entries(catalog.dependencies).map(
        ([p, d]) =>
          `${p}@${d.version} [${d.classification}]: ${d.obligations}\n  Texts: ${d.notices.map((n) => 'licenses/' + n.path.replace(/^docs\/distribution\/licenses\//, '')).join(', ') || 'NONE — see blocker / excluded scope'}`,
      ),
      '',
      'ASSETS',
      ...Object.entries(catalog.assets).map(
        ([p, a]) => `${p} [${a.classification}]: ${a.obligations}`,
      ),
      '',
      'See manifest.json for exact hashes, original pins, modification mappings and per-file contributors.',
    ].join('\n') + '\n';
  put('ATTRIBUTIONS.txt', attribution, [
    'docs/distribution/materials.json',
    'docs/distribution/originals.json',
  ]);
  const componentSources = ['docs/distribution/materials.json', 'package-lock.json'];
  const components = componentInventory(
    catalog,
    JSON.parse(readFileSync(resolve(root, 'package-lock.json'))),
    build.records,
  );
  put('COMPONENTS.json', json(components), componentSources);
  put('THIRD-PARTY-NOTICES.txt', componentNotices(components), componentSources);
  put(
    'STAGING-ONLY.txt',
    'Local inspection artifact, not a standalone installer or authorized release.\n' +
      'External prerequisites: supported Node 24.19.x (including SQLite), modern browser, and separately installed locked quickjs-emscripten/sharp dependency trees (plus pg for PostgreSQL connections).\n' +
      'Reviewed PDF.js CMap and standard-font data are included with their separate notices. No Node/browser/JVM, whole node_modules trees, OS/test fonts, user projects, databases or attachments are included.\n' +
      'Future Windows/Mac runtime-inclusive packages require a separate profile, platform payload/terms review and product decision.\n' +
      'No permission to distribute project-authored code is asserted.\n',
    ['profile:current-build-local'],
  );
  const manifest = {
    format: 'xtea-local-staging',
    version: 1,
    profile: 'current-build-local',
    distributionApproved: false,
    ownerLicense: null,
    blockers,
    lockSha256: catalog.lockSha256,
    sourceManifest: JSON.parse(readFileSync(resolve(root, 'docs/inventory/sources.json'))),
    originals,
    dependencies: catalog.dependencies,
    dependencyObservations: inventory.dependencyObservations ?? {},
    assets: catalog.assets,
    modifications: catalog.modifications,
    buildInputs: buildInputs(root, inventory),
    excludedMaps: build.excludedMaps,
    externalPrerequisites: [
      'Node >=24.19.0 <25 with SQLite',
      'modern browser',
      'locked quickjs-emscripten and sharp dependency trees; pg for PostgreSQL connections',
    ],
    manifestSelfHash:
      'Manifest is covered by the archive envelope hash, not a recursive self-hash.',
    files: records.sort((a, b) => a.path.localeCompare(b.path, 'en')),
  };
  files.set('manifest.json', Buffer.from(json(manifest)));
  return { files, manifest };
}
export function verifyFiles(files, expected) {
  const actual = [...files.keys()].sort();
  const wanted = ['manifest.json', ...expected.files.map((f) => f.path)].sort();
  if (json(actual) !== json(wanted)) fail('Unclassified / absent shipped file coverage');
  if (files.get('manifest.json').toString() !== json(expected))
    fail('Stale manifest / missing attribution mapping');
  for (const record of expected.files) {
    if (!record.contributors?.length || record.classification !== 'bundled')
      fail(`Missing attribution: ${record.path}`);
    const bytes = files.get(record.path);
    if (bytes.length !== record.bytes || digest(bytes) !== record.sha256)
      fail(`Artifact hash mismatch: ${record.path}`);
  }
  return true;
}
export function stage(root) {
  const inventory = loadInventory(root);
  const inputsPath = resolve(root, '.scratch/distribution/build-inputs.json');
  if (
    !existsSync(inputsPath) ||
    readFileSync(inputsPath, 'utf8') !== json(buildInputs(root, inventory))
  )
    fail('Stale/missing build input snapshot; run npm run build');
  const { files, manifest } = createStageFiles(root, inventory, classifyBuild(root, inventory));
  const output = resolve(root, '.scratch/distribution');
  // Only replace our fixed generated directories. Never traverse a linked output directory.
  for (const path of [
    resolve(root, '.scratch'),
    output,
    ...['current', 'extracted', 'current.zip', 'current.envelope.json'].map((p) =>
      resolve(output, p),
    ),
  ])
    if (existsSync(path) && lstatSync(path).isSymbolicLink())
      fail(`Unsafe staging output: ${path}`);
  for (const name of ['current', 'extracted'])
    rmSync(resolve(output, name), { recursive: true, force: true });
  for (const [path, bytes] of files) {
    const dest = resolve(output, 'current', path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, bytes);
  }
  const archive = zip(files);
  writeFileSync(resolve(output, 'current.zip'), archive);
  const extracted = unzip(archive, resolve(output, 'extracted'));
  verifyFiles(extracted, manifest);
  // Check bytes on disk as well as parsed ZIP contents.
  const disk = new Map(
    walk(resolve(output, 'extracted')).map((p) => [
      p,
      readFileSync(resolve(output, 'extracted', p)),
    ]),
  );
  verifyFiles(disk, manifest);
  const envelope = {
    profile: manifest.profile,
    distributionApproved: false,
    archiveSha256: digest(archive),
    manifestSha256: digest(files.get('manifest.json')),
    files: files.size,
    extractionVerified: true,
  };
  writeFileSync(resolve(output, 'current.envelope.json'), json(envelope));
  return envelope;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const command = process.argv[2];
  if (command === 'inputs') {
    const inventory = loadInventory(root);
    mkdirSync(resolve(root, '.scratch/distribution'), { recursive: true });
    writeFileSync(
      resolve(root, '.scratch/distribution/build-inputs.json'),
      json(buildInputs(root, inventory)),
    );
    console.log('Distribution input inventory checked (local staging, no legal approval).');
  } else if (command === 'stage') console.log(json(stage(root)));
  else if (command === 'check') {
    loadInventory(root);
    console.log('Provenance inventory consistent; distribution remains BLOCKED.');
  } else
    fail(
      'Usage: node tools/distribution.mjs inputs|stage|check (no release profile is authorized)',
    );
}
