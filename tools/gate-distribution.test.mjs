// Offline provenance/tooling tests run by the existing gate tooling stage, before the fresh build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildInputs,
  checkoutInputs,
  classifyBuild,
  createStageFiles,
  digest,
  dependencyObservation,
  dependencyResources,
  distributionResourcePlugin,
  json,
  loadInventory,
  stage,
  treeDigest,
  validateInventory,
  verifyFiles,
  walk,
} from './distribution.mjs';
import { crc32, safeName, unzip, zip } from './distribution-zip.mjs';
import {
  cssImports,
  distributionAssetGuardPlugin,
  distributionCssPlugin,
} from './distribution-css.mjs';
import { build as viteBuild, createServer as viteServer } from 'vite';
const checkout = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function fixture(t) {
  const root = mkdtempSync(resolve(tmpdir(), 'xtea-distribution-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (p, text) => {
    mkdirSync(dirname(resolve(root, p)), { recursive: true });
    writeFileSync(resolve(root, p), text);
  };
  const source = 'console.log("project source");\n';
  put('apps/server/src/index.ts', source);
  put('tools/subdb.ts', source);
  put('apps/web/index.html', '<html></html>');
  put('tests/fixtures/font.ttf', 'fixture font');
  put('tests/fixtures/OFL.txt', 'Actual fixture OFL text');
  put('node_modules/example/package.json', json({ version: '1.0.0' }));
  put('node_modules/example/index.js', 'export const x = 1;');
  put('docs/distribution/licenses/example.txt', 'Copyright Example. Permission and disclaimer.');
  put('docs/distribution/licenses/original.txt', 'Copyright Original. Conditions and disclaimer.');
  const sourceManifest = {
    publicSourcePins: { Original: { commit: 'pinned', version: '1' } },
    items: [
      { id: 'Original/Source.java', kind: 'java', sha256: 'original-hash', commit: 'pinned' },
    ],
  };
  put('docs/inventory/sources.json', json(sourceManifest));
  const lock = {
    packages: { 'node_modules/example': { version: '1.0.0', integrity: 'sha512-pinned' } },
  };
  put('package-lock.json', json(lock));
  for (const p of [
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
  ])
    put(p, '{}');
  const originals = {
    sourcesSha256: digest(json(sourceManifest)),
    pins: sourceManifest.publicSourcePins,
    materials: [
      {
        ...sourceManifest.items[0],
        classification: 'ported',
        notice: 'docs/distribution/licenses/original.txt',
        noticeSha256: digest('Copyright Original. Conditions and disclaimer.'),
      },
    ],
  };
  const input = checkoutInputs(root);
  const catalog = {
    lockSha256: digest(json(lock)),
    blockers: ['No owner license selected'],
    dependencies: {
      'node_modules/example': {
        version: '1.0.0',
        integrity: 'sha512-pinned',
        classification: 'bundled',
        treeSha256: treeDigest(resolve(root, 'node_modules/example')),
        obligations: 'Preserve actual text',
        notices: [
          {
            path: 'docs/distribution/licenses/example.txt',
            sha256: digest('Copyright Example. Permission and disclaimer.'),
          },
        ],
      },
    },
    modifications: Object.fromEntries(
      input.code.map((p) => [
        p,
        {
          classification: 'ported',
          originals: ['Original/Source.java'],
          change: 'Java semantics reimplemented in TypeScript',
        },
      ]),
    ),
    assets: {
      'tests/fixtures/font.ttf': {
        sha256: digest('fixture font'),
        classification: 'excluded',
        obligations: 'Test only, OFL',
        notice: { path: 'tests/fixtures/OFL.txt', sha256: digest('Actual fixture OFL text') },
      },
    },
  };
  const save = () => {
    put('docs/distribution/materials.json', json(catalog));
    put('docs/distribution/originals.json', json(originals));
  };
  save();
  put('dist/server/index.mjs', source);
  put(
    'dist/server/index.mjs.map',
    json({
      sources: ['../../apps/server/src/index.ts', '../../node_modules/example/index.js'],
      sourcesContent: [source, 'export const x = 1;'],
    }),
  );
  put('dist/server/subdb.mjs', source);
  put(
    'dist/server/subdb.mjs.map',
    json({ sources: ['../../tools/subdb.ts'], sourcesContent: [source] }),
  );
  put('dist/web/index.html', '<html></html>');
  const inventory = () => ({
    catalog,
    originals,
    inputs: validateInventory(root, catalog, originals),
  });
  return { root, put, save, catalog, originals, inventory };
}
test('checked-in lock, actual license texts, original pins, assets and modification mappings are complete', () => {
  const inventory = loadInventory(checkout);
  assert.equal(inventory.originals.materials.filter((m) => m.kind === 'java').length, 82);
  assert.equal(
    inventory.catalog.dependencies['node_modules/@img/sharp-win32-x64'].classification,
    'external',
  );
  assert.match(inventory.catalog.dependencies['node_modules/@img/sharp-win32-x64'].blocker, /LGPL/);
  assert.match(
    inventory.catalog.dependencies['node_modules/@jitl/quickjs-wasmfile-release-sync'].obligations,
    /Bellard/,
  );
  assert.ok(inventory.catalog.dependencies['node_modules/bwip-js'].notices.length >= 6);
  assert.equal(
    inventory.catalog.assets['tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf'].classification,
    'excluded',
  );
});
function resourceFixture(f) {
  const path = 'node_modules/example/support/map.bcmap';
  const data = Buffer.from([0, 1, 2, 3]);
  f.put(path, data);
  const dependency = f.catalog.dependencies['node_modules/example'];
  dependency.treeSha256 = treeDigest(resolve(f.root, 'node_modules/example'));
  const resource = {
    path,
    shipPath: 'web/assets/vendor/example/map.bcmap',
    bytes: data.length,
    sha256: digest(data),
    notice: dependency.notices[0].path,
  };
  dependency.resources = [resource];
  return { dependency, resource, data };
}
test('pinned PDF.js resource coverage retains all packed maps, standard fonts and separate actual licenses', () => {
  const { catalog } = loadInventory(checkout);
  const dependency = catalog.dependencies['node_modules/pdfjs-dist'];
  const resources = dependencyResources(checkout, catalog).filter(
    (r) => r.owner === 'node_modules/pdfjs-dist',
  );
  assert.equal(resources.filter((r) => r.path.endsWith('.bcmap')).length, 168);
  assert.equal(resources.filter((r) => /\.(ttf|pfb)$/.test(r.path)).length, 14);
  assert.equal(resources.length, 185);
  assert.equal(
    resources.reduce((sum, r) => sum + r.bytes, 0),
    1948053,
  );
  assert.match(
    readFileSync(
      resolve(checkout, dependency.notices.find((n) => n.source.endsWith('cmaps/LICENSE')).path),
      'utf8',
    ),
    /Copyright 1990-2009 Adobe/,
  );
  assert.match(
    readFileSync(
      resolve(checkout, dependency.notices.find((n) => n.source.endsWith('LICENSE_FOXIT')).path),
      'utf8',
    ),
    /Copyright 2014 PDFium/,
  );
  assert.match(
    readFileSync(
      resolve(
        checkout,
        dependency.notices.find((n) => n.source.endsWith('LICENSE_LIBERATION')).path,
      ),
      'utf8',
    ),
    /SIL OPEN FONT LICENSE/,
  );
});
async function resourceDevServer(t, root) {
  const server = await viteServer({
    configFile: false,
    root: resolve(root, 'apps/web'),
    publicDir: false,
    logLevel: 'silent',
    plugins: [distributionResourcePlugin(root)],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null },
  });
  t.after(() => server.close());
  await server.listen();
  return server.resolvedUrls.local[0];
}
// Raw HTTP preserves dot segments/encoding so these are middleware tests, not
// tests of fetch/URL's client-side path normalization.
async function rawDevRead(origin, path, method = 'GET') {
  return new Promise((done, reject) => {
    const request = httpRequest(origin, { path, method }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () =>
        done({
          status: response.statusCode,
          headers: response.headers,
          data: Buffer.concat(chunks),
        }),
      );
      response.on('error', reject);
    });
    request.on('error', reject);
    request.end();
  });
}
test('real Vite dev serves exact pinned CMap/font/notice bytes read-only without SPA fallback', async (t) => {
  const origin = await resourceDevServer(t, checkout);
  const resources =
    loadInventory(checkout).catalog.dependencies['node_modules/pdfjs-dist'].resources;
  const prefix = '/assets/vendor/pdfjs/4.8.69/';
  for (const [name, type] of [
    ['cmaps/UniJIS-UTF16-H.bcmap', 'application/octet-stream'],
    ['standard_fonts/FoxitSerif.pfb', 'application/octet-stream'],
    ['standard_fonts/LiberationSans-Regular.ttf', 'font/ttf'],
    ['cmaps/LICENSE.txt', 'text/plain; charset=utf-8'],
  ]) {
    const path = prefix + name;
    const resource = resources.find((r) => r.shipPath === 'web' + path);
    const response = await rawDevRead(origin, path);
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-type'], type);
    assert.equal(response.headers['content-length'], String(resource.bytes));
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers.location, undefined);
    assert.equal(digest(response.data), resource.sha256);
    const head = await rawDevRead(origin, path, 'HEAD');
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], type);
    assert.equal(head.headers['content-length'], String(resource.bytes));
    assert.equal(head.data.length, 0);
  }
  for (const path of [
    '/assets/vendor',
    prefix + 'cmaps/unlisted.bcmap',
    prefix + 'cmaps/LICENSE', // Upstream source name is not the enumerated ship name.
    prefix + 'cmaps/../cmaps/UniJIS-UTF16-H.bcmap',
    prefix + 'cmaps/%2e%2e/cmaps/UniJIS-UTF16-H.bcmap',
    prefix + 'cmaps/%55niJIS-UTF16-H.bcmap',
    prefix + 'cmaps//UniJIS-UTF16-H.bcmap',
    prefix + 'cmaps\\UniJIS-UTF16-H.bcmap',
    prefix + 'cmaps/UniJIS-UTF16-H.bcmap/extra',
    '/assets/vendor/../../package-lock.json',
    '/assets/vendor/pdfjs/4.8.69/build/pdf.mjs',
  ]) {
    const response = await rawDevRead(origin, path);
    assert.equal(response.status, 404, path);
    assert.equal(response.data.length, 0, path);
    assert.equal(response.headers.location, undefined, path);
  }
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const response = await rawDevRead(origin, prefix + 'cmaps/UniJIS-UTF16-H.bcmap', method);
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.allow, 'GET, HEAD');
    assert.equal(response.data.length, 0);
  }
  // Vite's earlier CORS middleware owns OPTIONS; it returns no resource body.
  const options = await rawDevRead(origin, prefix + 'cmaps/UniJIS-UTF16-H.bcmap', 'OPTIONS');
  assert.equal(options.status, 204);
  assert.equal(options.data.length, 0);
  const ordinary = await rawDevRead(origin, '/ordinary-spa-route');
  assert.equal(ordinary.status, 200);
  assert.match(ordinary.headers['content-type'], /text\/html/);
});
test('Vite dev resource bytes remain a verified snapshot, not a filesystem read endpoint', async (t) => {
  const f = fixture(t);
  const { resource, data } = resourceFixture(f);
  f.save();
  const origin = await resourceDevServer(t, f.root);
  f.put(resource.path, 'changed after server startup');
  f.put('node_modules/example/support/secret.bcmap', 'unlisted file');
  const response = await rawDevRead(origin, '/' + resource.shipPath.slice(4) + '?v=fixture');
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, data);
  assert.equal((await rawDevRead(origin, '/assets/vendor/example/secret.bcmap')).status, 404);
  assert.throws(
    () => distributionResourcePlugin(f.root).configureServer({ middlewares: { use: assert.fail } }),
    /Stale installed package hash/,
  );
});
for (const missing of [false, true])
  test(`Vite dev refuses ${missing ? 'missing' : 'tampered'} reviewed resources before registering middleware`, (t) => {
    const f = fixture(t);
    const { resource } = resourceFixture(f);
    f.save();
    if (missing) rmSync(resolve(f.root, resource.path));
    else f.put(resource.path, 'unreviewed bytes');
    assert.throws(
      () =>
        distributionResourcePlugin(f.root).configureServer({ middlewares: { use: assert.fail } }),
      /Stale installed package hash/,
    );
  });
