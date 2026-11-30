import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { ownerApp } from '../../../tests/fixtures/owner-auth';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(xml?: string) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-modeler-project-'));
  roots.push(root);
  const store = new ProjectStore(root);
  const project = xml
    ? store.importLegacy({
        name: 'Design',
        files: [{ name: 'design.xead', base64: Buffer.from(xml).toString('base64') }],
      })
    : store.create({ name: 'Design' });
  const base = `/api/projects/${project.id}`;
  const upload = (
    path: string,
    text: string,
    mime = 'application/octet-stream',
    kind: 'attachment' | 'image' = 'attachment',
  ) =>
    store.putAsset(project.id, store.assets(project.id).revision, {
      path,
      name: path.split('/').at(-1)!,
      base64: kind === 'image' ? text : Buffer.from(text).toString('base64'),
      kind,
      mime,
      metadata: {},
    });
  return { project, base, store, app: ownerApp(store), upload };
}

test('project document resolver authorizes CURRENT and relative attachments; download remains inert', async () => {
  const { app, base, upload } = fixture();
  upload('仕様/用語.html', '<script>unsafe()</script>', 'text/html');
  const resolve = (reference: string) =>
    `${base}/assets/resolve?reference=${encodeURIComponent(reference)}`;
  expect((await app.rawRequest(resolve('仕様/用語.html'))).status).toBe(401);
  for (const reference of ['仕様/用語.html', '<CURRENT>\\仕様\\用語.html'])
    expect(await (await app.request(resolve(reference))).json()).toEqual({
      status: 'resolved',
      path: '仕様/用語.html',
    });
  for (const reference of ['../用語.html', 'file:///tmp/private', '%2e%2e/x'])
    expect(await (await app.request(resolve(reference))).json()).toMatchObject({
      status: 'blocked',
    });
  expect(await (await app.request(resolve('not-there.html'))).json()).toMatchObject({
    status: 'missing',
  });
  const download = await app.request(
    `${base}/assets/download?path=${encodeURIComponent('仕様/用語.html')}`,
  );
  expect(download.headers.get('content-type')).toBe('application/octet-stream');
  expect(download.headers.get('content-disposition')).toContain('attachment;');
  expect(await download.text()).toBe('<script>unsafe()</script>');
});

test('inspects same-ID external tables with content hashes, rejects missing, foreign and unmanaged inputs', async () => {
  const { app, base, store, upload } = fixture();
  const xml =
    '<System Name="External"><Table ID="PRODUCT" Name="One"><TableField ID="LABEL" Name="Old"/></Table></System>';
  const url = (reference: string, table?: string) =>
    `${base}/modeler/external?${new URLSearchParams({ reference, ...(table ? { table } : {}) })}`;
  upload('refs/shared.xead', xml);
  expect((await app.rawRequest(url('refs/shared.xead'))).status).toBe(401);
  expect(await (await app.request(url('refs/shared.xead'))).json()).toMatchObject({
    name: 'External',
    tableCount: 1,
  });
  expect((await app.request(url('<CURRENT>\\refs\\shared.xead', 'ABSENT'))).status).toBe(422);
  const before = await (await app.request(url('<CURRENT>\\refs\\shared.xead', 'PRODUCT'))).json();
  expect(before.table.fields[0].name).toBe('Old');
  upload('refs/shared.xead', xml.replace('Old', 'New'));
  const after = await (await app.request(url('refs/shared.xead', 'PRODUCT'))).json();
  expect(after.table.fields[0].name).toBe('New');
  expect(after.sha256).not.toBe(before.sha256);
  upload('refs/shared.xead', xml.replace('</Table>', '<Future/></Table>'));
  expect((await app.request(url('refs/shared.xead', 'PRODUCT'))).status).toBe(422);
  const second = store.create({ name: 'Separate' }).id;
  expect(
    (await app.request(url('refs/shared.xead').replace(base, `/api/projects/${second}`))).status,
  ).toBe(404);
});

