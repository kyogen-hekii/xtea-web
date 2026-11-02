import { expect, test, type Page } from './support/runtime-test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { pathToFileURL } from 'node:url';
import { PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { incompleteFontHelpPdf, japaneseCMapHelpPdf } from './support/help-cmap-pdf';
import { newDocument, type ApplicationDefinition } from '@xtea/model';
import { e2eDataRoot } from './support/data-root';
import { assetImageFixture } from '../fixtures/project-assets';
import { pressFocused, pressKey, reloadSettled, settled } from './support/settle';

async function install(page: Page, reference: string, imported = false) {
  let project: { id: string };
  let definition: ApplicationDefinition;
  let revision = 0;
  if (imported) {
    const attr = reference
      .replaceAll('&', '&amp;')
      .replaceAll('"', '&quot;')
      .replaceAll('<', '&lt;');
    const xml = `<System ID="NativeHelp" Name="Imported manual"><Menu ID="MAIN" Name="Manual" HelpURL="${attr}"/><Menu ID="OTHER" Name="Private" HelpURL="private.html"/></System>`;
    const result = await page.request.post('/api/imports', {
      data: {
        name: 'Imported manual',
        files: [{ name: 'manual.xeaf', base64: Buffer.from(xml).toString('base64') }],
      },
    });
    expect(result.ok(), await result.text()).toBe(true);
    project = (await result.json()).project;
    const state = await (await page.request.get(`/api/projects/${project.id}/application`)).json();
    definition = state.definition;
    revision = state.revision;
  } else {
    project = (
      await (await page.request.post('/api/projects', { data: { name: 'Help viewer' } })).json()
    ).project;
    const document = newDocument('runtime', 'Manual', 'Manual');
    document.menus = [
      { id: 'MAIN', name: 'Manual', functions: [], helpUrl: reference },
      { id: 'OTHER', name: 'Private', functions: [], helpUrl: 'private.html' },
    ];
    definition = { formatVersion: 2, documents: [document], mappings: [] };
  }
  const base = '/api/projects/' + project.id;
  expect(
    (await page.request.put(base + '/application', { data: { revision, definition } })).ok(),
  ).toBe(true);
  expect(
    (
      await page.request.post(base + '/application/apply', {
        data: { revision: revision + 1, documentId: definition.documents[0]!.id },
      })
    ).ok(),
  ).toBe(true);
  return { base, project };
}
async function asset(
  page: Page,
  base: string,
  path: string,
  mime: string,
  bytes: Buffer | Uint8Array,
) {
  const state = await (await page.request.get(base + '/assets')).json();
  expect(
    (
      await page.request.put(base + '/assets', {
        data: {
          revision: state.revision,
          asset: {
            path,
            name: path.split('/').at(-1),
            kind: 'attachment',
            mime,
            metadata: {},
            base64: Buffer.from(bytes).toString('base64'),
          },
        },
      })
    ).ok(),
  ).toBe(true);
}
async function pdf(href = '') {
  const doc = await PDFDocument.create();
  const page = doc.addPage([300, 180]);
  page.drawText('Safe PDF help', {
    x: 20,
    y: 120,
    size: 20,
    font: await doc.embedFont(StandardFonts.Helvetica),
  });
  doc.catalog.set(
    PDFName.of('OpenAction'),
    doc.context.obj({
      S: PDFName.of('JavaScript'),
      JS: PDFString.of('parent.__helpScriptRan=true;'),
    }),
  );
  if (href) {
    const link = doc.context.register(
      doc.context.obj({
        Type: PDFName.of('Annot'),
        Subtype: PDFName.of('Link'),
        Rect: [0, 0, 200, 30],
        A: { S: PDFName.of('URI'), URI: PDFString.of(href) },
      }),
    );
    page.node.set(PDFName.of('Annots'), doc.context.obj([link]));
  }
  return doc.save();
}
const viewer = (page: Page) =>
  page.getByRole('dialog', { name: 'Manual のヘルプビューアー', exact: true });

test('R31 owner project HTML/PDF isolation, document-relative navigation, visible denials and menu F1 focus', async ({
  page,
  baseURL,
}) => {
  const { base, project } = await install(page, 'docs/start.html');
  await asset(
    page,
    base,
    'docs/start.html',
    'text/html',
    Buffer.from(
      '<h1>Start guide</h1><script>parent.__helpScriptRan=true</script><a href="chapter/next.html">Next chapter</a><a href="#end">End section</a><a href="../private.html">Leave help</a><a href="javascript:alert(1)">Unsafe action</a><img src="diagram.png" alt="Allowed diagram"><img src="https://ungranted.invalid/track" alt="Denied image">' +
        '<p>Manual section</p>'.repeat(60) +
        '<h2 id="end">End of guide</h2>',
    ),
  );
  await asset(
    page,
    base,
    'docs/chapter/next.html',
    'text/html',
    Buffer.from('<h1>Nested guide</h1><a href="../manual.pdf#page=1">PDF manual</a>'),
  );
  await asset(page, base, 'docs/manual.pdf', 'application/pdf', await pdf('chapter/next.html'));
  await asset(page, base, 'docs/diagram.png', 'image/png', assetImageFixture);
  await asset(page, base, 'private.html', 'text/html', Buffer.from('<h1>Not authorized</h1>'));
  const remote: string[] = [],
    localFonts: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/assets/vendor/pdfjs/4.8.69/standard_fonts/'))
      localFonts.push(request.url());
    if (/^https?:/.test(request.url()) && !request.url().startsWith(new URL(baseURL!).origin))
      remote.push(request.url());
  });
  await page.goto('/#/projects/' + project.id + '/run');
  const menu = page.getByLabel('実行メニュー', { exact: true });
  await menu.selectOption('MAIN');
  await expect(page.getByRole('link', { name: 'Manual のヘルプ', exact: true })).toBeVisible();
  await pressKey(menu, 'F1');
  await expect(viewer(page).getByRole('button', { name: 'ヘルプを閉じる' })).toBeFocused();
  await expect(
    viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Start guide' }),
  ).toBeVisible();
  await expect(viewer(page).locator('iframe')).toHaveAttribute('sandbox', '');
  await expect(
    viewer(page).frameLocator('iframe').getByAltText('Allowed diagram'),
  ).toHaveJSProperty('naturalWidth', 1);
  await expect(viewer(page).getByRole('alert')).toContainText('ヘルプ画像を表示できません');
  await viewer(page).getByRole('button', { name: 'Leave help', exact: true }).click();
  await expect(viewer(page).getByRole('alert')).toContainText('範囲外');
  await viewer(page).getByRole('button', { name: 'Unsafe action', exact: true }).click();
  await expect(viewer(page).getByRole('alert')).toContainText('範囲外');
  await viewer(page).getByRole('button', { name: 'End section', exact: true }).click();
  await expect(viewer(page).locator('iframe')).toHaveAttribute('src', /blob:.*#help-anchor-end$/);
  await expect
    .poll(() =>
      viewer(page)
        .frameLocator('iframe')
        .locator('body')
        .evaluate((node) => node.ownerDocument.scrollingElement!.scrollTop),
    )
    .toBeGreaterThan(0);
  expect(
    await viewer(page)
      .frameLocator('iframe')
      .locator('body')
      .evaluate(() => self.origin),
  ).toBe('null');
  await viewer(page).getByRole('button', { name: 'Next chapter', exact: true }).click();
  await expect(
    viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Nested guide' }),
  ).toBeVisible();
  await viewer(page).getByRole('button', { name: 'PDF manual', exact: true }).click();
  const pdfImage = viewer(page).frameLocator('iframe').getByAltText('PDF page 1');
  await expect(pdfImage).toBeVisible();
  await expect(pdfImage).toHaveJSProperty('complete', true);
  const ink = await sharp(await pdfImage.screenshot())
    .removeAlpha()
    .stats();
  expect(ink.channels.some((channel) => channel.min < 100 && channel.stdev > 1)).toBe(true);
  expect(await page.evaluate(() => '__helpScriptRan' in window)).toBe(false);
  expect(remote).toEqual([]);
  expect(localFonts.length).toBeGreaterThan(0);
  await viewer(page)
    .getByRole('button', { name: /ページ 1: chapter\/next.html/ })
    .click();
  await expect(
    viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Nested guide' }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await settled(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Nested guide' }).click();
  await expect(viewer(page).locator('iframe')).toBeFocused();
  await pressFocused(page, 'Escape');
  // An opaque script-free document owns its keys; they must not leak into the
  // caller. Native Tab returns to viewer controls, where Escape closes it.
  await settled(page);
  await expect(viewer(page)).toBeVisible();
  await pressFocused(page, 'Tab');
  await pressFocused(page, 'Escape');
  await expect(viewer(page)).toHaveCount(0);
  await expect(menu).toBeFocused();
  for (const key of ['Shift+F1', 'Control+F1', 'Alt+F1', 'Meta+F1']) await pressKey(menu, key);
  await expect(viewer(page)).toHaveCount(0);
});