for (const [name, mutate, pattern] of [
  [
    'source outside its owner',
    (_f, r) => {
      r.resource.path = 'tools/subdb.ts';
    },
    /Unsafe/,
  ],
  [
    'output outside vendor namespace',
    (_f, r) => {
      r.resource.shipPath = 'web/index.html';
    },
    /Unsafe/,
  ],
  [
    'duplicate output',
    (_f, r) => {
      r.dependency.resources.push({ ...r.resource });
    },
    /duplicate/,
  ],
  [
    'notice not owned by the dependency',
    (_f, r) => {
      r.resource.notice = 'unknown';
    },
    /notice/,
  ],
  [
    'excluded dependency payload',
    (_f, r) => {
      r.dependency.classification = 'excluded';
    },
    /Unreviewed/,
  ],
  [
    'wrong byte count',
    (_f, r) => {
      r.resource.bytes++;
    },
    /Stale dependency resource/,
  ],
  [
    'wrong digest',
    (_f, r) => {
      r.resource.sha256 = 'unreviewed';
    },
    /Stale dependency resource/,
  ],
])
  test(`dependency resource rejects ${name}`, (t) => {
    const f = fixture(t),
      resource = resourceFixture(f);
    mutate(f, resource);
    assert.throws(() => f.inventory(), pattern);
  });
