import { expect, test } from 'vitest';
import {
  assetPath,
  assetIdentity,
  resolveAsset,
  assetReference,
  assetDiagnostics,
  resolvePrintFont,
} from './project-assets';
import { applicationSchema, newDocument, modelFunctionSchema } from './application';

test('PDF font diagnostics and renderer share explicit supported encodings/types without host substitution', () => {
  const assets = [{ path: 'fonts/body.ttf', kind: 'font' as const, mime: 'font/ttf' }];
  expect(resolvePrintFont('Helvetica', 'Cp1252', [])).toEqual({
    status: 'standard',
    name: 'Helvetica',
  });
  expect(resolvePrintFont('<CURRENT>\\fonts\\body.ttf', 'Identity-H', assets)).toEqual({
    status: 'asset',
    path: 'fonts/body.ttf',
  });
  expect(resolvePrintFont('fonts/body.ttf', 'Cp1252', assets).status).toBe('unsupported');
  expect(resolvePrintFont('Helvetica', 'Identity-H', []).status).toBe('unsupported');
  expect(
    resolvePrintFont('fonts/body.ttf', 'Identity-H', [{ ...assets[0]!, mime: 'font/collection' }])
      .status,
  ).toBe('unsupported');
  expect(
    resolvePrintFont('fonts/body.ttf', 'Identity-H', [{ ...assets[0]!, kind: 'attachment' }])
      .status,
  ).toBe('unsupported');
  expect(resolvePrintFont('HeiseiMin-W3', 'UniJIS-UCS2-H', []).status).toBe('missing');
  expect(resolvePrintFont('../fonts/body.ttf', 'Identity-H', assets).status).toBe('blocked');
  expect(resolvePrintFont('fonts/BODY.ttf', 'Identity-H', assets).status).toBe('ambiguous');
});

test('CURRENT and both native separators refer to project namespace, never cwd', () => {
  expect(assetPath('logo.png', '<CURRENT>\\images')).toBe('images/logo.png');
  expect(assetPath('.\\logo.png', 'images')).toBe('images/logo.png');
  expect(assetPath('<CURRENT>/files/a.txt', 'images')).toBe('files/a.txt');
  expect(assetPath('photo.png')).toBe('photo.png');
  for (const path of [
    '../x',
    'a/../x',
    'a/../../x',
    '/x',
    '//server/x',
    '\\\\server\\x',
    'C:\\x',
    'file:///x',
    'https://x',
    '%2e%2e/x',
    '%252fetc',
    'a\u0000b',
    'CON',
    'a.',
    'a ',
    'x/<CURRENT>/a',
    '<CURRENT>images/x',
    'bad\ud800name',
  ])
    expect(assetPath(path), path).toBeUndefined();
  expect(assetPath('x', 'https://host/images')).toBeUndefined();
});
test('missing and duplicate/case/Unicode ambiguity are explicit', () => {
  expect(resolveAsset('x', []).status).toBe('missing');
  expect(resolveAsset('x', [{ path: 'x' }])).toEqual({ status: 'resolved', path: 'x' });
  expect(resolveAsset('x', [{ path: 'X' }]).status).toBe('ambiguous');
  expect(resolveAsset('x', [{ path: 'x' }, { path: 'X' }]).status).toBe('ambiguous');
  expect(resolveAsset('é', [{ path: 'é' }, { path: 'e\u0301' }]).status).toBe('ambiguous');
  expect(resolveAsset('https://host/x', []).status).toBe('blocked');
});
test('legacy canonical identities are inert and only resolve against the supplied inventory (RV-I07-05)', () => {
  for (const path of [
    'con.html',
    'aux/files/prn.txt',
    'files/trailing ',
    'files/<old>.html',
    '<CURRENT>/literal.html',
    '<CURRENT>literal.txt',
  ]) {
    expect(assetIdentity(path), path).toBe(path);
    expect(assetPath(path), path).not.toBe(path);
    expect(resolveAsset(path, [{ path }]), path).toEqual({ status: 'resolved', path });
    expect(resolveAsset(path, []).status, path).not.toBe('resolved');
  }
  const assets = [{ path: 'aux/files/prn.txt' }];
  expect(resolveAsset('.\\prn.txt', assets, '<CURRENT>\\aux\\files')).toEqual({
    status: 'resolved',
    path: assets[0]!.path,
  });
  expect(resolveAsset('<CURRENT>\\aux\\files\\prn.txt', assets, 'ignored')).toEqual({
    status: 'resolved',
    path: assets[0]!.path,
  });
  expect(resolveAsset('con.html', [{ path: 'CON.html' }]).status).toBe('ambiguous');
  expect(resolveAsset('con.html', [{ path: 'con.html' }, { path: 'CON.html' }]).status).toBe(
    'ambiguous',
  );
  for (const path of [
    '../con.html',
    'a/../con.html',
    '/con.html',
    'C:\\con.html',
    '\\\\host\\con.html',
    'https://host/con.html',
    '%2e%2e/con.html',
    'bad\u0000name',
    'bad\ud800name',
  ]) {
    expect(assetIdentity(path), path).toBeUndefined();
    // Even a malicious inventory cannot turn an unsafe reference into a read.
    expect(resolveAsset(path, [{ path }]).status, path).toBe('blocked');
  }
});

