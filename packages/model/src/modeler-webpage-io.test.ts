import { expect, test } from 'vitest';
import { modelDocumentSchema, newDocument } from './application';
import { newNativeDefinition, nativeDefinitionsOf } from './native-definitions';
import { saveDesignFunction } from './modeler-design-functions';
import {
  copyWebPage,
  deleteWebPage,
  moveWebField,
  saveWebField,
  saveWebPage,
  webFields,
  webPages,
} from './modeler-webpage-io';
import { resolveContent } from './project-content';

const fresh = () =>
  saveDesignFunction(newDocument('design', 'doc', 'Design'), {
    ID: 'F',
    Name: 'Function',
    FunctionTypeID: '',
    Descriptions: '',
    DocFile: '',
  });
const values = {
  ID: '1',
  Name: 'Page',
  SortKey: '0010',
  Descriptions: 'description',
  FileName: 'nested/page.html',
};
test('WebPage and fields edit, copy with distinct canonical identity, task dependency guards', () => {
  let doc = saveWebPage(fresh(), 0, values);
  const page = webPages(doc, 0)[0]!;
  doc = saveWebField(doc, 0, page.id, {
    Name: 'First',
    Label: 'Label',
    IOType: 'INPUT',
    Descriptions: 'detail',
    SortKey: '0010',
  });
  doc = saveWebField(doc, 0, page.id, {
    Name: 'Last',
    Label: 'Tail',
    IOType: 'OUTPUT',
    Descriptions: '',
    SortKey: '9998',
  });
  const original = webFields(doc, page.id);
  expect(original.map((e) => e.attributes.SortKey)).toEqual(['0010', '9998']);
  doc = copyWebPage(doc, 0, page.id, '2');
  const copied = webPages(doc, 0).find((e) => e.attributes.ID === '2')!;
  expect(copied.id).not.toBe(page.id);
  expect(webFields(doc, copied.id).map((e) => e.id)).not.toEqual(original.map((e) => e.id));
  doc = moveWebField(doc, 0, copied.id, webFields(doc, copied.id)[0]!.id, 1);
  expect(webFields(doc, page.id).map((e) => e.attributes.Name)).toEqual(['First', 'Last']);
  expect(
    webFields(doc, copied.id).find((e) => e.attributes.Name === 'Last')!.attributes.SortKey,
  ).toBe('9998');
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        newNativeDefinition('Task', '\u0024system', { ID: 'T' }),
      ],
    },
  };
  const task = nativeDefinitionsOf(doc).entries.at(-1)!;
  const action = newNativeDefinition('TaskAction', task.id, { Label: 'action' });
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        action,
        newNativeDefinition('TaskFunctionIO', action.id, { FunctionID: 'F', IOID: '1' }),
      ],
    },
  };
  expect(() => deleteWebPage(doc, 0, page.id)).toThrow('参照');
  expect(() => saveWebPage(doc, 0, { ...values, ID: 'renamed' }, page.id)).toThrow('参照');
  expect(webPages(deleteWebPage(doc, 0, copied.id), 0)).toHaveLength(1);
});
test('malformed imported fields visible; reserved tail; safe content references', () => {
  let doc = saveWebPage(fresh(), 0, values);
  const page = webPages(doc, 0)[0]!;
  doc = {
    ...doc,
    nativeDefinitions: {
      format: 1,
      entries: [
        ...nativeDefinitionsOf(doc).entries,
        newNativeDefinition('IOWebPageField', page.id, {
          Name: 'broken',
          IOType: 'ALIEN',
          SortKey: 'oops',
        }),
      ],
    },
  };
  expect(webFields(doc, page.id)[0]?.attributes.IOType).toBe('ALIEN');
  expect(resolveContent('nested/page.html')).toEqual({ status: 'asset', path: 'nested/page.html' });
  expect(resolveContent('../shared.png', 'nested/page.html')).toEqual({
    status: 'asset',
    path: 'shared.png',
  });
  for (const input of [
    '../private',
    'nested/%2e%2e/private',
    'nested/%252e%252e/private',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'C:\\secret',
    '//evil',
    'https://u:p@example.org/',
  ])
    expect(resolveContent(input).status).toBe('blocked');
  expect(resolveContent('https://example.org/a').status).toBe('external');
});

test('normal fields reorder with 0010 increments; reserved tail and edits survive reparse', () => {
  let doc = saveWebPage(fresh(), 0, values);
  const pageId = webPages(doc, 0)[0]!.id;
  for (const [name, sort] of [
    ['A', ''],
    ['B', ''],
    ['C', ''],
    ['tail', '9991'],
  ] as const)
    doc = saveWebField(doc, 0, pageId, {
      Name: name,
      Label: name,
      IOType: 'INPUT',
      Descriptions: '',
      SortKey: sort,
    });
  expect(webFields(doc, pageId).map((f) => [f.attributes.Name, f.attributes.SortKey])).toEqual([
    ['A', '0010'],
    ['B', '0020'],
    ['C', '0030'],
    ['tail', '9991'],
  ]);
  const b = webFields(doc, pageId).find((f) => f.attributes.Name === 'B')!;
  doc = moveWebField(doc, 0, pageId, b.id, -1);
  expect(webFields(doc, pageId).map((f) => [f.attributes.Name, f.attributes.SortKey])).toEqual([
    ['B', '0010'],
    ['A', '0020'],
    ['C', '0030'],
    ['tail', '9991'],
  ]);
  doc = saveWebField(
    doc,
    0,
    pageId,
    {
      Name: 'B edited',
      Label: 'renamed',
      IOType: 'REQUIRED',
      Descriptions: 'new',
      SortKey: '0010',
    },
    b.id,
  );
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(webFields(saved, pageId).map((f) => [f.attributes.Name, f.attributes.SortKey])).toEqual([
    ['B edited', '0010'],
    ['A', '0020'],
    ['C', '0030'],
    ['tail', '9991'],
  ]);
  expect(webFields(saved, pageId)[0]!.attributes).toMatchObject({
    Label: 'renamed',
    IOType: 'REQUIRED',
    Descriptions: 'new',
  });
});