for (const [name, mutate, pattern] of [
  [
    'new unreviewed dependency',
    (f) => {
      f.put('package-lock.json', json({ packages: { 'node_modules/new': { version: '1' } } }));
    },
    /unreviewed dependency/,
  ],
  [
    'dependency omitted even with updated lock hash',
    (f) => {
      const b = json({ packages: { 'node_modules/new': { version: '1' } } });
      f.put('package-lock.json', b);
      f.catalog.lockSha256 = digest(b);
    },
    /dependency coverage/,
  ],
  [
    'stale dependency version',
    (f) => {
      f.catalog.dependencies['node_modules/example'].version = '2';
    },
    /version\/integrity/,
  ],
  [
    'stale dependency integrity',
    (f) => {
      f.catalog.dependencies['node_modules/example'].integrity = 'wrong';
    },
    /version\/integrity/,
  ],
  [
    'modified installed payload',
    (f) => {
      f.put('node_modules/example/index.js', 'tampered');
    },
    /package hash/,
  ],
  [
    'absent license text',
    (f) => {
      rmSync(resolve(f.root, 'docs/distribution/licenses/example.txt'));
    },
    /ENOENT/,
  ],
  [
    'stale license text',
    (f) => {
      f.put('docs/distribution/licenses/example.txt', 'changed');
    },
    /license text/,
  ],
  [
    'license omission without explicit blocker',
    (f) => {
      f.catalog.dependencies['node_modules/example'].notices = [];
    },
    /without blocker/,
  ],
  [
    'new font',
    (f) => {
      f.put('tests/new-font.woff2', 'new font');
    },
    /Unreviewed asset\/font/,
  ],
  [
    'stale font',
    (f) => {
      f.put('tests/fixtures/font.ttf', 'replacement');
    },
    /asset\/font hash/,
  ],
  [
    'missing font terms',
    (f) => {
      delete f.catalog.assets['tests/fixtures/font.ttf'].notice;
    },
    /font license/,
  ],
  [
    'stale font terms',
    (f) => {
      f.put('tests/fixtures/OFL.txt', 'changed terms');
    },
    /font license/,
  ],
  [
    'new source without modification mapping',
    (f) => {
      f.put('apps/server/src/new.ts', 'new source');
    },
    /modification mapping/,
  ],
  [
    'missing modification description',
    (f) => {
      f.catalog.modifications['apps/server/src/index.ts'].change = '';
    },
    /modification mapping/,
  ],
  [
    'unknown original mapping',
    (f) => {
      f.catalog.modifications['apps/server/src/index.ts'].originals = ['unknown'];
    },
    /modification mapping/,
  ],
  [
    'stale original manifest',
    (f) => {
      f.put('docs/inventory/sources.json', '{}');
    },
    /original source pins/,
  ],
  [
    'missing original mapping',
    (f) => {
      f.originals.materials = [];
    },
    /modification mapping|original source mapping/,
  ],
  [
    'stale original source hash',
    (f) => {
      f.originals.materials[0].sha256 = 'changed';
    },
    /original source mapping/,
  ],
  [
    'stale original notice',
    (f) => {
      f.put('docs/distribution/licenses/original.txt', 'changed');
    },
    /original notice/,
  ],
])
  test(`fails closed: ${name}`, (t) => {
    const f = fixture(t);
    mutate(f);
    assert.throws(() => f.inventory(), pattern);
  });