for (const activation of ['click', 'F1'] as const)
  test(`R31 RV01 owner external ${activation} rechecks destination after preflight`, async ({
    page,
    baseURL,
  }) => {
    const destination = new URL(baseURL!).origin;
    const external = destination + '/r31-external-help-fixture';
    const { base, project } = await install(page, external);
    const policy = (revision: number, destinations: string[]) =>
      page.request.put(base + '/host-access', {
        data: { revision, policy: { programs: [], folders: [], destinations } },
      });
    expect((await policy(0, [destination])).ok()).toBe(true);
    let launches = 0;
    await page.context().route(external, async (route) => {
      launches++;
      await route.fulfill({ contentType: 'text/html', body: '<h1>External help fixture</h1>' });
    });
    await page.goto('/#/projects/' + project.id + '/run');
    const menu = page.getByLabel('実行メニュー', { exact: true });
    await menu.selectOption('MAIN');
    const link = page.getByRole('link', { name: 'Manual のヘルプ', exact: true });
    await expect(link).toHaveAttribute('href', '#help');
    await settled(page);
    expect((await policy(1, [])).ok()).toBe(true);
    const before = (await (await page.request.get(base + '/host-access')).json()).audit[0].id;
    const checked = page.waitForResponse((response) => response.url().includes('/help/document?'));
    const blank = page.waitForEvent('popup');
    if (activation === 'click') await link.click();
    else await pressKey(menu, 'F1');
    expect((await checked).status()).toBe(422);
    const pending = await blank;
    await expect(viewer(page).getByRole('alert')).toContainText('allowlisted');
    await expect.poll(() => pending.isClosed()).toBe(true);
    const deniedAudit = (await (await page.request.get(base + '/host-access')).json()).audit;
    expect(
      deniedAudit.some(
        (item: { id: number; operation: string; allowed: number; target: string }) =>
          item.id > before &&
          item.operation === 'help' &&
          item.allowed === 0 &&
          item.target === external,
      ),
    ).toBe(true);
    expect(launches).toBe(0);
    await viewer(page).getByRole('button', { name: 'ヘルプを閉じる' }).click();
    expect((await policy(2, [destination])).ok()).toBe(true);
    const allowed = page.waitForEvent('popup');
    await pressKey(menu, 'F1');
    const opened = await allowed;
    await expect(opened.getByRole('heading', { name: 'External help fixture' })).toBeVisible();
    expect(await opened.evaluate(() => window.opener === null)).toBe(true);
    expect(launches).toBe(1);
    const allowedAudit = (await (await page.request.get(base + '/host-access')).json()).audit;
    expect(allowedAudit[0]).toMatchObject({ operation: 'help', allowed: 1, target: external });
    await opened.close();
  });

