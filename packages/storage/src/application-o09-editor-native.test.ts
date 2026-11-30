import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  definitionHistory,
  recordDefinition,
  travelDefinition,
  newDocument,
  newFunction,
  newTable,
  type XmlNode,
} from '@xtea/model';
import { exportLegacyDocumentXml } from '@xtea/legacy-import';
import { parseXml } from '../../legacy-import/src/xml';
import reference from '../../../docs/inventory/editor-outcomes-1113b-reference.json';
import historical from '../../../docs/inventory/editor-script-syntax-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import {
  editorInput,
  o09NativeEditorDefinition,
  o09EditorWebCounterpart,
  importEditorXml,
} from '../../../tests/fixtures/o09-editor-native';
import {
  editO09Definition,
  invalidO09Definition,
  o09EditorProjection,
  type O09EditorItem,
} from '../../../tests/fixtures/o09-editor-outcomes';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { checkScriptSyntax, syntaxSelection } from './application-script-syntax';
const input = editorInput();
/** Only XML formatting whitespace and root owner-group placement are nonsemantic here;
 * every attribute, unknown subtree, meaningful text, child order and ID remains checked. */
function semantic(node: XmlNode): unknown {
  const children = node.children.map((child) => semantic(child));
  if (node.name === 'System')
    children.sort((a, b) => {
      const key = (value: unknown) => {
        const n = value as { name: string; attributes: Record<string, string> };
        return n.name + ':' + (n.attributes.ID ?? '');
      };
      return key(a).localeCompare(key(b));
    });
  return {
    name: node.name,
    attributes: node.attributes,
    text: /^\s*$/.test(node.text) ? '' : node.text,
    children,
  };
}
test('W15 native Editor source/inputs and prefix/choice boundaries stay qualified, not full activation', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  for (const side of ['binary', 'pinned'] as const) {
    expect(reference[side].editorDefinitions).toHaveLength(12);
    expect(reference[side].editorSyntax).toHaveLength(15);
    for (const item of reference[side].editorDefinitions)
      for (const state of item.states) {
        expect(state.error).toBe('');
        expect(state.loadError).toBe('java.awt.HeadlessException');
        expect(state.loadStack).toContain(
          'xeadEditor.Editor.setupMainTreeModelWithCurrentFileName',
        );
        expect(state.nativeSystemNodeCreated).toBe(true);
        expect(state.activationCompleted).toBe(false);
      }
    for (const boundary of reference[side].editorSaveBoundaries) {
      expect(boundary.error).toBe('');
      expect(boundary.choiceOptions).toBe('[保存する, 別名で保存, 保存しない]');
      expect(boundary.choiceStack).toContain('xeadEditor.Editor.saveFileWithCurrentFileName');
      expect(boundary.xml.includes('ConcurrentWinner')).toBe(boundary.choice === '2');
    }
  }
});
for (const item of reference.binary.editorDefinitions)
  test(`W15 saved semantic Editor definition ${item.id}`, () => {
    const captured = input.cases.find((c) => c.id === item.id)!,
      definition = o09NativeEditorDefinition(item.imported),
      sourceTree = definition.documents[0]!.sourceTree,
      store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-editor-native-'))),
      id = store.create({ name: 'Editor semantics' }).id;
    store.saveApplication(id, 0, definition);
    const before = store.application(id),
      original = before.definition.documents[0]!,
      changed = editO09Definition(original, item.item as O09EditorItem),
      history = recordDefinition(definitionHistory(original), changed),
      undo = travelDefinition(history, 'undo'),
      redo = travelDefinition(undo, 'redo');
    expect(() =>
      store.saveApplication(id, 1, {
        ...definition,
        documents: [invalidO09Definition(changed, item.item as O09EditorItem)],
      }),
    ).toThrow();
    expect(store.application(id)).toEqual(before);
    const saved = store.saveApplication(id, 1, { ...definition, documents: [changed] }),
      states = {
        before: original,
        edited: saved.definition.documents[0]!,
        undo: undo.present,
        redo: redo.present,
      };
    for (const side of ['binary', 'pinned'] as const) {
      const native = reference[side].editorDefinitions.find((c) => c.id === item.id)!;
      for (const state of native.states) {
        const source = captured.states.find((s) => s.kind === state.kind)!;
        expect(
          semantic(parseXml(exportLegacyDocumentXml(states[state.kind as keyof typeof states]))),
        ).toEqual(semantic(o09EditorWebCounterpart(source.xml, sourceTree)));
        expect(semantic(parseXml(state.xml))).toEqual(semantic(parseXml(source.xml)));
        expect(semantic(parseXml(state.parsedXml!))).toEqual(semantic(parseXml(source.xml)));
        expect(
          o09EditorProjection(importEditorXml(state.parsedXml!), item.item as O09EditorItem),
        ).toEqual(
          o09EditorProjection(
            states[state.kind as keyof typeof states],
            item.item as O09EditorItem,
          ),
        );
      }
    }
    const winner = store.application(id);
    expect(() => store.saveApplication(id, 1, definition)).toThrow('別の画面');
    expect(store.application(id)).toEqual(winner);
  });