test('local unresolved legal conditions are explicit, never upgraded to approval', (t) => {
  const f = fixture(t);
  f.catalog.dependencies['node_modules/example'].blocker = 'Missing version-correlated terms';
  const result = createStageFiles(f.root, f.inventory(), classifyBuild(f.root, f.inventory()));
  assert.equal(result.manifest.distributionApproved, false);
  assert.equal(result.manifest.ownerLicense, null);
  assert.ok(result.manifest.blockers.some((b) => b.includes('Missing version-correlated terms')));
  assert.match(result.files.get('ATTRIBUTIONS.txt').toString(), /NOT APPROVED FOR DISTRIBUTION/);
  assert.match(result.files.get('STAGING-ONLY.txt').toString(), /External prerequisites/);
  const components = JSON.parse(result.files.get('COMPONENTS.json'));
  assert.equal(components.distributionApproved, false);
  assert.equal(components.packages[0].version, '1.0.0');
  assert.ok(result.files.has(components.packages[0].notices[0].path));
  assert.match(
    result.files.get('THIRD-PARTY-NOTICES.txt').toString(),
    /Missing version-correlated terms/,
  );
  assert.equal(verifyFiles(result.files, result.manifest), true);
});
for (const [name, mutate, pattern] of [
  [
    'missing packaged sub-DB CLI',
    (f) => rmSync(resolve(f.root, 'dist/server/subdb.mjs')),
    /Missing current build/,
  ],
  [
    'unclassified shipped WASM',
    (f) => f.put('dist/web/unreviewed.wasm', 'wasm'),
    /Unclassified shipped file/,
  ],
  [
    'inline HTML font/image (including srcset/style payloads)',
    (f) => f.put('dist/web/index.html', '<img src="data:font/ttf;base64,Zm9udA==">'),
    /Unsupported inline HTML asset/,
  ],
  [
    'excluded inline JavaScript asset contributor',
    (f) =>
      f.put(
        'dist/server/index.mjs.map',
        json({ sources: ['../../tests/fixtures/font.ttf?inline'], sourcesContent: ['font'] }),
      ),
    /Unclassified build source/,
  ],
  [
    'missing source map',
    (f) => rmSync(resolve(f.root, 'dist/server/index.mjs.map')),
    /Missing build provenance/,
  ],
  [
    'unknown module contributor',
    (f) =>
      f.put(
        'dist/server/index.mjs.map',
        json({ sources: ['unknown.js'], sourcesContent: ['code'] }),
      ),
    /Unclassified build source/,
  ],
  [
    'unknown dependency contributor',
    (f) =>
      f.put(
        'dist/server/index.mjs.map',
        json({ sources: ['../../node_modules/new/index.js'], sourcesContent: ['code'] }),
      ),
    /Unreviewed bundled dependency/,
  ],
  [
    'stale source/build',
    (f) => f.put('apps/server/src/index.ts', 'changed source'),
    /Stale build source/,
  ],
  [
    'unexpected external bundling',
    (f) => {
      f.catalog.dependencies['node_modules/example'].classification = 'external';
    },
    /Unexpected bundled scope/,
  ],
])
  test(`actual build coverage rejects ${name}`, (t) => {
    const f = fixture(t);
    mutate(f);
    assert.throws(() => classifyBuild(f.root, f.inventory()), pattern);
  });