test('R31 RV01 viewer external launch rechecks the originating document after selection', async ({
  page,
  baseURL,
}) => {
  const destination = new URL(baseURL!).origin;
  const external = destination + '/r31-external-help-fixture';
  const { base, project } = await install(page, 'docs/start.html');
  await asset(
    page,
    base,
    'docs/start.html',
    'text/html',
    Buffer.from(`<a href="${external}">External manual</a>`),
  );
  expect(
    (
      await page.request.put(base + '/host-access', {
        data: { revision: 0, policy: { programs: [], folders: [], destinations: [destination] } },
      })
    ).ok(),
  ).toBe(true);
  let launches = 0;
  await page.context().route(external, async (route) => {
    launches++;
    await route.fulfill({ contentType: 'text/html', body: '<h1>External help fixture</h1>' });
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
  await page.getByRole('link', { name: 'Manual のヘルプ', exact: true }).click();
  await viewer(page).getByRole('button', { name: 'External manual' }).click();
  const launch = viewer(page).getByRole('button', { name: '外部ヘルプを開く' });
  await expect(launch).toBeVisible();
  await settled(page);
  expect(launches).toBe(0);
  expect(
    (
      await page.request.put(base + '/host-access', {
        data: { revision: 1, policy: { programs: [], folders: [], destinations: [] } },
      })
    ).ok(),
  ).toBe(true);
  const checked = page.waitForResponse(
    (response) => response.url().includes('/help/document?') && response.url().includes('&token='),
  );
  const blank = page.waitForEvent('popup');
  await launch.click();
  expect((await checked).status()).toBe(422);
  const pending = await blank;
  await expect(viewer(page).getByRole('alert')).toContainText('allowlisted');
  await expect.poll(() => pending.isClosed()).toBe(true);
  expect(launches).toBe(0);
  const audit = (await (await page.request.get(base + '/host-access')).json()).audit;
  expect(audit[0]).toMatchObject({ operation: 'help', allowed: 0, target: external });
  expect(
    (
      await page.request.put(base + '/host-access', {
        data: { revision: 2, policy: { programs: [], folders: [], destinations: [destination] } },
      })
    ).ok(),
  ).toBe(true);
  const allowed = page.waitForEvent('popup');
  await launch.click();
  const opened = await allowed;
  await expect(opened.getByRole('heading', { name: 'External help fixture' })).toBeVisible();
  expect(await opened.evaluate(() => window.opener === null)).toBe(true);
  expect(launches).toBe(1);
  expect((await (await page.request.get(base + '/host-access')).json()).audit[0]).toMatchObject({
    operation: 'help',
    allowed: 1,
    target: external,
  });
  await opened.close();
});

for (const stage of ['preflight', 'selection'] as const)
  test(`R31 RV01 runtime menu revocation after external ${stage} cannot launch`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const destination = new URL(baseURL!).origin;
    const external = destination + '/r31-external-help-fixture';
    const { base, project } = await install(
      page,
      stage === 'preflight' ? external : 'docs/start.html',
    );
    if (stage === 'selection')
      await asset(
        page,
        base,
        'docs/start.html',
        'text/html',
        Buffer.from(`<a href="${external}">External manual</a>`),
      );
    expect(
      (
        await page.request.put(base + '/host-access', {
          data: { revision: 0, policy: { programs: [], folders: [], destinations: [destination] } },
        })
      ).ok(),
    ).toBe(true);
    const profile = {
      id: 'alice',
      name: 'Alice',
      employeeNumber: '',
      email: '',
      validFrom: '2020-01-01T00:00:00.000Z',
      validUntil: null,
      enabled: true,
      menuGrant: 'MAIN',
    };
    expect(
      (
        await page.request.post(base + '/users', {
          data: { ...profile, password: 'runtime password', confirmation: 'runtime password' },
        })
      ).status(),
    ).toBe(201);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    let launches = 0;
    await context.route(external, async (route) => {
      launches++;
      await route.fulfill({ contentType: 'text/html', body: '<h1>Must not open</h1>' });
    });
    try {
      const user = await context.newPage();
      await user.goto('/');
      await user.getByRole('button', { name: '利用者としてログイン' }).click();
      await user.getByLabel('プロジェクトID').fill(project.id);
      await user.getByLabel('利用者ID').fill('alice');
      await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
      await user.getByRole('button', { name: 'ログイン', exact: true }).click();
      const root = user.getByRole('link', { name: 'Manual のヘルプ', exact: true });
      await expect(root).toBeVisible();
      if (stage === 'selection') {
        await root.click();
        await viewer(user).getByRole('button', { name: 'External manual' }).click();
        await expect(viewer(user).getByRole('button', { name: '外部ヘルプを開く' })).toBeVisible();
      }
      await settled(user);
      expect(
        (
          await page.request.put(base + '/users', {
            data: { ...profile, revision: 1, menuGrant: 'OTHER' },
          })
        ).ok(),
      ).toBe(true);
      const checked = user.waitForResponse((response) =>
        response.url().includes('/help/document?'),
      );
      const blank = user.waitForEvent('popup');
      if (stage === 'preflight')
        await pressKey(user.getByLabel('実行メニュー', { exact: true }), 'F1');
      else await viewer(user).getByRole('button', { name: '外部ヘルプを開く' }).click();
      expect((await checked).status()).toBe(401);
      const pending = await blank;
      await expect(
        user.getByRole('heading', { name: '利用者ログイン', exact: true }),
      ).toBeVisible();
      await expect.poll(() => pending.isClosed()).toBe(true);
      expect(launches).toBe(0);
    } finally {
      await context.close();
    }
  });

test('R31 Japanese named CMap renders Unicode and ink using only application build resources', async ({
  page,
  baseURL,
}) => {
  const { base, project } = await install(page, 'docs/japanese.pdf');
  await asset(page, base, 'docs/japanese.pdf', 'application/pdf', await japaneseCMapHelpPdf());
  const local: string[] = [],
    foreign: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!/^https?:$/.test(url.protocol)) return;
    if (url.origin !== new URL(baseURL!).origin) foreign.push(request.url());
    if (url.pathname.startsWith('/assets/vendor/pdfjs/')) local.push(url.pathname);
  });
  await page.goto('/#/projects/' + project.id + '/run');
  await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
  await page.getByRole('link', { name: 'Manual のヘルプ', exact: true }).click();
  const frame = viewer(page).frameLocator('iframe');
  const image = frame.getByAltText('PDF page 1');
  await expect(image).toBeVisible();
  await expect(image).toHaveJSProperty('complete', true);
  const ink = await sharp(await image.screenshot())
    .removeAlpha()
    .stats();
  expect(ink.channels.some((channel) => channel.min < 100 && channel.stdev > 1)).toBe(true);
  await frame.getByText('PDFテキスト 1', { exact: true }).click();
  await expect(frame.getByText('日本語', { exact: true })).toBeVisible();
  await expect(viewer(page).getByRole('alert')).toHaveCount(0);
  expect(local).toContain('/assets/vendor/pdfjs/4.8.69/cmaps/UniJIS-UTF16-H.bcmap');
  expect(local).toContain('/assets/vendor/pdfjs/4.8.69/cmaps/Adobe-Japan1-UCS2.bcmap');
  expect(foreign).toEqual([]);
});