test('external usage follows saved references and shows CRUD only for linked or explicitly unverified tables', async () => {
  const { app, base, project, store, upload } = fixture(
    '<System Name="Root" RefFiles="middle.xead;candidate.xead;other.xead;absent.xead;../private.xead"><Table ID="PRODUCT" Name="Product"/></System>',
  );
  const external = (name: string, backlink: string, refs = '') =>
    `<System Name="${name}" RefFiles="${refs}"><Table ID="PRODUCT" Name="Product" SynchFile="${backlink}"/><Function ID="F" Name="${name} function"><IOTable ID="IO" TableID="PRODUCT" OpR="+" OpU="+"/></Function></System>`;
  upload('middle.xead', external('Middle', 'design.xead', 'next.xead;nested/end.xead;middle.xead'));
  upload('next.xead', external('Next', '&lt;CURRENT&gt;/middle.xead', 'middle.xead'));
  // A subfolder's CURRENT refers to its own folder. No host traversal is permitted.
  upload('nested/end.xead', external('End', '&lt;CURRENT&gt;/unrelated.xead', 'leaf.xead'));
  upload('nested/leaf.xead', external('Leaf', 'end.xead', 'leaf.xead'));
  upload('candidate.xead', external('Candidate', ''));
  upload('other.xead', external('Other', 'unrelated.xead'));
  const { definition, revision } = store.application(project.id);
  const url = `${base}/modeler/external-uses?${new URLSearchParams({ document: definition.documents[0]!.id, table: 'PRODUCT' })}`;
  expect((await app.rawRequest(url)).status).toBe(401);
  const response = await app.request(url);
  expect(response.status).toBe(200);
  const report = await response.json();
  expect(report.revision).toBe(revision);
  const row = { functionId: 'F', ioId: 'IO', crud: 'RU' };
  expect(report.models).toMatchObject([
    { path: 'middle.xead', linkage: 'linked', uses: [{ ...row, functionName: 'Middle function' }] },
    { path: 'next.xead', linkage: 'linked', uses: [{ ...row, functionName: 'Next function' }] },
    { path: 'nested/end.xead', linkage: 'different', uses: [] },
    {
      path: 'nested/leaf.xead',
      linkage: 'unverified',
      uses: [{ ...row, functionName: 'Leaf function' }],
    },
    {
      path: 'candidate.xead',
      linkage: 'unverified',
      uses: [{ ...row, functionName: 'Candidate function' }],
    },
    { path: 'other.xead', linkage: 'different', uses: [] },
  ]);
  expect(report.diagnostics).toEqual([
    expect.stringContaining('absent.xead'),
    expect.stringContaining('../private.xead'),
  ]);
  expect(store.application(project.id).revision).toBe(revision);
});

const manualXml = `<System Name="W&amp;D" Descriptions="one#EOL#two"><Role ID="R" Name="Engineer"/><Task ID="T" RoleID="R" Name="Check inventory"><TaskAction Label="Scan &lt;unsafe&gt;" SortKey="0010" IndentLevel="0"><TaskFunctionIO FunctionID="F" IOID="P" Operations="Confirm#EOL#Save"/><TaskFunctionIO FunctionID="F" IOID="W"/></TaskAction></Task><Function ID="F" Name="Inventory"><IOPanel ID="P" Name="Scan panel" Size="10,4" FontSize="16" Background="WINDOW" ImageText="&lt;OK&gt;#EOL#Save"><IOPanelStyle Value="0,4,FG,RED"/><IOPanelStyle Value="1,3,FG,BLUE"/><IOPanelStyle Value="5,9,BG,YELLOW"/><IOPanelStyle Value="5,9,UL"/></IOPanel><IOWebPage ID="W" Name="Inventory image" FileName="&lt;CURRENT&gt;/images/page.png"/></Function></System>`;

test('rebuilds a saved historical definition without using current assets or changing the draft', async () => {
  const { app, base, store, project } = fixture(
    manualXml.replace('FileName="&lt;CURRENT&gt;/images/page.png"', ''),
  );
  const initial = store.application(project.id);
  const old = store.saveApplication(project.id, initial.revision, initial.definition);
  const oldDocument = old.definition.documents[0]!;
  const changed = structuredClone(old.definition);
  changed.documents[0]!.name = 'Newer definition';
  const current = store.saveApplication(project.id, old.revision, changed);
  const endpoint = `${base}/modeler/manual/rebuild`;
  const request = (expected: number, revision = old.revision) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expected, revision, documentId: oldDocument.id }),
  });
  expect((await app.rawRequest(endpoint, request(current.revision))).status).toBe(401);
  expect((await app.request(endpoint, request(old.revision))).status).toBe(409);
  const response = await app.request(endpoint, request(current.revision));
  expect(response.status).toBe(200);
  const edition = await response.json();
  const html = await (await app.request(edition.href)).text();
  expect(html).toContain('過去の保存定義から再生成');
  expect(html).toContain('W&amp;D');
  expect(html).not.toContain('Newer definition');
  expect(store.application(project.id).revision).toBe(current.revision);
});