test('deterministic archive retains notices and manifest through independent system extraction', (t) => {
  const f = fixture(t);
  const inv = f.inventory();
  f.put('.scratch/distribution/build-inputs.json', json(buildInputs(f.root, inv)));
  const first = stage(f.root);
  const archive = readFileSync(resolve(f.root, '.scratch/distribution/current.zip'));
  const second = stage(f.root);
  assert.deepEqual(second, first);
  assert.equal(
    digest(readFileSync(resolve(f.root, '.scratch/distribution/current.zip'))),
    digest(archive),
  );
  const dest = resolve(f.root, 'system-extracted');
  mkdirSync(dest);
  // Windows and macOS tar are bsdtar and read zip; GNU tar on Linux does not,
  // so Linux uses Python's independent zipfile extractor.
  const zip = '.scratch/distribution/current.zip';
  if (process.platform === 'linux')
    execFileSync('python3', ['-m', 'zipfile', '-e', zip, 'system-extracted'], { cwd: f.root });
  else
    execFileSync(
      process.platform === 'win32' ? resolve(process.env.SystemRoot, 'System32/tar.exe') : 'tar',
      ['-xf', zip, '-C', 'system-extracted'],
      { cwd: f.root },
    );
  const manifest = JSON.parse(readFileSync(resolve(dest, 'manifest.json')));
  verifyFiles(new Map(walk(dest).map((p) => [p, readFileSync(resolve(dest, p))])), manifest);
  assert.match(readFileSync(resolve(dest, 'licenses/original.txt'), 'utf8'), /Copyright Original/);
  assert.equal(manifest.dependencies['node_modules/example'].version, '1.0.0');
  assert.ok(
    manifest.files
      .find((f) => f.path === 'server/index.mjs')
      .contributors.includes('node_modules/example'),
  );
  assert.equal(first.extractionVerified, true);
});
test('artifact verification rejects missing notices, unknown files, stale bytes and attribution mappings', (t) => {
  const f = fixture(t);
  const inv = f.inventory();
  const { files, manifest } = createStageFiles(f.root, inv, classifyBuild(f.root, inv));
  assert.equal(verifyFiles(files, manifest), true);
  const missing = new Map(files);
  missing.delete('ATTRIBUTIONS.txt');
  assert.throws(() => verifyFiles(missing, manifest), /coverage/);
  const extra = new Map(files);
  extra.set('unclassified.ttf', Buffer.from('font'));
  assert.throws(() => verifyFiles(extra, manifest), /coverage/);
  const corrupt = new Map(files);
  corrupt.set('licenses/original.txt', Buffer.from('tampered'));
  assert.throws(() => verifyFiles(corrupt, manifest), /hash mismatch/);
  const altered = structuredClone(manifest);
  altered.files[0].contributors = [];
  const rewritten = new Map(files);
  rewritten.set('manifest.json', Buffer.from(json(altered)));
  assert.throws(() => verifyFiles(rewritten, altered), /Missing attribution/);
  assert.throws(() => verifyFiles(rewritten, manifest), /Stale manifest/);
});
test('staging refuses stale/missing input snapshots and does not silently regenerate review', (t) => {
  const f = fixture(t);
  assert.throws(() => stage(f.root), /snapshot/);
  f.put('.scratch/distribution/build-inputs.json', json(buildInputs(f.root, f.inventory())));
  f.put('apps/server/src/index.ts', 'changed');
  assert.throws(() => stage(f.root), /snapshot/);
});
test('explicit native/WASM payload hashes and embedded versions cannot silently go stale', (t) => {
  const f = fixture(t);
  f.put('node_modules/example/engine.wasm', 'wasm');
  f.catalog.dependencies['node_modules/example'].treeSha256 = treeDigest(
    resolve(f.root, 'node_modules/example'),
  );
  f.catalog.dependencies['node_modules/example'].nativeWasmPayloads = [
    {
      path: 'node_modules/example/engine.wasm',
      bytes: 4,
      sha256: 'stale',
      classification: 'external',
    },
  ];
  assert.throws(() => f.inventory(), /native\/WASM payload/);
  delete f.catalog.dependencies['node_modules/example'].nativeWasmPayloads;
  f.put('node_modules/example/versions.json', json({ vips: '1' }));
  f.catalog.dependencies['node_modules/example'].treeSha256 = treeDigest(
    resolve(f.root, 'node_modules/example'),
  );
  f.catalog.dependencies['node_modules/example'].embeddedVersions = { vips: '2' };
  assert.throws(() => f.inventory(), /embedded library versions/);
});
test('optional external Windows payload can be absent on Mac without dropping notice checks', (t) => {
  const f = fixture(t);
  const lock = JSON.parse(readFileSync(resolve(f.root, 'package-lock.json')));
  const entry = lock.packages['node_modules/example'];
  Object.assign(entry, { optional: true, os: ['win32'], cpu: ['x64'] });
  f.put('package-lock.json', json(lock));
  f.catalog.lockSha256 = digest(json(lock));
  const reviewed = f.catalog.dependencies['node_modules/example'];
  Object.assign(reviewed, {
    classification: 'external',
    embeddedVersions: { vips: 'reviewed-windows' },
    nativeWasmPayloads: [
      {
        path: 'node_modules/example/lib/windows.dll',
        bytes: 1,
        sha256: 'reviewed-windows',
        classification: 'external',
      },
    ],
  });
  rmSync(resolve(f.root, 'node_modules/example'), { recursive: true });
  assert.doesNotThrow(() => f.inventory());
  assert.deepEqual(
    dependencyObservation(f.root, 'node_modules/example', entry, reviewed, {
      platform: 'darwin',
      arch: 'arm64',
    }),
    {
      installed: false,
      targetApplicable: false,
      optional: true,
      classification: 'external',
      payloadEvidence: 'absent',
    },
  );
  f.save();
  assert.equal(
    loadInventory(f.root).dependencyObservations['node_modules/example'].installed,
    false,
  );
  f.put('docs/distribution/licenses/example.txt', 'changed archived notice');
  assert.throws(() => f.inventory(), /license text/);
});
test('absence or unknown payload is never accepted for an included dependency', (t) => {
  const f = fixture(t);
  const lock = JSON.parse(readFileSync(resolve(f.root, 'package-lock.json')));
  lock.packages['node_modules/example'].optional = true;
  f.put('package-lock.json', json(lock));
  f.catalog.lockSha256 = digest(json(lock));
  f.catalog.dependencies['node_modules/example'].treeSha256 = null;
  assert.throws(() => f.inventory(), /Unreviewed included package payload/);
  rmSync(resolve(f.root, 'node_modules/example'), { recursive: true });
  assert.throws(() => f.inventory(), /Absent required dependency/);
});
test('an uninspected optional Mac payload remains external and cannot be bundled', (t) => {
  const f = fixture(t);
  Object.assign(f.catalog.dependencies['node_modules/example'], {
    classification: 'external',
    treeSha256: null,
    blocker: 'Uninspected optional target; not shipped',
  });
  const inv = f.inventory();
  assert.throws(() => classifyBuild(f.root, inv), /Unexpected bundled scope/);
  const source = readFileSync(resolve(f.root, 'apps/server/src/index.ts'), 'utf8');
  f.put(
    'dist/server/index.mjs.map',
    json({ sources: ['../../apps/server/src/index.ts'], sourcesContent: [source] }),
  );
  f.put('dist/web/unknown.node', 'native');
  assert.throws(() => classifyBuild(f.root, inv), /Unclassified shipped file/);
});
function cssFixture(f) {
  const css = 'apps/web/src/main.css';
  const dependencyCss = 'node_modules/example/style.css';
  f.put(css, '.project { color: red; }');
  f.put(dependencyCss, '.dependency { color: blue; }');
  f.catalog.modifications[css] = structuredClone(
    f.catalog.modifications['apps/server/src/index.ts'],
  );
  f.catalog.dependencies['node_modules/example'].treeSha256 = treeDigest(
    resolve(f.root, 'node_modules/example'),
  );
  const code = readFileSync(resolve(f.root, 'apps/server/src/index.ts'), 'utf8');
  const bundle = {
    'assets/app.js': {
      type: 'chunk',
      fileName: 'assets/app.js',
      code,
      imports: [],
      modules: Object.fromEntries([css, dependencyCss].map((p) => [resolve(f.root, p), {}])),
      viteMetadata: { importedCss: new Set(['assets/index-built.css']) },
    },
    'assets/index-built.css': {
      type: 'asset',
      fileName: 'assets/index-built.css',
      source: '.project{color:red}.dependency{color:blue}',
    },
  };
  f.put('dist/web/assets/app.js', code);
  f.put(
    'dist/web/assets/app.js.map',
    json({ sources: ['../../../apps/server/src/index.ts'], sourcesContent: [code] }),
  );
  f.put('dist/web/assets/index-built.css', bundle['assets/index-built.css'].source);
  const emit = async () => {
    f.save();
    const plugin = distributionCssPlugin(f.root);
    await plugin.generateBundle.handler.call(
      {
        getModuleInfo(id) {
          return [css, dependencyCss].some((p) => resolve(f.root, p) === id)
            ? { importers: [resolve(f.root, 'apps/server/src/index.ts')] }
            : null;
        },
        async resolve(specifier, importer) {
          const path = specifier.startsWith('.')
            ? resolve(dirname(importer), specifier)
            : resolve(f.root, 'node_modules', specifier);
          return existsSync(path) ? { id: path } : null;
        },
      },
      {},
      bundle,
    );
  };
  return { css, dependencyCss, emit, bundle };
}
test('CSS provenance uses emitted hashes and actual module/import inputs, not all project CSS', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  f.put('apps/web/src/unused.css', '.unused{}');
  f.catalog.modifications['apps/web/src/unused.css'] = structuredClone(
    f.catalog.modifications[c.css],
  );
  await c.emit();
  const css = classifyBuild(f.root, f.inventory()).records.find((r) => r.path.endsWith('.css'));
  assert.deepEqual(css.contributors, [c.css, c.dependencyCss]);
  assert.equal(css.cssProvenance.chunks[0].path, 'web/assets/app.js');
  assert.equal(css.sha256, css.cssProvenance.sha256);
});
test('CSS provenance follows supported literal local @import edges', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  f.put(c.css, '@import "./imported.css";\n.project{}');
  f.put('apps/web/src/imported.css', '.nested{}');
  f.catalog.modifications['apps/web/src/imported.css'] = structuredClone(
    f.catalog.modifications[c.css],
  );
  await c.emit();
  const css = classifyBuild(f.root, f.inventory()).records.find((r) => r.path.endsWith('.css'));
  assert.ok(css.contributors.includes('apps/web/src/imported.css'));
  assert.deepEqual(css.cssProvenance.inputs.find((i) => i.path === c.css).imports, [
    { specifier: './imported.css', path: 'apps/web/src/imported.css' },
  ]);
});
for (const [name, mutate, pattern] of [
  [
    'injected index-unreviewed.css',
    (f) => f.put('dist/web/assets/index-unreviewed.css', '.unknown{}'),
    /Unclassified shipped CSS/,
  ],
  [
    'changed CSS output',
    (f) => f.put('dist/web/assets/index-built.css', '.replacement{}'),
    /Stale CSS output hash/,
  ],
  [
    'changed CSS input/import',
    (f, c) => f.put(c.css, '@import "unknown/import.css";'),
    /Stale CSS input hash/,
  ],
  [
    'changed importing chunk',
    (f) => f.put('dist/web/assets/app.js', 'changed'),
    /Stale CSS importing chunk/,
  ],
  [
    'missing CSS provenance',
    (f) => rmSync(resolve(f.root, '.scratch/distribution/css-build.json')),
    /Unclassified shipped CSS/,
  ],
])
  test(`CSS output coverage rejects ${name}`, async (t) => {
    const f = fixture(t);
    const c = cssFixture(f);
    await c.emit();
    mutate(f, c);
    assert.throws(() => classifyBuild(f.root, f.inventory()), pattern);
  });