test('RV-09 inventory-bound reverse references use the same legacy folder semantics as resolution', () => {
  const assets = [
    { path: 'aux/files/photo.png' },
    { path: 'aux/files/nested/prn.png' },
    { path: 'files/outside.png' },
  ];
  for (const folder of [
    '<CURRENT>\\aux\\files',
    '<CURRENT>/aux/files/',
    'aux/files',
    './aux/files',
  ]) {
    expect(assetReference(assets[0]!.path, assets, folder)).toBe('photo.png');
    expect(assetReference(assets[1]!.path, assets, folder)).toBe('nested/prn.png');
    expect(assetReference(assets[2]!.path, assets, folder)).toBeUndefined();
    expect(assetPath('photo.png', folder)).toBeUndefined(); // new uploads stay strict
    expect(assetReference('aux/files/missing.png', assets, folder)).toBeUndefined();
  }
  expect(
    assetReference('aux/files/photo.png', [{ path: 'aux/files/PHOTO.png' }], 'aux/files'),
  ).toBeUndefined();
  expect(
    assetReference(
      'aux/files/photo.png',
      [...assets, { path: 'aux/files/PHOTO.png' }],
      'aux/files',
    ),
  ).toBeUndefined();
  for (const folder of [
    '../aux/files',
    'https://host/aux/files',
    'C:\\aux\\files',
    '/aux/files',
    '<CURRENT>aux/files',
  ])
    expect(assetReference(assets[0]!.path, assets, folder)).toBeUndefined();
});

test('RV-10 reverse references escape literal CURRENT prefixes only after exact inventory resolution', () => {
  for (const folder of ['images', '<CURRENT>\\images', 'aux/files']) {
    const base = folder === 'aux/files' ? folder : 'images';
    const assets = [
      { path: base + '/<CURRENT>photo.png' },
      { path: base + '/<CURRENT>/photo.png' },
      { path: base + '/ordinary.png' },
      { path: 'photo.png' }, // A CURRENT expression must not select this different identity.
    ];
    for (const filename of ['<CURRENT>photo.png', '<CURRENT>/photo.png']) {
      const path = base + '/' + filename;
      const reference = './' + filename;
      expect(resolveAsset(reference, assets, folder)).toEqual({ status: 'resolved', path });
      expect(assetReference(path, assets, folder)).toBe(reference);
      expect(assetPath(reference, folder)).toBeUndefined(); // no new legacy-only uploads
      expect(assetReference(path, [], folder)).toBeUndefined();
      expect(
        assetReference(path, [...assets, { path: path.toUpperCase() }], folder),
      ).toBeUndefined();
    }
    expect(assetReference(base + '/ordinary.png', assets, folder)).toBe('ordinary.png');
    expect(assetReference('photo.png', assets, folder)).toBeUndefined();
  }
  const path = 'images/<CURRENT>é.png';
  expect(
    assetReference(path, [{ path }, { path: path.normalize('NFD') }], 'images'),
  ).toBeUndefined();
  for (const path of [
    'images/../secret.png',
    'images/https://host/photo.png',
    'images/<CURRENT>/../secret.png',
    'images/%2e%2e/photo.png',
  ])
    expect(assetReference(path, [{ path }], 'images'), path).toBeUndefined();
});