test('R31 RV03 development Vite path renders Japanese and non-embedded Helvetica PDF help', async ({
  browser,
}) => {
  test.setTimeout(90_000);
  // Load the actual config used by both documented dev commands. Only the
  // harness is synthetic: no API/project data or default 4317 server is used.
  const server = await createViteServer({
    configFile: resolve('vite.config.ts'),
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, strictPort: false, watch: null },
    plugins: [
      {
        name: 'r31-dev-pdf-test-harness',
        configResolved(config) {
          // Empty inline proxy objects merge with the real config; disable the
          // resolved proxy explicitly so even an accidental API request is local.
          config.server.proxy = {};
        },
        configureServer(dev) {
          dev.middlewares.use('/__r31-pdf-check', (_request, response) => {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end('<!doctype html><title>R31 development PDF check</title>');
          });
        },
      },
    ],
  });
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {},
  });
  try {
    await server.listen();
    const origin = new URL(server.resolvedUrls!.local[0]!).origin;
    const page = await context.newPage();
    const local: string[] = [],
      unexpected: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (!/^https?:$/.test(url.protocol)) return;
      if (url.origin !== origin || url.pathname.startsWith('/api/')) unexpected.push(request.url());
      if (url.pathname.startsWith('/assets/vendor/pdfjs/')) local.push(url.pathname);
    });
    await page.goto(origin + '/__r31-pdf-check');
    for (const [name, bytes, text] of [
      ['Japanese', await japaneseCMapHelpPdf(), '日本語'],
      ['Helvetica', await pdf(), 'Safe PDF help'],
    ] as const) {
      await page.evaluate(async (base64) => {
        const modulePath = '/src/help-pdf.ts';
        const { renderHelpPdf } = await import(modulePath);
        const { html } = await renderHelpPdf(base64, new AbortController().signal);
        const frame = document.createElement('iframe');
        frame.setAttribute('sandbox', '');
        frame.srcdoc = html;
        frame.style.cssText = 'width:800px;height:500px';
        document.body.replaceChildren(frame);
      }, Buffer.from(bytes).toString('base64'));
      const frame = page.frameLocator('iframe');
      const image = frame.getByAltText('PDF page 1');
      await expect(image, name).toBeVisible();
      await expect(image).toHaveJSProperty('complete', true);
      const ink = await sharp(await image.screenshot())
        .removeAlpha()
        .stats();
      expect(
        ink.channels.some((channel) => channel.min < 100 && channel.stdev > 1),
        name,
      ).toBe(true);
      await frame.getByText('PDFテキスト 1', { exact: true }).click();
      await expect(frame.getByText(text, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => '__helpScriptRan' in window)).toBe(false);
    }
    expect(local).toContain('/assets/vendor/pdfjs/4.8.69/cmaps/UniJIS-UTF16-H.bcmap');
    expect(local).toContain('/assets/vendor/pdfjs/4.8.69/cmaps/Adobe-Japan1-UCS2.bcmap');
    expect(local).toContain(
      '/assets/vendor/pdfjs/4.8.69/standard_fonts/LiberationSans-Regular.ttf',
    );
    expect(unexpected).toEqual([]);
    const unlisted = await context.request.get(origin + '/assets/vendor/pdfjs/4.8.69/unlisted');
    expect(unlisted.status()).toBe(404);
    expect(await unlisted.body()).toHaveLength(0);
  } finally {
    await context.close();
    await server.close();
  }
});