for (const [name, source, pattern] of [
  ['unknown dependency import', '@import "foreign/style.css";', /Unreviewed CSS import source/],
  ['unknown project import', '@import "./unreviewed.css";', /Unknown CSS import source/],
  ['remote import', '@import url("https://example.invalid/style.css");', /Unsupported CSS import/],
  [
    'escaped at-rule',
    '@\\69mport "./unreviewed.css";',
    /Unsupported CSS syntax\/provenance|Unsupported escaped CSS at-rule/,
  ],
])
  test(`CSS input provenance rejects ${name}`, async (t) => {
    const f = fixture(t);
    const c = cssFixture(f);
    f.put('node_modules/foreign/style.css', '.foreign{}');
    f.put('apps/web/src/unreviewed.css', '.unreviewed{}');
    f.put(c.css, source);
    await assert.rejects(c.emit(), pattern);
  });
test('CSS provenance rejects an unknown import input even if its output hash is unchanged', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  await c.emit();
  const path = '.scratch/distribution/css-build.json';
  const metadata = JSON.parse(readFileSync(resolve(f.root, path)));
  metadata.outputs[0].inputs[0].path = 'node_modules/foreign/style.css';
  f.put(path, json(metadata));
  assert.throws(() => classifyBuild(f.root, f.inventory()), /Unreviewed CSS import source/);
});
test('CSS dependency resolution cannot substitute a same-named package outside the reviewed install', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  const alien = resolve(f.root, 'outside/node_modules/example/style.css');
  f.put('outside/node_modules/example/style.css', '.alien{}');
  c.bundle['assets/app.js'].modules = { [alien]: {} };
  await assert.rejects(c.emit(), /CSS source outside reviewed install\/checkout/);
});
test('CSS import edges cannot disappear from provenance while source/output hashes remain unchanged', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  f.put(c.css, '@import "./imported.css"; .project{}');
  f.put('apps/web/src/imported.css', '.nested{}');
  f.catalog.modifications['apps/web/src/imported.css'] = structuredClone(
    f.catalog.modifications[c.css],
  );
  await c.emit();
  const path = '.scratch/distribution/css-build.json';
  const metadata = JSON.parse(readFileSync(resolve(f.root, path)));
  metadata.outputs[0].inputs.find((i) => i.path === c.css).imports = [];
  f.put(path, json(metadata));
  assert.throws(() => classifyBuild(f.root, f.inventory()), /Missing CSS import source/);
});
// Resource URLs have no inclusion/hash/notice edges yet. Even a reviewed public
// image is unsupported here: importing CSS never grants permission to inline it.
for (const [name, source] of [
  ['excluded fixture font', '@font-face {src:url("../../../tests/fixtures/font.ttf?inline")}'],
  [
    'unknown inline font outside inventoried roots',
    '@font-face {src:url("../../../outside/font.ttf?inline")}',
  ],
  ['automatic small-image inline', '.x {background: url("../../../outside/image.svg")}'],
  ['emitted image path', '.x {background: url("./image.png?no-inline")}'],
  ['public absolute URL', '.x {background: url("/favicon.svg")}'],
  ['fragment URL', '.x {filter: url("#filter")}'],
  ['remote URL', '.x {background: url("https://example.invalid/image.svg")}'],
  ['data URL', '@font-face {src:URL("data:font/ttf;base64,Zm9udA==")}'],
  ['commented URL tokens', '.x {background:u/**/rl/**/("image.svg")}'],
  ['escaped URL function', String.raw`.x {background:u\72l("image.svg")}`],
  ['escaped function delimiter', String.raw`.x {background:\75rl("image.svg")}`],
  ['quoted image-set', '.x {background:image-set("image.svg" 1x, "image2.svg" 2x)}'],
  ['prefixed quoted image-set', '.x {background:-webkit-image-set("image.svg" 1x)}'],
  ['image function string', '.x {background:image("image.svg")}'],
  ['src function alias', '@font-face {src:src("font.ttf")}'],
  ['custom property resource', '.x {--image:url("image.svg");background:var(--image)}'],
  ['nested resource', '.x {background:cross-fade(url("image.svg"), red, 50%)}'],
  ['resource in at-rule params', '@supports (background:url("image.svg")) {.x{color:red}}'],
  ['resource in import condition', '@import "./nested.css" supports(background:url("image.svg"));'],
  ['quoted comment markers around URL', '.x {--tokens:"/*" url("image.svg") "*/"}'],
])
  test(`CSS resource provenance fails closed: ${name}`, () => {
    assert.throws(() => cssImports(Buffer.from(source), name), /Unsupported .*CSS/);
  });
