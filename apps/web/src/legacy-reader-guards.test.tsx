// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  addSubsystem,
  createTable,
  newDocument,
  newFunction,
  newDetail,
  type ModelDocument,
} from '@xtea/model';
import { exportLegacyDocumentXml } from '../../../packages/legacy-import/src/index';
import { ButtonEditor } from './ButtonEditor';
import {
  PhraseEditor,
  FunctionAttributeControl,
  FunctionAttributeEditor,
} from './FunctionAttributeEditor';

afterEach(cleanup);
function runtime(type: string) {
  let document = addSubsystem(
    newDocument('runtime', 'ui-runtime', 'UI runtime'),
    'UI',
    'Application',
  )!;
  document = createTable(document, 'UI').document;
  document.functions = [newFunction('F', document.tables[0]!, type)];
  return document;
}

test('guard audit: the actual ButtonEditor add/edit/clear path exports complete numbers and rejects unreadable blanks', () => {
  let current!: ModelDocument;
  function Harness() {
    const [document, setDocument] = useState(() => runtime('XF100'));
    current = document;
    return (
      <ButtonEditor
        title="Buttons"
        functionType="XF100"
        buttons={document.functions[0]!.buttons}
        onChange={(buttons) =>
          setDocument({ ...document, functions: [{ ...document.functions[0]!, buttons }] })
        }
      />
    );
  }
  const view = render(<Harness />);
  fireEvent.click(view.getByRole('button', { name: /^ボタンを追加$/ }));
  // The Web permits an editable incomplete draft; the original parses Number on selection.
  expect(() => exportLegacyDocumentXml(current)).toThrow('Number');
  fireEvent.change(view.getByLabelText('ボタン番号'), { target: { value: '2' } });
  expect(exportLegacyDocumentXml(current)).toContain('Number="2"');
  fireEvent.change(view.getByLabelText('ボタン番号'), { target: { value: '' } });
  expect(() => exportLegacyDocumentXml(current)).toThrow('Number');
});

for (const type of ['XF290', 'XF390'])
  test(`guard audit: actual ${type} phrase add/edit/clear uses reader-compatible defaults`, () => {
    let current!: ModelDocument;
    function Harness() {
      const [document, setDocument] = useState(() => runtime(type));
      current = document;
      return (
        <PhraseEditor
          document={document}
          fn={document.functions[0]!}
          onChange={(fn) => setDocument({ ...document, functions: [fn] })}
        />
      );
    }
    const view = render(<Harness />);
    fireEvent.click(view.getByRole('button', { name: /^句を追加$/ }));
    expect(exportLegacyDocumentXml(current)).toContain('FontSize="12"');
    fireEvent.change(view.getByLabelText('句 1 FontSize'), { target: { value: '' } });
    expect(() => exportLegacyDocumentXml(current)).toThrow('FontSize');
    fireEvent.change(view.getByLabelText('句 1 FontSize'), { target: { value: '12' } });
    fireEvent.change(view.getByLabelText('句 1 Block'), { target: { value: '' } });
    expect(() => exportLegacyDocumentXml(current)).toThrow('Block');
  });

test('guard audit: actual header-table edits require a real table and its unconditional native PK fallback', () => {
  let current!: ModelDocument;
  function Harness() {
    const [document, setDocument] = useState(() => runtime('XF300'));
    current = document;
    return (
      <FunctionAttributeEditor
        fn={document.functions[0]!}
        onChange={(fn) => setDocument({ ...document, functions: [fn] })}
      />
    );
  }
  const view = render(<Harness />);
  expect(() => exportLegacyDocumentXml(current)).not.toThrow();
  const id = current!.tables[0]!.id;
  fireEvent.change(view.getByLabelText('機能属性 HeaderTable'), { target: { value: '' } });
  expect(() => exportLegacyDocumentXml(current)).toThrow(/missing table/);
  fireEvent.change(view.getByLabelText('機能属性 HeaderTable'), { target: { value: id } });
  expect(() => exportLegacyDocumentXml(current)).not.toThrow();
  const broken = structuredClone(current!);
  broken.tables[0]!.keys = [];
  expect(() => exportLegacyDocumentXml(broken)).toThrow('PK fallback');
});

test('guard audit: actual detail font controls allow native caption fallback and reject missing/fractional required size', () => {
  let current!: ModelDocument;
  function Harness() {
    const [document, setDocument] = useState(() => {
      const doc = runtime('XF390');
      doc.functions[0]!.details = [newDetail('rows', doc.tables[0]!, doc.tables[0]!)];
      return doc;
    });
    current = document;
    return (
      <>
        {['FontSize', 'CaptionFontSize'].map((name) => (
          <FunctionAttributeControl
            key={name}
            name={name}
            label={name}
            value={document.functions[0]!.details[0]!.attributes[name] ?? ''}
            onChange={(value) => {
              const next = structuredClone(document);
              next.functions[0]!.details[0]!.attributes[name] = value;
              setDocument(next);
            }}
          />
        ))}
      </>
    );
  }
  const view = render(<Harness />);
  expect(() => exportLegacyDocumentXml(current)).toThrow('FontSize');
  fireEvent.change(view.getByLabelText('FontSize'), { target: { value: '12' } });
  expect(() => exportLegacyDocumentXml(current)).not.toThrow();
  fireEvent.change(view.getByLabelText('CaptionFontSize'), { target: { value: '12.5' } });
  expect(() => exportLegacyDocumentXml(current)).toThrow('CaptionFontSize');
  fireEvent.change(view.getByLabelText('CaptionFontSize'), { target: { value: '' } });
  expect(() => exportLegacyDocumentXml(current)).not.toThrow();
});