test('historical rebuild refuses a webpage attachment instead of substituting current bytes', async () => {
  const { app, base, store, project } = fixture(manualXml);
  const initial = store.application(project.id);
  const old = store.saveApplication(project.id, initial.revision, initial.definition);
  const current = store.saveApplication(project.id, old.revision, old.definition);
  const response = await app.request(`${base}/modeler/manual/rebuild`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expected: current.revision,
      revision: old.revision,
      documentId: old.definition.documents[0]!.id,
    }),
  });
  expect(response.status).toBe(422);
  expect(store.workspaceFiles(project.id).files).toEqual([]);
});

test('publishes a revision-checked, standalone manual with screen images and escaped definitions', async () => {
  const { app, base, store, project, upload } = fixture(manualXml);
  upload(
    'images/page.png',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJdUAAAAASUVORK5CYII=',
    'image/png',
    'image',
  );
  const first = store.application(project.id);
  const state = store.saveApplication(project.id, first.revision, first.definition);
  const documentId = state.definition.documents[0]!.id;
  const post = (revision: number) => ({
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId, revision }),
  });
  expect((await app.request(`${base}/modeler/manual`, post(state.revision + 1))).status).toBe(409);
  expect(store.workspaceFiles(project.id).files).toEqual([]);
  const published = await (
    await app.request(`${base}/modeler/manual`, post(state.revision))
  ).json();
  expect((await app.rawRequest(published.href)).status).toBe(401);
  const browser = await app.request(published.href);
  expect(browser.headers.get('content-security-policy')).toContain("sandbox; default-src 'none'");
  expect(
    (await app.request(`${published.href}?download=1`)).headers.get('content-disposition'),
  ).toBe('attachment; filename="index.html"');
  const html = await browser.text();
  expect(published.revision).toBe(state.revision);
  expect(html).toContain(`data-xtea-design-revision="${state.revision}"`);
  for (const value of [
    'href="#role-0"',
    'Check inventory',
    'Scan &lt;unsafe&gt;',
    'Confirm\nSave',
    'href="#screen-0"',
    'href="#step-0-0-0"',
    'id="role-0" class="role" tabindex="-1" aria-labelledby="role-title-0"',
    'id="step-0-0-0" tabindex="-1" aria-labelledby="step-title-0-0-0"',
    'id="screen-0" tabindex="-1" aria-labelledby="screen-0-title"',
    '<summary>画面のテキスト</summary><pre>&lt;OK&gt;\nSave</pre>',
    '使用する手順に戻る',
    'data:image/svg+xml;base64,',
    'data:image/png;base64,',
  ])
    expect(html).toContain(value);
  expect(html).not.toContain('<unsafe>');
  expect(html).not.toContain('<OK>');
  const svg = Buffer.from(
    /data:image\/svg\+xml;base64,([\w+/=]+)/.exec(html)![1]!,
    'base64',
  ).toString();
  expect(svg).toContain('width="116" height="104"');
  expect(svg).toContain('fill="#eeeeee"');
  expect(svg).toContain('font-size="16"');
  expect(svg).toMatch(/fill="#ff0000"[^>]*>&lt;<\/text>/);
  expect(svg).toMatch(/fill="#0000ff"[^>]*>OK<\/text>/);
  expect(svg).toContain('fill="#ffff00"');
  expect(svg).toMatch(/text-decoration="underline"[^>]*>Save<\/text>/);
  expect(svg).not.toContain('<OK>');
  expect(Buffer.from(store.readWorkspaceFile(project.id, published.path).bytes).toString()).toBe(
    html,
  );
  expect(await (await app.request(`${base}/modeler/manual`, post(state.revision))).json()).toEqual(
    published,
  );
  expect(store.workspaceFiles(project.id).revision).toBe(1);
  const next = store.saveApplication(project.id, state.revision, state.definition);
  expect(next.revision).toBeGreaterThan(state.revision);
  expect(await (await app.request(published.href)).text()).toBe(html);
  const nextEdition = await (
    await app.request(`${base}/modeler/manual`, post(next.revision))
  ).json();
  expect(nextEdition.digest).not.toBe(published.digest);
  expect(await (await app.request(nextEdition.href)).text()).toContain(
    `data-xtea-design-revision="${next.revision}"`,
  );
  store.putWorkspaceFile(
    project.id,
    2,
    published.path,
    Buffer.from('<script>unsafe()</script>').toString('base64'),
  );
  expect((await app.request(published.href)).status).toBe(409);
  expect((await app.request(`${base}/modeler/manual`, post(next.revision))).status).toBe(200);
  expect((await app.request(`${base}/modeler/manual`, post(state.revision))).status).toBe(409);
});