for (const failure of ['missing-font', 'missing-bundled-map'] as const)
  test(`R31 PDF ${failure} refuses incomplete pages and retains download without external fallback`, async ({
    page,
    baseURL,
  }) => {
    const { base, project } = await install(page, 'docs/incomplete.pdf');
    await asset(
      page,
      base,
      'docs/incomplete.pdf',
      'application/pdf',
      failure === 'missing-font' ? await incompleteFontHelpPdf() : await japaneseCMapHelpPdf(),
    );
    if (failure === 'missing-bundled-map')
      await page.route('**/assets/vendor/pdfjs/4.8.69/cmaps/UniJIS-UTF16-H.bcmap', (route) =>
        route.fulfill({ status: 404, body: '' }),
      );
    const foreign: string[] = [];
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (/^https?:$/.test(url.protocol) && url.origin !== new URL(baseURL!).origin)
        foreign.push(request.url());
    });
    await page.goto('/#/projects/' + project.id + '/run');
    await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
    await page.getByRole('link', { name: 'Manual のヘルプ', exact: true }).click();
    await expect(viewer(page).getByRole('alert')).toContainText(
      failure === 'missing-font' ? 'フォント' : 'CMap: UniJIS-UTF16-H',
    );
    await expect(viewer(page).locator('iframe')).toHaveCount(0);
    await expect(
      viewer(page).getByRole('link', { name: '資料をダウンロード', exact: true }),
    ).toBeVisible();
    await settled(page);
    expect(foreign).toEqual([]);
  });