test('CSS resource guard preserves non-resource strings, comments, gradients and literal url imports', () => {
  assert.deepEqual(
    cssImports(
      Buffer.from(
        '@import url("./nested.css") screen; /* url(ignored.ttf) */ .x {content:"url(not-a-resource)";font-family:"Some Font";background:linear-gradient(red, blue)}',
      ),
      'safe.css',
    ),
    ['./nested.css'],
  );
});
test('resource guard applies to CSS reached by local/package imports', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  f.put(c.css, '@import url("./nested.css");');
  f.put('apps/web/src/nested.css', '.x {background:url("../../../outside/image.svg?inline")}');
  f.catalog.modifications['apps/web/src/nested.css'] = structuredClone(
    f.catalog.modifications[c.css],
  );
  await assert.rejects(c.emit(), /Unsupported CSS resource reference/);
  f.put('apps/web/src/nested.css', '.x{}');
  f.put(c.dependencyCss, '@font-face {src:url("./font.ttf?inline")}');
  await assert.rejects(c.emit(), /Unsupported CSS resource reference/);
});
test('CSS resources introduced by transforms fail before provenance can be emitted', async (t) => {
  const f = fixture(t);
  const c = cssFixture(f);
  c.bundle['assets/index-built.css'].source = '.x{background:url(data:image/png;base64,YQ==)}';
  await assert.rejects(c.emit(), /Unsupported CSS resource reference/);
});
for (const target of ['input', 'output'])
  test(`staging rechecks CSS ${target} resource absence even with rewritten matching hashes`, async (t) => {
    const f = fixture(t);
    const c = cssFixture(f);
    await c.emit();
    const path = '.scratch/distribution/css-build.json';
    const metadata = JSON.parse(readFileSync(resolve(f.root, path)));
    const source = '.x{background:url("data:image/png;base64,YQ==")}';
    if (target === 'input') {
      f.put(c.css, source);
      metadata.outputs[0].inputs.find((i) => i.path === c.css).sha256 = digest(source);
    } else {
      f.put('dist/web/assets/index-built.css', source);
      Object.assign(metadata.outputs[0], {
        sha256: digest(source),
        bytes: Buffer.byteLength(source),
      });
    }
    f.put(path, json(metadata));
    assert.throws(() => classifyBuild(f.root, f.inventory()), /Unsupported CSS resource reference/);
  });
for (const source of [
  'new URL("font.ttf?inline", import.meta.url)',
  'new URL(`./${name}.ttf`, import.meta.url)',
  'new URL("font.ttf", import.meta["url"])',
  'new URL("font.ttf", import /* comment */ . meta . url)',
  String.raw`new URL("font.ttf", import.meta.\u0075rl)`,
])
  test(`browser asset guard rejects untracked import.meta.url: ${source}`, () => {
    assert.throws(
      () => distributionAssetGuardPlugin().transform(source, 'example.tsx'),
      /Unsupported browser import.meta.url asset provenance/,
    );
  });