test.each(['XF290', 'XF390'])(
  'legacy %s phrases use the effective editor fallback, explicit deletion wins (RV-I07-03)',
  (type) => {
    const doc = newDocument('runtime', 'legacy', 'Legacy');
    doc.functions = [
      modelFunctionSchema.parse({
        id: 'PRINT',
        name: 'Print',
        type,
        table: '',
        group: '',
        description: '',
        columns: [],
        fields: [],
        filters: [],
        buttons: [],
        scripts: [],
        attributes: {},
      }),
    ];
    doc.sourceTree = JSON.stringify({
      id: 'root',
      name: 'System',
      attributes: {},
      children: [
        {
          id: 'fn',
          name: 'Function',
          attributes: { ID: 'PRINT' },
          children: [
            {
              id: 'phrase',
              name: type === 'XF290' ? 'Phrase' : 'HeaderPhrase',
              attributes: { Value: '&Image(missing.png;0;0;1;1)' },
              children: [],
              text: '',
            },
          ],
          text: '',
        },
      ],
      text: '',
    });
    const definition = applicationSchema.parse({
      formatVersion: 2,
      documents: [doc],
      mappings: [],
    });
    expect(
      assetDiagnostics(definition, []).some(
        (entry) => entry.reference === 'missing.png' && entry.status === 'missing',
      ),
    ).toBe(true);
    definition.documents[0]!.functions[0]!.phrases = [];
    expect(
      assetDiagnostics(definition, []).some((entry) => entry.reference === 'missing.png'),
    ).toBe(false);
  },
);
test('image phrase token boundaries trim like XF290:615-624 / XF390:1127-1136 (RV-I07-04)', () => {
  const doc = newDocument('runtime', 'R', 'Runtime');
  doc.attributes.ImageFileFolder = 'images';
  doc.attributes.Phrase = '&Image( logo.png ;0;0;20;20)&Image(\u00a0logo.png\u00a0;0;0;1;1)';
  const result = assetDiagnostics({ formatVersion: 2, documents: [doc], mappings: [] }, [
    { path: 'images/logo.png' },
    { path: 'images/\u00a0logo.png\u00a0' },
  ]);
  expect(result).toContainEqual(
    expect.objectContaining({ reference: 'logo.png', status: 'resolved' }),
  );
  expect(result).toContainEqual(
    expect.objectContaining({ reference: '\u00a0logo.png\u00a0', status: 'resolved' }),
  );
  // Ordinary paths are not phrase tokens: do not silently strip significant spaces.
  expect(resolveAsset('logo.png ', [{ path: 'images/logo.png' }], 'images').status).toBe('blocked');
});

test('font definitions and report image references are inspected without claiming byte/glyph validation', () => {
  const doc = newDocument('runtime', 'runtime', 'Runtime');
  doc.attributes.ImageFileFolder = '<CURRENT>\\images';
  doc.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      {
        id: 'font',
        attributes: {
          ID: 'Body',
          FontName: 'Original',
          PDFFontName: 'fonts/body.ttf',
          PDFEncoding: 'Identity-H',
          Future: 'keep',
        },
      },
    ],
  };
  doc.attributes.FuturePhrase = '&Image(logo.png;0;0;20;20)&DataSourceImage(T.PHOTO;0;0;1;1)';
  const definition = applicationSchema.parse({ formatVersion: 2, documents: [doc], mappings: [] });
  const before = structuredClone(definition);
  const result = assetDiagnostics(definition, [
    { path: 'images/logo.png' },
    { path: 'fonts/body.ttf' },
  ]);
  expect(
    result.some((entry) => entry.reference === 'logo.png' && entry.status === 'resolved'),
  ).toBe(true);
  expect(
    result.some((entry) => entry.reference === 'fonts/body.ttf' && entry.status === 'resolved'),
  ).toBe(true);
  expect(
    result.some((entry) => entry.status === 'configured' && entry.reference.includes('Identity-H')),
  ).toBe(true);
  expect(result.some((entry) => entry.status === 'dynamic')).toBe(true);
  expect(definition).toEqual(before);
});