for (const item of reference.binary.editorSyntax)
  test(`W15 actual checker and runtime-position consumer ${item.id}`, async () => {
    const source = input.scripts.find((s) => s.id === item.id)!;
    expect(item.script).toBe(source.script);
    const checked = await checkScriptSyntax(source.script);
    expect(checked.status).toBe(item.nativeValid ? 'valid' : 'invalid');
    const old = historical.cases.find((c) => c.id === item.id)!;
    expect(old.editorMessage === '').toBe(item.nativeValid);
    expect(old.utf16Length).toBe(source.script.length);
    expect(old.codePoints).toBe([...source.script].length);
    expect(old.nashorn.lineNumber).toBe(item.line);
    expect(old.nashorn.columnNumber).toBe(item.column);
    for (const side of ['binary', 'pinned'] as const) {
      const native = reference[side].editorSyntax.find((c) => c.id === item.id)!;
      expect(native.script).toBe(source.script);
      expect(native.nativeValid).toBe(item.nativeValid);
      expect(native.evaluated).toBe(false);
    }
    if (checked.status === 'invalid') {
      expect(checked.line).toBe(item.line);
      expect(syntaxSelection(source.script, checked.line, checked.column)).toEqual({
        selectionStart: checked.selectionStart,
        selectionEnd: checked.selectionEnd,
      });
      expect(checked.selectionStart).toBeGreaterThanOrEqual(0);
      expect(checked.selectionEnd).toBeLessThanOrEqual(source.script.length);
      const document = newDocument('runtime', 'SyntaxRuntime', 'Syntax runtime'),
        fn = newFunction('Syntax_Runtime', newTable('Unused', 'Unused'), 'XF000');
      fn.table = '';
      fn.fields = [];
      fn.scripts = [
        {
          id: 'captured',
          name: 'captured-' + item.id,
          event: 'execute',
          phase: '',
          attributes: {},
          text: source.script,
        },
      ];
      document.functions = [fn];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'o09-syntax-runtime-'))),
        id = store.create({ name: 'Actual runtime diagnostics' }).id;
      try {
        const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
        const prior = structuredClone(definition);
        prior.documents[0]!.functions[0]!.scripts[0]!.text = 'void 0;';
        store.saveApplication(id, 0, prior);
        store.applyApplication(id, 1, document.id);
        const draft = store.saveApplication(id, 1, definition);
        expect(draft.issues.some((entry) => entry.code === 'start-script')).toBe(false);
        const inspected = await store.inspectApplicationPlan(id, document.id);
        const issue = inspected.blockingIssues.find((entry) => entry.code === 'start-script')!;
        expect(issue.message).toContain('captured-' + item.id);
        expect(issue.message).toContain(`${checked.line}:${checked.column}`);
        // Deep input can exhaust the synchronous parser stack. Publication
        // still fails closed and identifies the rule; the Editor locates it.
        expect(() => store.applyApplication(id, 2, document.id)).toThrow('captured-' + item.id);
        // Simulate an older active revision, which still needs the entry guard.
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
            JSON.stringify(definition),
          );
        } finally {
          db.close();
        }
        const state = await store.startExecution(
          id,
          fn.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        expect(state.status).toBe('failed');
        expect(state.error).toContain('captured-' + item.id);
        if (item.id !== 'deep_nesting') expect(state.error).toContain(issue.message);
        expect(state.result).toBeUndefined();
        expect(state.commits).toBe(0);
        expect(state.pending).toBeUndefined();
      } finally {
        await store.closeExecutions();
      }
    } // Valid loop/host-effect/throw inputs compile ONLY, never evaluated.
  });