test('browser asset guard permits runtime URLs, comments and string literals without asset transforms', () => {
  assert.doesNotThrow(() =>
    distributionAssetGuardPlugin().transform(
      'const el = <div/>; const message = "import.meta.url"; /* import.meta.url */ new URL("/api", location.href);',
      'example.tsx',
    ),
  );
});
function realViteFixture(f) {
  // Real Vite rewrites/inlines the real excluded fixture bytes, not a mock URL.
  const font = readFileSync(
    resolve(checkout, 'tests/fixtures/fonts/noto-sans-jp-three-glyphs.ttf'),
  );
  f.put('tests/fixtures/font.ttf', font);
  f.catalog.assets['tests/fixtures/font.ttf'].sha256 = digest(font);
  f.put('outside/font.ttf', font);
  f.put('outside/image.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  f.put('apps/web/index.html', '<html><script type="module" src="/src/main.js"></script></html>');
  f.put('apps/web/src/main.js', 'import "./main.css"; console.log("app");');
  f.put('apps/web/src/main.css', '.x{color:red}');
  for (const path of ['apps/web/src/main.js', 'apps/web/src/main.css'])
    f.catalog.modifications[path] = structuredClone(
      f.catalog.modifications['apps/server/src/index.ts'],
    );
  return async () => {
    f.save();
    await viteBuild({
      configFile: false,
      root: resolve(f.root, 'apps/web'),
      publicDir: false,
      logLevel: 'silent',
      plugins: [
        distributionAssetGuardPlugin(),
        distributionResourcePlugin(f.root),
        distributionCssPlugin(f.root),
      ],
      build: {
        outDir: resolve(f.root, 'dist/web'),
        sourcemap: 'hidden',
        modulePreload: { polyfill: false },
      },
    });
  };
}
for (const [name, source] of [
  [
    'excluded inline fixture font',
    '@font-face{src:url("../../../tests/fixtures/font.ttf?inline")}',
  ],
  ['uninventoried inline font', '@font-face{src:url("../../../outside/font.ttf?inline")}'],
  ['uninventoried automatic inline image', '.x{background:url("../../../outside/image.svg")}'],
  ['uninventoried emitted image', '.x{background:url("../../../outside/image.svg?no-inline")}'],
  ['quoted image-set asset', '.x{background:image-set("../../../outside/image.svg" 1x)}'],
])
  test(`real Vite build rejects ${name}`, async (t) => {
    const f = fixture(t);
    const build = realViteFixture(f);
    f.put('apps/web/src/main.css', source);
    await assert.rejects(build(), /Unsupported CSS resource reference/);
    assert.equal(existsSync(resolve(f.root, '.scratch/distribution/css-build.json')), false);
  });
for (const path of ['tests/fixtures/font.ttf', 'outside/font.ttf'])
  test(`real Vite build rejects new URL inline asset: ${path}`, async (t) => {
    const f = fixture(t);
    const build = realViteFixture(f);
    f.put(
      'apps/web/src/main.js',
      `console.log(new URL("../../../${path}?inline", import.meta.url));`,
    );
    await assert.rejects(build(), /Unsupported browser import.meta.url asset provenance/);
  });
test('real Vite supported CSS url imports retain transitive source provenance', async (t) => {
  const f = fixture(t);
  const build = realViteFixture(f);
  f.put('apps/web/src/main.css', '@import url("./nested.css"); .x{color:red}');
  f.put('apps/web/src/nested.css', '.nested{color:blue}');
  f.catalog.modifications['apps/web/src/nested.css'] = structuredClone(
    f.catalog.modifications['apps/web/src/main.css'],
  );
  await build();
  const css = classifyBuild(f.root, f.inventory()).records.find((r) => r.path.endsWith('.css'));
  assert.ok(css.contributors.includes('apps/web/src/nested.css'));
});
test('real Vite dynamic-import final rewriting retains exact CSS importer hashes', async (t) => {
  const f = fixture(t);
  const build = realViteFixture(f);
  f.put(
    'apps/web/src/main.js',
    'import "./main.css"; globalThis.load = () => import("./dynamic.js");',
  );
  f.put('apps/web/src/dynamic.js', 'export const value = "lazy";');
  f.catalog.modifications['apps/web/src/dynamic.js'] = structuredClone(
    f.catalog.modifications['apps/web/src/main.js'],
  );
  await build();
  const records = classifyBuild(f.root, f.inventory()).records;
  const metadata = JSON.parse(
    readFileSync(resolve(f.root, '.scratch/distribution/css-build.json')),
  );
  const chunk = metadata.outputs[0].chunks[0].path;
  assert.ok(records.some((record) => record.path === chunk));
  const path = 'dist/' + chunk;
  f.put(path, readFileSync(resolve(f.root, path), 'utf8') + '\n/* changed after build */');
  assert.throws(() => classifyBuild(f.root, f.inventory()), /Stale CSS importing chunk/);
});
test('real Vite copies exact dependency resource bytes, records inputs/notices and rejects missing or changed outputs', async (t) => {
  const f = fixture(t);
  const build = realViteFixture(f);
  const { resource, data } = resourceFixture(f);
  await build();
  const inventory = f.inventory();
  assert.ok(buildInputs(f.root, inventory).some((input) => input.path === resource.path));
  const classified = classifyBuild(f.root, inventory);
  const record = classified.records.find((r) => r.path === resource.shipPath);
  assert.ok(record.contributors.includes(resource.path));
  const staged = createStageFiles(f.root, inventory, classified);
  assert.deepEqual(staged.files.get(resource.shipPath), data);
  assert.ok(staged.files.has('licenses/example.txt'));
  f.put('dist/' + resource.shipPath, 'changed');
  assert.throws(() => classifyBuild(f.root, inventory), /Stale shipped dependency resource/);
  rmSync(resolve(f.root, 'dist', resource.shipPath));
  assert.throws(() => classifyBuild(f.root, inventory), /Absent shipped dependency resource/);
});
test('real Vite direct inline asset imports remain rejected by source-map coverage', async (t) => {
  const f = fixture(t);
  const build = realViteFixture(f);
  f.put(
    'apps/web/src/main.js',
    'import font from "../../../tests/fixtures/font.ttf?inline"; console.log(font);',
  );
  await build();
  assert.throws(() => classifyBuild(f.root, f.inventory()), /Unclassified build source/);
});
test('real Vite HTML inline assets cannot bypass module/source-map coverage', async (t) => {
  const f = fixture(t);
  const build = realViteFixture(f);
  f.put(
    'apps/web/index.html',
    '<html><img src="../../outside/font.ttf?inline"><script type="module" src="/src/main.js"></script></html>',
  );
  await build();
  assert.match(readFileSync(resolve(f.root, 'dist/web/index.html'), 'utf8'), /data:.*base64/);
  assert.throws(() => classifyBuild(f.root, f.inventory()), /Unsupported inline HTML asset/);
});
test('standard-fonts retains Christopher Brown afm attribution and full linked terms after ZIP extraction', (t) => {
  const f = fixture(t);
  const reviewed =
    loadInventory(checkout).catalog.dependencies['node_modules/@pdf-lib/standard-fonts'];
  for (const notice of reviewed.notices)
    f.put(notice.path, readFileSync(resolve(checkout, notice.path)));
  f.catalog.dependencies['node_modules/example'].notices = reviewed.notices;
  const inv = f.inventory();
  const staged = createStageFiles(f.root, inv, classifyBuild(f.root, inv));
  const extracted = unzip(zip(staged.files));
  verifyFiles(extracted, staged.manifest);
  const text = extracted.get('licenses/standard-fonts-afm-NOTICE.txt').toString();
  assert.match(text, /Copyright 2015–2018 Christopher Brown/);
  assert.match(text, /Permission is hereby granted/);
  assert.match(text, /The above copyright notice and this permission notice/);
  assert.match(text, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.match(
    extracted.get('licenses/@pdf-lib_standard-fonts-0-LICENSE.md').toString(),
    /Andrew Dillon/,
  );
  assert.equal(
    reviewed.embeddedMaterials.find((m) => m.id === 'standard-14-afm-metric-data').status,
    'unresolved',
  );
});
test('no release/distribution approval command exists', () => {
  assert.throws(
    () =>
      execFileSync(process.execPath, [resolve(checkout, 'tools/distribution.mjs'), 'release'], {
        stdio: 'pipe',
      }),
    /Command failed/,
  );
});
test('ZIP store format has known CRC and rejects traversal, corruption and tampered directories', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  for (const p of ['../x', '/x', 'C:/x', 'x\\y', 'x//y', 'x/./y'])
    assert.throws(() => safeName(p), /Unsafe/);
  const files = new Map([
    ['a.txt', Buffer.from('a')],
    ['licenses/b.txt', Buffer.from('b')],
  ]);
  const bytes = zip(files);
  assert.deepEqual(unzip(bytes), files);
  const changed = Buffer.from(bytes);
  changed[35] ^= 1;
  assert.throws(() => unzip(changed));
  const directory = Buffer.from(bytes);
  directory[directory.length - 10] ^= 1;
  assert.throws(() => unzip(directory), /directory/);
});