test('captures attached HTML with offline CSS and images, and revokes a published edition', async () => {
  const { app, base, store, project, upload } = fixture(
    manualXml.replace('&lt;CURRENT&gt;/images/page.png', 'pages/view.html'),
  );
  upload(
    'pages/view.html',
    '<link rel="stylesheet" href="css/screen.css"><h1>Bundled screen</h1><script>throw Error()</script><img src="../pixel.png">',
    'text/html',
  );
  upload('pages/css/screen.css', 'h1{background-image:url(../../pixel.png)}', 'text/css');
  const initial = store.application(project.id);
  const saved = store.saveApplication(project.id, initial.revision, initial.definition);
  const endpoint = `${base}/modeler/manual`;
  const publish = () =>
    app.request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        documentId: saved.definition.documents[0]!.id,
        revision: saved.revision,
      }),
    });
  expect((await publish()).status).toBe(422);
  expect(store.workspaceFiles(project.id).files).toEqual([]);
  upload(
    'pixel.png',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJdUAAAAASUVORK5CYII=',
    'image/png',
    'image',
  );
  const result = await publish();
  expect(result.status).toBe(200);
  const { href } = await result.json();
  const html = await (await app.request(href)).text();
  expect(html).toContain('sandbox srcdoc=');
  expect(html).toContain('Bundled screen');
  expect(html.match(/data:image\/png;base64,/g)).toHaveLength(2);
  expect(html).not.toContain('throw Error');
  expect((await app.rawRequest(endpoint)).status).toBe(401);
  const catalog = await (await app.request(endpoint)).json();
  expect(catalog.editions).toHaveLength(1);
  const revoke = (revision: number) =>
    app.request(href, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ revision }),
    });
  expect((await revoke(0)).status).toBe(409);
  expect((await revoke(catalog.revision)).status).toBe(200);
  expect((await app.request(href)).status).toBe(404);
});

test('prefers a project screenshot for a panel using its native form identity', async () => {
  const { app, base, store, project, upload } = fixture(
    manualXml
      .replace('ID="F" Name="Inventory"', 'ID="F" SortKey="MAIN" Name="Inventory"')
      .replace('ID="P" Name="Scan panel"', 'ID="P" FormID="SCREEN" Name="Scan panel"'),
  );
  upload(
    'MAIN_SCREEN.png',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jJdUAAAAASUVORK5CYII=',
    'image/png',
    'image',
  );
  const first = store.application(project.id);
  const { revision, definition } = store.saveApplication(
    project.id,
    first.revision,
    first.definition,
  );
  const response = await app.request(`${base}/modeler/manual`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ documentId: definition.documents[0]!.id, revision }),
  });
  expect(response.status).toBe(200);
  const html = await (await app.request((await response.json()).href)).text();
  expect(html).toContain('data:image/png;base64,');
  expect(html).not.toContain('data:image/svg+xml;base64,');
});

test.each([
  ['invalid protocol', manualXml.replace('IndentLevel="0"', 'IndentLevel="5"')],
  ['unsupported canvas style', manualXml.replace('1,3,FG,BLUE', '1,3,UNKNOWN,BLUE')],
])('%s prevents publication without writing even a partial manual', async (_, xml) => {
  const { app, base, store, project } = fixture(xml);
  const previous = store.application(project.id);
  const state = store.saveApplication(project.id, previous.revision, previous.definition);
  const response = await app.request(`${base}/modeler/manual`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      documentId: state.definition.documents[0]!.id,
      revision: state.revision,
    }),
  });
  expect(response.status).toBe(422);
  expect(store.workspaceFiles(project.id).files).toEqual([]);
});