for (const imported of [false, true])
  test(`R31 ${imported ? 'native imported file URL' : 'authored absolute path'} host help uses canonical folders and admitted menu grants`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const folder = join(e2eDataRoot(), '.r31-help-' + (imported ? 'imported' : 'authored'));
    mkdirSync(folder);
    const context = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      writeFileSync(
        join(folder, 'start.html'),
        '<h1>Host start</h1><a href="next.html">Host next</a><a href="manual.pdf">Host PDF</a><a href="../outside.html">Outside folder</a>',
      );
      writeFileSync(join(folder, 'next.html'), '<h1>Host next</h1>');
      writeFileSync(join(folder, 'manual.pdf'), await pdf());
      const { base, project } = await install(
        page,
        imported ? pathToFileURL(join(folder, 'start.html')).href : join(folder, 'start.html'),
        imported,
      );
      await page.goto('/#/projects/' + project.id + '/run');
      await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
      await expect(page.getByRole('alert').filter({ hasText: 'allowed folders' })).toBeVisible();
      expect(
        (
          await page.request.put(base + '/host-access', {
            data: { revision: 0, policy: { programs: [], destinations: [], folders: [folder] } },
          })
        ).ok(),
      ).toBe(true);
      await reloadSettled(page);
      await page.getByLabel('実行メニュー', { exact: true }).selectOption('MAIN');
      await page.getByRole('link', { name: 'Manual のヘルプ', exact: true }).click();
      await expect(
        viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Host start' }),
      ).toBeVisible();
      await viewer(page).getByRole('button', { name: 'Outside folder' }).click();
      await expect(viewer(page).getByRole('alert')).toContainText('allowed folders');
      await viewer(page).getByRole('button', { name: 'Host next' }).click();
      await expect(
        viewer(page).frameLocator('iframe').getByRole('heading', { name: 'Host next' }),
      ).toBeVisible();
      await viewer(page).getByRole('button', { name: 'ヘルプを閉じる' }).click();
      expect(
        (
          await page.request.post(base + '/users', {
            data: {
              id: 'alice',
              name: 'Alice',
              employeeNumber: '',
              email: '',
              validFrom: '2020-01-01T00:00:00.000Z',
              validUntil: null,
              enabled: true,
              menuGrant: 'MAIN',
              password: 'runtime password',
              confirmation: 'runtime password',
            },
          })
        ).status(),
      ).toBe(201);
      const user = await context.newPage();
      await user.goto('/');
      await user.getByRole('button', { name: '利用者としてログイン' }).click();
      await user.getByLabel('プロジェクトID').fill(project.id);
      await user.getByLabel('利用者ID').fill('alice');
      await user.getByLabel('パスワード', { exact: true }).fill('runtime password');
      const helpRead = user.waitForResponse((response) =>
        response.url().includes('/help/document?menu=MAIN'),
      );
      await user.getByRole('button', { name: 'ログイン', exact: true }).click();
      const headers = await (await helpRead).request().allHeaders();
      await expect(user.getByRole('link', { name: 'Manual のヘルプ', exact: true })).toBeVisible();
      await pressKey(user.getByLabel('実行メニュー', { exact: true }), 'F1');
      await expect(
        viewer(user).frameLocator('iframe').getByRole('heading', { name: 'Host start' }),
      ).toBeVisible();
      const denied = await context.request.get(
        base + '/execute/presentation/help/document?menu=OTHER',
        {
          headers: {
            origin: new URL(baseURL!).origin,
            'x-xtea-runtime-lifetime': headers['x-xtea-runtime-lifetime']!,
            'x-xtea-tab': headers['x-xtea-tab'] ?? '',
          },
        },
      );
      expect(denied.status()).toBe(404);
      await viewer(user).getByRole('button', { name: 'Host PDF', exact: true }).click();
      await expect(viewer(user).frameLocator('iframe').getByAltText('PDF page 1')).toBeVisible();
      expect(await user.evaluate(() => '__helpScriptRan' in window)).toBe(false);
      await viewer(user).getByRole('button', { name: '最初のヘルプに戻る' }).click();
      await expect(
        viewer(user).getByRole('button', { name: 'Host next', exact: true }),
      ).toBeVisible();
      expect((await context.request.get(base + '/host-access')).status()).toBe(403);
      expect(
        (
          await page.request.put(base + '/host-access', {
            data: { revision: 1, policy: { programs: [], destinations: [], folders: [] } },
          })
        ).ok(),
      ).toBe(true);
      await viewer(user).getByRole('button', { name: 'Host next' }).click();
      await expect(viewer(user).getByRole('alert')).toContainText('allowed folders');
      await pressKey(viewer(user).getByRole('button', { name: 'ヘルプを閉じる' }), 'Escape');
      await user.getByRole('button', { name: 'ログアウト', exact: true }).click();
    } finally {
      await context.close();
      rmSync(folder, { recursive: true, force: true });
    }
  });
