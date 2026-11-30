import { activityFrame, activityTimeout } from './activity';
import { ButtonEditor } from './ButtonEditor';
import {
  FunctionAttributeEditor,
  FunctionAttributeControl,
  PhraseEditor,
} from './FunctionAttributeEditor';
import { DefinitionPreview } from './DefinitionPreview';
import { DefinitionNodes } from './DefinitionNodes';
import { ReferenceEditor } from './ReferenceEditor';
import { RuntimeTableAuthoring } from './RuntimeTableAuthoring';
import { TableSchemaEditor } from './TableSchemaEditor';
import { RecordLayoutEditor } from './RecordLayoutEditor';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  newFunction,
  newTable,
  functionTypes,
  functionAttributeMatrix,
  editFunctionAttribute,
  functionDefinitionProblems,
  reportExpressionProblems,
  batchFields,
  menuEntries,
  editableMenuEntries,
  editorSystemOf,
  withMenuEntries,
  definitionSearchKey,
  resolveDefinitionSearchMatch,
  type DefinitionSearchMatch,
  buttonDefinitions,
  newDetail,
  primaryKey,
  functionFixedWhere,
  optionTokens,
  screenFieldWithOptions,
  identifyScanScreenFields,
  type MaintenanceAction,
  type ModelDocument,
  type ModelFunction,
  type ScreenField,
  type DiagnosticLocation,
  type XmlNode,
} from '@xtea/model';
import { Icon } from './components';
import { ScriptEditor } from './ScriptEditor';
import { DetailCallEditor } from './DetailCallEditor';
import { MenuEditor } from './MenuEditor';
import { DefinitionDiagnostics } from './DefinitionDiagnostics';
import { DefinitionBookmarks } from './DefinitionBookmarks';
import { DefinitionSearch } from './DefinitionSearch';
import { DefinitionScan } from './DefinitionScan';
import { EditorBookmarks } from './EditorBookmarks';
import { DefinitionNameReplace } from './DefinitionNameReplace';
import { EditorSystemInspector } from './EditorSystemInspector';
import { ModelerMaintenance } from './ModelerMaintenance';

export function DefinitionEditor({
  document: inputDocument,
  externalRevision,
  visible = true,
  maintenanceActions,
  busy = false,
  onChange: onDocumentChange,
}: {
  document: ModelDocument;
  /** 読込・取込・文書切替など、編集以外で定義が置き換えられた回数。 */
  externalRevision: number;
  visible?: boolean;
  maintenanceActions: readonly MaintenanceAction[];
  /** 保存・適用など、Studio全体の処理中。スクリプトの構文検査は待たせる。 */
  busy?: boolean;
  onChange: (document: ModelDocument, baseline?: ModelDocument) => void;
}) {
  const fieldKeys = useRef(new WeakMap<ScreenField, string>());
  const fieldIdentity = (field: ScreenField) => {
    let identity = fieldKeys.current.get(field);
    if (!identity) {
      identity = crypto.randomUUID();
      fieldKeys.current.set(field, identity);
    }
    return identity;
  };
  const ownerKeys = useRef(new WeakMap<ModelFunction, string>());
  const ownerCounts = new Map<string, number>();
  for (const item of inputDocument.functions) {
    const key = item.editorIdentity ?? item.sourceNodeId;
    if (key) ownerCounts.set(key, (ownerCounts.get(key) ?? 0) + 1);
  }
  function functionKey(item: ModelFunction): string {
    const identity = item.editorIdentity ?? item.sourceNodeId;
    if (identity && (ownerCounts.get(identity) ?? 0) <= 1) return identity;
    let key = ownerKeys.current.get(item);
    if (!key) {
      key = crypto.randomUUID();
      ownerKeys.current.set(item, key);
    }
    return key;
  }
  // Upgrade older Web owners on the first edit, without changing business IDs or provenance.
  function onChange(value: ModelDocument) {
    value = identifyScanScreenFields(value, fieldIdentity);
    const functions = value.functions.map((item) => {
      const editorIdentity = functionKey(item);
      return item.editorIdentity === editorIdentity ? item : { ...item, editorIdentity };
    });
    onDocumentChange(
      functions.every((item, index) => item === value.functions[index])
        ? value
        : { ...value, functions },
      document,
    );
  }
  // Every editing surface shares this identity-bearing boundary before it can
  // deep-clone a definition (scan/replace, nodes, inspectors, etc.). Do not infer
  // ownership from mutable business IDs after cloning or publish a metadata-only edit.
  const document = useMemo(() => {
    const owners = inputDocument.functions.every(
      (item) => item.editorIdentity === functionKey(item),
    )
      ? inputDocument
      : {
          ...inputDocument,
          functions: inputDocument.functions.map((item) => ({
            ...item,
            editorIdentity: functionKey(item),
          })),
        };
    return identifyScanScreenFields(owners, fieldIdentity);
  }, [inputDocument]);
  const [selected, setSelected] = useState(() =>
    document.functions[0] ? functionKey(document.functions[0]) : '',
  );
  function selectFunctionId(id: string) {
    const matches = document.functions.filter((item) => item.id === id);
    // Business-ID-only navigation must not guess between colliding draft owners.
    if (matches.length === 1) setSelected(functionKey(matches[0]!));
    else if (!id) setSelected('');
  }
  const [creationType, setCreationType] = useState<string>('XF000');
  const [previewOwner, setPreviewOwner] = useState('');
  const [tableId, setTableId] = useState(document.tables[0]?.id ?? '');
  const matchingTables = document.tables.filter((table) => table.id === tableId);
  const selectedTable = matchingTables[0];
  const subDbDefinitions = editorSystemOf(document).subDBs;
  const subDbIds = subDbDefinitions.map((entry) => entry.attributes.ID ?? entry.id);
  // This editor stays mounted during Modeler/runtime navigation. A table may have
  // been added or removed there; retain a valid selection, otherwise repair it.
  useEffect(() => {
    if (!document.tables.some((table) => table.id === tableId))
      setTableId(document.tables[0]?.id ?? '');
  }, [document.tables, tableId]);
  const [inspectedTableId, setInspectedTableId] = useState('');
  const [inspectDocument, setInspectDocument] = useState(false);
  const [query, setQuery] = useState('');
  const [bookmarkOwner, setBookmarkOwner] = useState<{ owner: string; request: number }>();
  const [target, setTarget] = useState<{
    query: string;
    match: DefinitionSearchMatch;
    revision: number;
  }>();
  useEffect(() => {
    if (!target) return;
    // A click is a one-shot request, never a persistent focus binding to the draft.
    const consume = () => setTarget((current) => (current === target ? undefined : current));
    if (
      busy ||
      target.revision !== externalRevision ||
      !resolveDefinitionSearchMatch(document, target.query, target.match)
    ) {
      consume();
      return;
    }
    const cancel = activityTimeout(() => {
      if (
        !busy &&
        target.revision === externalRevision &&
        resolveDefinitionSearchMatch(document, target.query, target.match)
      ) {
        const key = definitionSearchKey(target.match.owner, target.match.attribute);
        const control = Array.from(
          window.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
            '[data-definition-search-key]',
          ),
        ).find(
          (element) =>
            !element.disabled &&
            element.dataset.definitionSearchKey === key &&
            element.value === target.match.snapshot,
        );
        if (control) {
          control.closest('details')?.setAttribute('open', '');
          control.focus();
          control.setSelectionRange(target.match.start, target.match.end);
          control.scrollIntoView({ block: 'nearest' });
        }
      }
      consume();
    }, 30);
    return cancel;
  }, [document, target, busy, externalRevision]);
  function searchNavigate(searchQuery: string, match: DefinitionSearchMatch) {
    if (busy || !resolveDefinitionSearchMatch(document, searchQuery, match)) return;
    setTarget({ query: searchQuery, match, revision: externalRevision });
    const owner = match.owner;
    setQuery('');
    if (owner.kind === 'system' || owner.kind === 'subsystem') {
      activityFrame(() =>
        window.document
          .getElementById('editor-system-inspector')
          ?.scrollIntoView({ block: 'nearest' }),
      );
      return;
    }
    selectFunctionId(
      owner.kind === 'menu'
        ? ''
        : owner.kind === 'function'
          ? owner.id
          : owner.kind === 'detail'
            ? owner.functionId
            : owner.parent === 'table'
              ? ''
              : (owner.functionId ?? owner.parentId),
    );
  }
  const previousSelection = useRef<{ externalRevision: number; busy: boolean; fn?: ModelFunction }>(
    {
      externalRevision,
      busy,
    },
  );
  let fn = document.functions.find((item) => functionKey(item) === selected);
  // An external import or save response may contain older JSON with no owner metadata.
  // Resolve before rendering to keep the existing ScriptEditor mounted, while its
  // externalRevision invalidates async checks/completions. Never guess between
  // colliding owners or fall back to business IDs during ordinary edits.
  const replacing =
    previousSelection.current.externalRevision !== externalRevision ||
    busy ||
    previousSelection.current.busy;
  if (replacing && !fn) {
    const previousId = previousSelection.current.fn?.id;
    const matches = document.functions.filter((item) => item.id === previousId);
    // Empty → restored history and unrelated imports have no former owner to rebind.
    // Select the first owner only when the previous business ID is absent, never ambiguous.
    fn =
      matches.length === 1 ? matches[0] : matches.length === 0 ? document.functions[0] : undefined;
  }
  const resolvedSelection = fn ? functionKey(fn) : '';
  useEffect(() => {
    if (replacing && selected !== resolvedSelection) setSelected(resolvedSelection);
    previousSelection.current = { externalRevision, busy, fn };
  }, [externalRevision, busy, fn, selected, resolvedSelection, replacing]);
  useEffect(() => {
    if (!fn && !replacing && selected)
      setSelected(document.functions[0] ? functionKey(document.functions[0]) : '');
    if (!document.tables.some((item) => item.id === tableId))
      setTableId(document.tables[0]?.id ?? '');
  }, [document]);
  const menus = document.menus;
  const previewIdentity = JSON.stringify([document.id, externalRevision, resolvedSelection]);
  const inspectedTable = document.tables.find((table) => table.id === inspectedTableId);
  let retainedNative: XmlNode[] = [];
  if (fn && document.sourceTree) {
    try {
      const root = JSON.parse(document.sourceTree) as XmlNode;
      const matches: XmlNode[] = [];
      const walk = (node: XmlNode) => {
        if (
          node.name === 'Function' &&
          (fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id)
        )
          matches.push(node);
        for (const child of node.children ?? []) walk(child);
      };
      walk(root);
      if (matches.length === 1)
        retainedNative = matches[0]!.children.filter(
          (child) =>
            (fn.batchFields === undefined && child.name === 'BatchField') ||
            (fn.type === 'XF390' && fn.details.length === 0 && child.name === 'Detail'),
        );
    } catch {
      /* The inspection reports invalid sourceTree separately. */
    }
  }
  function navigate(location: DiagnosticLocation, path = '') {
    if (
      location.kind !== 'table' &&
      location.kind !== 'document' &&
      !(location.kind === 'function' ? document.functions : document.menus).some(
        (entry) => entry.id === location.id,
      )
    )
      return;
    if (location.kind === 'function')
      activityTimeout(() => {
        const panel = window.document.getElementById('definition-function-editor');
        const phrase = /^phrases\[\d+\]/.exec(path)?.[0];
        const detailId = /details\[([^\]]+)\]/.exec(path)?.[1];
        const leaf = path.split('.').at(-1);
        const detailPanel = detailId
          ? [...(panel?.querySelectorAll<HTMLElement>('[data-detail-id]') ?? [])].find(
              (node) => node.dataset.detailId === detailId,
            )
          : undefined;
        const controls = [
          ...((detailPanel ?? panel)?.querySelectorAll<HTMLElement>('[aria-label]') ?? []),
        ];
        const phrasePanel = phrase
          ? [...(panel?.querySelectorAll<HTMLElement>('[data-function-path]') ?? [])].find(
              (node) => node.dataset.functionPath === phrase,
            )
          : undefined;
        const control = phrasePanel
          ? ([...phrasePanel.querySelectorAll<HTMLElement>('[aria-label]')].find((node) =>
              node.getAttribute('aria-label')?.endsWith(` ${leaf}`),
            ) ?? phrasePanel.querySelector<HTMLElement>('input,select,textarea'))
          : controls.find(
              (node) =>
                node.getAttribute('aria-label') ===
                (detailId ? `明細属性 ${leaf}` : `機能属性 ${path}`),
            );
        const destination =
          control ??
          (/^(columns|fields|filters|buttons|batchFields|tabs|phrases|details|addRowList)$/.test(
            path,
          )
            ? panel
            : undefined);
        destination?.focus();
        destination?.scrollIntoView({ block: 'nearest' });
      }, 60);
    if (location.kind === 'function' && (path === 'name' || path.startsWith('tabs['))) {
      activityTimeout(() => {
        const tabIndex = Number(/^tabs\[(\d+)\]/.exec(path)?.[1]);
        const label = path === 'name' ? '機能名' : `タブ ${tabIndex} の名前`;
        const control = [
          ...window.document.querySelectorAll<HTMLInputElement>('input[aria-label]'),
        ].find((input) => input.getAttribute('aria-label') === label);
        control?.focus();
        control?.scrollIntoView({ block: 'nearest' });
      }, 50);
    }
    if (
      location.kind === 'function' &&
      /(?:buttons|columns|fields|filters|batchFields)\[\d+\]/.test(path)
    ) {
      activityTimeout(() => {
        const detailId = /details\[([^\]]+)\]/.exec(path)?.[1];
        const candidate = path.startsWith('addRowList.');
        const list = /(buttons|columns|fields|filters|batchFields)\[(\d+)\]/.exec(path);
        const panel = detailId
          ? [...window.document.querySelectorAll<HTMLElement>('.detail-editor-panel')].find(
              (node) => node.dataset.detailId === detailId,
            )
          : window.document.getElementById('definition-function-editor');
        const labels: Record<string, string> = candidate
          ? { buttons: '候補の操作', columns: '候補の表示項目', filters: '候補の検索条件' }
          : detailId
            ? {
                buttons: '明細の操作と呼び出し',
                columns: '明細の表示項目',
                filters: '明細の検索項目',
              }
            : {
                buttons: '操作と呼び出し',
                columns: '一覧の表示項目',
                fields: '入力・詳細の項目',
                filters: '検索項目',
                batchFields: 'バッチ項目',
              };
        const section = [...(panel?.querySelectorAll<HTMLElement>('.screen-fields') ?? [])].find(
          (node) => node.getAttribute('aria-label') === labels[list?.[1] ?? ''],
        );
        const row = section?.querySelectorAll<HTMLElement>(
          list?.[1] === 'buttons' ? '.button-definition' : '.screen-field-row',
        )[Number(list?.[2]) - 1];
        const control = row?.querySelector<HTMLInputElement>(
          list?.[1] === 'buttons'
            ? 'label:nth-child(2) input'
            : 'input[aria-label$="のオプション"]',
        );
        control?.scrollIntoView({ block: 'nearest' });
        control?.focus();
      }, 50);
    }
    if (
      location.kind === 'function' &&
      path.includes('details[') &&
      !/(?:scripts|buttons|columns|fields|filters)\[/.test(path)
    ) {
      const detailId = /details\[([^\]]+)\]/.exec(path)?.[1];
      activityTimeout(() => {
        const panel = [
          ...window.document.querySelectorAll<HTMLElement>('.detail-editor-panel'),
        ].find((node) => node.dataset.detailId === detailId);
        const control = path.includes('.table')
          ? panel?.querySelector<HTMLElement>('.two-inputs select')
          : path.includes('.headerFields')
            ? panel?.querySelector<HTMLElement>('input[aria-label="対応元の見出し項目"]')
            : path.includes('.keyFields')
              ? panel?.querySelector<HTMLElement>('input[aria-label="明細キー"]')
              : undefined;
        const node = control ?? panel;
        node?.scrollIntoView({ block: 'nearest' });
        node?.focus();
      }, 50);
    }
    if (location.kind === 'function' && path.includes('scripts[')) {
      const scriptId = /scripts\[([^\]]+)\]/.exec(path)?.[1];
      const detailId = /details\[([^\]]+)\]/.exec(path)?.[1];
      if (scriptId) {
        const owner = detailId
          ? ({
              kind: 'script',
              parent: 'detail',
              parentId: detailId,
              functionId: location.id,
              id: scriptId,
            } as const)
          : ({ kind: 'script', parent: 'function', parentId: location.id, id: scriptId } as const);
        activityTimeout(() => {
          const key = definitionSearchKey(owner, 'text');
          const textarea = [
            ...window.document.querySelectorAll<HTMLTextAreaElement>(
              '[data-definition-search-key]',
            ),
          ].find((element) => element.dataset.definitionSearchKey === key);
          textarea?.closest('details')?.setAttribute('open', '');
          textarea?.focus();
          textarea?.scrollIntoView({ block: 'nearest' });
        }, 50);
      }
    }
    if (
      location.kind === 'function' &&
      (path.startsWith('sourceTree.') ||
        [
          'BatchRecordFunction',
          'BatchTable',
          'StructureTable',
          'KeyFields',
          'OrderBy',
          'DetailTable',
        ].some((key) => path === key || path.startsWith(`${key}[`)))
    ) {
      activityTimeout(() => {
        const details = window.document.querySelector<HTMLDetailsElement>(
          '#definition-function-editor details[data-definition-retained]',
        );
        if (!details) return;
        details.open = true;
        const text = details.querySelector<HTMLElement>(
          path.startsWith('sourceTree.') ? '[data-native-children]' : '[data-native-attributes]',
        );
        text?.scrollIntoView({ block: 'nearest' });
        text?.focus();
      }, 50);
    }
    if (location.kind === 'document') {
      setInspectDocument(true);
      activityFrame(() =>
        globalThis.document.getElementById('definition-document-inspector')?.focus(),
      );
    } else if (location.kind === 'function') {
      setQuery('');
      selectFunctionId(location.id);
      activityFrame(() =>
        globalThis.document
          .getElementById('definition-function-editor')
          ?.scrollIntoView({ block: 'nearest' }),
      );
    } else if (location.kind === 'table') {
      if (!document.tables.some((table) => table.id === location.id)) return;
      setInspectedTableId(location.id);
      activityFrame(() =>
        globalThis.document.getElementById('definition-table-inspector')?.focus(),
      );
    } else {
      const card = [...globalThis.document.querySelectorAll<HTMLElement>('.menu-editor-card')].find(
        (item) => item.dataset.menuId === location.id,
      );
      const key = /^(FunctionsToBeLoaded|CrossCheckersToBeLoaded)/.exec(path)?.[1];
      const option = /^options\[(\d+)\]/.exec(path)?.[1];
      const control = key
        ? [...(card?.querySelectorAll<HTMLInputElement>('input[data-menu-attribute]') ?? [])].find(
            (input) => input.dataset.menuAttribute === key,
          )
        : undefined;
      const destination =
        control ??
        (option
          ? card?.querySelectorAll<HTMLElement>('.menu-entry-list li')[Number(option) - 1]
          : undefined) ??
        card?.querySelector<HTMLInputElement>('input[data-menu-name]');
      destination?.scrollIntoView({ block: 'nearest' });
      if (
        destination instanceof HTMLElement &&
        !destination.hasAttribute('tabindex') &&
        destination.tagName === 'LI'
      )
        destination.tabIndex = -1;
      destination?.focus();
    }
  }
  function replace(value: ModelFunction) {
    onChange({
      ...document,
      functions: document.functions.map((item) =>
        item === fn ? { ...value, editorIdentity: functionKey(item) } : item,
      ),
    });
  }
  function add(type: string) {
    const table =
      document.tables.find((item) => item.id === tableId) ??
      (type === 'XF000' ? newTable('', '処理') : undefined);
    if (!table) return;
    let index = document.functions.length + 1;
    while (document.functions.some((item) => item.id === 'FUNCTION_' + index)) index++;
    const created = {
      ...newFunction('FUNCTION_' + index, table, type),
      editorIdentity: crypto.randomUUID(),
    };
    onChange({ ...document, functions: [...document.functions, created] });
    setSelected(functionKey(created));
  }
  return (
    <section>
      <div className="studio-toolbar">
        <div>
          <p className="eyebrow">EDITOR</p>
          <h2>実行する仕様をつくる</h2>
          <p className="muted">一覧や入力画面の定義を、共通の実行エンジンが読み取ります。</p>
        </div>
      </div>
      <details className="field-definition">
        <summary>採番の設定</summary>
        <div className="field-definition-body">
          <label>
            採番制御テーブル
            <select
              aria-label="採番制御テーブル"
              value={document.attributes.NumberingTable ?? ''}
              onChange={(event) =>
                onChange({
                  ...document,
                  attributes: { ...document.attributes, NumberingTable: event.target.value },
                })
              }
            >
              <option value="">使用しない</option>
              {document.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name}（{table.id}）
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            接頭辞・次の番号・桁数は、このテーブルの各採番IDに設定します。自動で番号を付ける項目には「モデルを設計」で採番IDを指定してください。
          </p>
        </div>
      </details>
      <details className="field-definition">
        <summary>区分の設定</summary>
        <div className="field-definition-body">
          <label>
            区分テーブル
            <select
              aria-label="区分テーブル"
              value={document.attributes.UserVariantsTable ?? ''}
              onChange={(event) =>
                onChange({
                  ...document,
                  attributes: { ...document.attributes, UserVariantsTable: event.target.value },
                })
              }
            >
              <option value="">使用しない</option>
              {document.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name}（{table.id}）
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            区分ID・コード・表示名・並び順をこのテーブルで管理します。各項目の区分IDは「モデルを設計」で設定します。
          </p>
        </div>
      </details>
      <DefinitionBookmarks
        key={`${externalRevision}:${visible}`}
        documentId={document.id}
        ownerIds={document.functions.map((item) => item.id)}
        selectedId={fn?.id ?? ''}
        busy={busy}
        kind="実行定義の機能"
        onSelect={(id) => {
          setQuery('');
          selectFunctionId(id);
        }}
        focusEditor={() =>
          window.document.querySelector('#definition-function-editor input[aria-label="機能名"]')
        }
      />
      <DefinitionSearch
        document={document}
        onNavigate={searchNavigate}
        onQueryChange={() => setTarget(undefined)}
      />
      <EditorBookmarks
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onNavigate={(owner) => {
          setBookmarkOwner((previous) => ({ owner, request: (previous?.request ?? 0) + 1 }));
          if (owner.startsWith('function:')) selectFunctionId(owner.slice(9).split('/')[0]!);
        }}
      />
      <DefinitionScan
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onChange={onChange}
        navigateOwner={bookmarkOwner?.owner}
        navigateRequest={bookmarkOwner?.request}
      />
      <DefinitionNameReplace
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onChange={onChange}
      />
      <DefinitionNodes
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onChange={onChange}
      />
      <DefinitionDiagnostics document={document} onNavigate={navigate} />
      {document.kind === 'runtime' && (
        <RuntimeTableAuthoring
          document={document}
          selected={tableId}
          disabled={busy}
          onSelect={setTableId}
          onChange={onChange}
        />
      )}
      <details className="field-definition">
        <summary>キー・参照を編集</summary>
        <label>
          編集するテーブル
          <select
            aria-label="キー・参照のテーブル"
            value={tableId}
            onChange={(event) => setTableId(event.target.value)}
          >
            {document.tables.map((table) => (
              <option key={table.id} value={table.id}>
                {table.name} ({table.id})
              </option>
            ))}
          </select>
        </label>
        {document.kind === 'runtime' && selectedTable && (
          <label>
            テーブルの接続先
            <select
              aria-label="テーブルの接続先"
              disabled={busy || matchingTables.length !== 1}
              value={selectedTable.attributes.DB ?? ''}
              onChange={(event) => {
                if (matchingTables.length !== 1) return;
                onChange({
                  ...document,
                  tables: document.tables.map((table) => {
                    if (table.id !== tableId) return table;
                    const attributes = { ...table.attributes };
                    if (event.target.value) attributes.DB = event.target.value;
                    else delete attributes.DB;
                    return { ...table, attributes };
                  }),
                });
              }}
            >
              <option value="">メインDB</option>
              {selectedTable.attributes.DB && !subDbIds.includes(selectedTable.attributes.DB) && (
                <option value={selectedTable.attributes.DB} disabled>
                  {selectedTable.attributes.DB}（未定義・保持中）
                </option>
              )}
              {[...new Set(subDbIds)].filter(Boolean).map((id) => {
                const invalid =
                  !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
                  subDbIds.filter((item) => item === id).length !== 1;
                const name =
                  subDbDefinitions.find((entry) => (entry.attributes.ID ?? entry.id) === id)
                    ?.attributes.Name ?? '';
                const kind = /^jdbc:postgresql:/i.test(name)
                  ? 'PostgreSQL'
                  : name && !/^jdbc:sqlite:/i.test(name)
                    ? '未対応DB方言'
                    : '読み取り専用';
                return (
                  <option key={id} value={id} disabled={invalid}>
                    {id}（{invalid ? 'ID不正・重複' : kind}）
                  </option>
                );
              })}
            </select>
            <small>
              {matchingTables.length !== 1
                ? '同じテーブルIDが複数あるため接続先を変更できません。'
                : 'SQLiteスナップショットは読み取り専用です。PostgreSQLにはサーバー割当が必要です。未定義の接続先は変更するまで保持します。'}
            </small>
          </label>
        )}
        {document.kind === 'runtime' && matchingTables.length === 1 && selectedTable && (
          <details className="field-definition">
            <summary>テーブル・項目の型と制約を編集</summary>
            <TableSchemaEditor
              key={JSON.stringify([externalRevision, document.id, tableId])}
              table={selectedTable}
              busy={busy}
              onChange={(updated) =>
                onChange({
                  ...document,
                  tables: document.tables.map((table) =>
                    table === selectedTable ? updated : table,
                  ),
                })
              }
            />
          </details>
        )}
        {document.tables.find((table) => table.id === tableId) && (
          <ReferenceEditor
            key={JSON.stringify([externalRevision, document.id, tableId])}
            document={document}
            table={document.tables.find((table) => table.id === tableId)!}
            keys={document.kind === 'runtime'}
            busy={busy}
            onChange={(updated) =>
              onChange({
                ...document,
                tables: document.tables.map((table) => (table.id === updated.id ? updated : table)),
              })
            }
          />
        )}
      </details>
      {inspectDocument && (
        <section
          id="definition-document-inspector"
          className="definition-table-inspector"
          tabIndex={-1}
          aria-label="現在の文書定義（読み取り専用）"
        >
          <h3>文書・共通ルール（読み取り専用）</h3>
          <pre>
            {JSON.stringify(
              {
                attributes: document.attributes,
                scripts: document.scripts,
                relationships: document.relationships,
                sourceTree: document.sourceTree,
              },
              null,
              2,
            )}
          </pre>
        </section>
      )}
      {inspectedTable && (
        <section
          id="definition-table-inspector"
          className="definition-table-inspector"
          aria-label={`${inspectedTable.id} テーブル定義（読み取り専用）`}
          tabIndex={-1}
        >
          <h3>
            {inspectedTable.name}（{inspectedTable.id}）
          </h3>
          <p className="muted">
            編集中の下書きにあるテーブル定義とスクリプトです。ここでは変更・保存・適用できません。
          </p>
          <pre>{JSON.stringify(inspectedTable, null, 2)}</pre>
        </section>
      )}
      <MenuEditor
        document={document}
        busy={busy}
        onChange={onChange}
        onNavigate={(id) => selectFunctionId(id)}
      />
      <div className="editor-create">
        <select
          id="definition-table-select"
          aria-label="画面の使用テーブル"
          value={tableId}
          onChange={(event) => setTableId(event.target.value)}
        >
          <option value="">テーブルを選択</option>
          {document.tables.map((table) => (
            <option key={table.id} value={table.id}>
              {table.name}
            </option>
          ))}
        </select>
        <label>
          追加する機能タイプ
          <select
            aria-label="追加する機能タイプ"
            value={creationType}
            onChange={(event) => setCreationType(event.target.value)}
          >
            {functionTypes.map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </label>
        <button
          className="button secondary"
          disabled={creationType !== 'XF000' && !tableId}
          onClick={() => add(creationType)}
        >
          機能を追加
        </button>
        <button className="button secondary" onClick={() => add('XF100')} disabled={!tableId}>
          <Icon name="plus" />
          一覧を作る
        </button>
        <button className="button secondary" onClick={() => add('XF200')} disabled={!tableId}>
          <Icon name="plus" />
          入力画面を作る
        </button>
        <button className="button secondary" onClick={() => add('XF300')} disabled={!tableId}>
          見出し・明細を作る
        </button>
      </div>
      <div className="editor-panels">
        <aside className="function-browser">
          <input
            aria-label="機能を検索"
            placeholder="機能名・IDで検索…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {document.functions
            .filter((item) =>
              (item.name + item.id + item.type).toLowerCase().includes(query.toLowerCase()),
            )
            .map((item) => (
              <button
                key={functionKey(item)}
                className={selected === functionKey(item) ? 'selected' : ''}
                onClick={() => setSelected(functionKey(item))}
              >
                <strong>{item.name}</strong>
                <span>
                  <code>{item.id}</code>
                  <small>{item.type}</small>
                </span>
              </button>
            ))}
        </aside>
        {fn ? (
          <fieldset
            disabled={busy}
            className="function-editor"
            id="definition-function-editor"
            tabIndex={-1}
          >
            <legend>機能定義</legend>
            <div className="two-inputs">
              <label>
                機能名
                <input
                  aria-label="機能名"
                  data-definition-search-key={definitionSearchKey(
                    { kind: 'function', id: fn.id },
                    'name',
                  )}
                  value={fn.name}
                  onChange={(event) => replace({ ...fn, name: event.target.value })}
                />
              </label>
              <label>
                機能タイプ
                <select
                  aria-label="機能タイプ"
                  value={fn.type}
                  onChange={(event) => replace({ ...fn, type: event.target.value })}
                >
                  {['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].map(
                    (type) => (
                      <option key={type}>{type}</option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <label>
              機能の備考（Remarks）
              <textarea
                value={fn.description}
                maxLength={20000}
                onChange={(event) => replace({ ...fn, description: event.target.value })}
              />
            </label>
            <FunctionAttributeEditor fn={fn} onChange={replace} />
            {reportExpressionProblems(document, fn).length > 0 && (
              <section aria-label="PDF句の実行診断">
                <h3>PDF句の実行診断（定義は保持されます）</h3>
                {reportExpressionProblems(document, fn).map((problem) => (
                  <p key={problem.path}>
                    {problem.path}: {problem.message}
                  </p>
                ))}
              </section>
            )}
            {functionDefinitionProblems(document, fn).length > 0 && (
              <section aria-label="不正な定義の修正">
                <h3>不正な定義の修正</h3>
                {functionDefinitionProblems(document, fn).map((problem, index) => (
                  <p key={index}>
                    {problem.path}: {problem.message}
                  </p>
                ))}
                {(
                  [
                    'columns',
                    'fields',
                    'filters',
                    'buttons',
                    'batchFields',
                    'tabs',
                    'phrases',
                    'details',
                  ] as const
                )
                  .filter((key) =>
                    functionDefinitionProblems(document, fn).some(
                      (problem) => problem.path === key,
                    ),
                  )
                  .map((key) => (
                    <button type="button" key={key} onClick={() => replace({ ...fn, [key]: [] })}>
                      {key} の不正な子要素を削除
                    </button>
                  ))}
                {fn.addRowList && fn.type !== 'XF310' && (
                  <button
                    type="button"
                    onClick={() => {
                      const { addRowList: _list, ...rest } = fn;
                      replace(rest);
                    }}
                  >
                    行追加候補を削除
                  </button>
                )}
              </section>
            )}
            {['XF290', 'XF390'].includes(fn.type) && (
              <PhraseEditor document={document} fn={fn} onChange={replace} />
            )}
            <button
              type="button"
              className="button secondary"
              disabled={busy}
              onClick={() => setPreviewOwner(previewIdentity)}
            >
              起動前プレビュー
            </button>
            {previewOwner === previewIdentity && (
              <DefinitionPreview
                key={previewIdentity}
                document={document}
                fn={fn}
                onClose={() => setPreviewOwner('')}
                onNavigate={(path) => {
                  setPreviewOwner('');
                  navigate({ kind: 'function', id: fn.id }, path);
                  if (
                    !/^(?:name|tabs\[)|(?:buttons|columns|fields|filters|batchFields)\[\d+\]/.test(
                      path,
                    )
                  ) {
                    activityTimeout(() => {
                      const retained = window.document.querySelector<HTMLDetailsElement>(
                        '#definition-function-editor details[data-definition-retained]',
                      );
                      if (retained) {
                        retained.open = true;
                        retained.querySelector<HTMLElement>('[data-native-attributes]')?.focus();
                        retained.scrollIntoView({ block: 'nearest' });
                      }
                    }, 50);
                  }
                }}
              />
            )}
            <p className="muted">
              <code>{fn.id}</code> /{' '}
              {document.tables.find((table) => table.id === fn.table)?.name ?? fn.table}
            </p>
            <label>
              固定検索条件
              <textarea
                aria-label="固定検索条件"
                data-definition-search-key={definitionSearchKey(
                  { kind: 'function', id: fn.id },
                  'FixedWhere',
                )}
                rows={3}
                placeholder="項目ID = '値' AND 別の項目ID >= 10"
                value={functionFixedWhere(fn)}
                onChange={(event) =>
                  replace({
                    ...fn,
                    attributes: { ...fn.attributes, FixedWhere: event.target.value },
                  })
                }
              />
              <small className="muted">
                検索欄では解除されない条件です。使用テーブルの物理項目を指定します。
                見出し・明細画面では見出しに適用します。空欄なら制限しません。
              </small>
            </label>
            {fn.type === 'XF200' && (
              <section aria-label="登録後の動作">
                <h3>登録後の動作</h3>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={
                      document.tables.find((table) => table.id === fn.table)?.attributes
                        .DetailRowNumberAuto === 'T'
                    }
                    onChange={(event) =>
                      onChange({
                        ...document,
                        tables: document.tables.map((table) =>
                          table.id === fn.table
                            ? {
                                ...table,
                                attributes: {
                                  ...table.attributes,
                                  DetailRowNumberAuto: event.target.checked ? 'T' : 'F',
                                },
                              }
                            : table,
                        ),
                      })
                    }
                  />
                  明細行番号を自動採番する
                </label>
                <small className="muted">
                  テーブル共通の設定です。複合主キーの末尾の整数項目を、それ以前のキーごとに採番します。
                </small>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={fn.attributes.ContinueAdd === 'T'}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: {
                          ...fn.attributes,
                          ContinueAdd: event.target.checked ? 'T' : 'F',
                        },
                      })
                    }
                  />
                  登録後に続けて入力する
                </label>
                <label>
                  登録後に開く機能
                  <select
                    aria-label="登録後に開く機能"
                    value={fn.attributes.FunctionAfterInsert ?? ''}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: { ...fn.attributes, FunctionAfterInsert: event.target.value },
                      })
                    }
                  >
                    <option value="">指定なし</option>
                    {fn.attributes.FunctionAfterInsert &&
                      !document.functions.some(
                        (item) => item.id === fn.attributes.FunctionAfterInsert,
                      ) && (
                        <option value={fn.attributes.FunctionAfterInsert}>
                          {fn.attributes.FunctionAfterInsert}（定義なし）
                        </option>
                      )}
                    {document.functions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                  </select>
                  <small className="muted">
                    指定した場合は連続入力より優先し、登録を保存してから開きます。
                  </small>
                </label>
                <label>
                  入力時の案内
                  <textarea
                    aria-label="入力時の案内"
                    data-definition-search-key={definitionSearchKey(
                      { kind: 'function', id: fn.id },
                      'InitialMsg',
                    )}
                    rows={2}
                    value={fn.attributes.InitialMsg ?? ''}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: { ...fn.attributes, InitialMsg: event.target.value },
                      })
                    }
                  />
                </label>
              </section>
            )}
            {(['XF100', 'XF110', 'XF390'].includes(fn.type) ||
              (!['XF300', 'XF310'].includes(fn.type) && fn.columns.length > 0)) && (
              <FieldList
                title="一覧の表示項目"
                document={document}
                fn={fn}
                fields={fn.columns}
                fnTable={fn.type === 'XF390' ? fn.attributes.DetailTable : undefined}
                onChange={(columns) => replace({ ...fn, columns })}
              />
            )}
            {fn.type === 'XF200' && <RecordLayoutEditor fn={fn} onChange={replace} />}
            {(['XF200', 'XF300', 'XF310'].includes(fn.type) || fn.fields.length > 0) && (
              <FieldList
                title="入力・詳細の項目"
                recordLayout={fn.type === 'XF200'}
                document={document}
                fn={fn}
                fields={fn.fields}
                onChange={(fields) => replace({ ...fn, fields })}
              />
            )}
            {fn.type === 'XF110' && (
              <section aria-label="バッチ定義" className="detail-editor-panel">
                <h3>バッチレコード</h3>
                <label>
                  バッチテーブル
                  <select
                    aria-label="バッチテーブル"
                    value={fn.attributes.BatchTable ?? ''}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: { ...fn.attributes, BatchTable: event.target.value },
                      })
                    }
                  >
                    <option value="">指定なし</option>
                    {document.tables.map((table) => (
                      <option key={table.id} value={table.id}>
                        {table.name} ({table.id})
                      </option>
                    ))}
                  </select>
                </label>
                {(
                  [
                    'BatchKeyFields',
                    'BatchWithKeyFields',
                    'BatchRecordFunction',
                    'BatchRecordFunctionMsg',
                  ] as const
                ).map((key) => (
                  <label key={key}>
                    {
                      {
                        BatchKeyFields: 'バッチのグループ項目',
                        BatchWithKeyFields: '対応する明細グループ項目',
                        BatchRecordFunction: 'バッチレコードの呼出先',
                        BatchRecordFunctionMsg: 'バッチレコードの確認メッセージ',
                      }[key]
                    }
                    <input
                      aria-label={key}
                      value={fn.attributes[key] ?? ''}
                      onChange={(event) =>
                        replace({
                          ...fn,
                          attributes: { ...fn.attributes, [key]: event.target.value },
                        })
                      }
                    />
                  </label>
                ))}
                <small>
                  グループ項目はセミコロン区切りで同じ順に対応します。生成キーは明細テーブルの参照定義から設定します。
                </small>
                <FieldList
                  title="バッチ項目"
                  document={document}
                  fn={{ ...fn, table: fn.attributes.BatchTable || fn.table }}
                  fields={batchFields(document, fn)}
                  onChange={(batchFields) => replace({ ...fn, batchFields })}
                />
              </section>
            )}
            {(['XF100', 'XF110'].includes(fn.type) || fn.filters.length > 0) && (
              <FieldList
                title="検索項目"
                document={document}
                fn={fn}
                fields={fn.filters}
                onChange={(filters) => replace({ ...fn, filters })}
                search
              />
            )}
            {fn.type === 'XF310' && fn.details[0] && (
              <label className="check-label">
                <input
                  type="checkbox"
                  aria-label="明細行番号を自動採番する"
                  checked={
                    document.tables.find((table) => table.id === fn.details[0]!.table)?.attributes
                      .DetailRowNumberAuto === 'T'
                  }
                  onChange={(event) =>
                    onChange({
                      ...document,
                      tables: document.tables.map((table) =>
                        table.id === fn.details[0]!.table
                          ? {
                              ...table,
                              attributes: {
                                ...table.attributes,
                                DetailRowNumberAuto: event.target.checked ? 'T' : 'F',
                              },
                            }
                          : table,
                      ),
                    })
                  }
                />
                明細行番号を自動採番する
                <small>明細テーブル共通。複合主キー末尾の整数を追加時、BCの前に設定します。</small>
              </label>
            )}
            {['XF300', 'XF310', 'XF390'].includes(fn.type) && (
              <DetailEditor
                document={document}
                fn={fn}
                externalRevision={externalRevision}
                busy={busy}
                onChange={replace}
              />
            )}
            {['XF100', 'XF110'].includes(fn.type) && (
              <label className="check-label">
                <input
                  type="checkbox"
                  aria-label="起動時に一覧表示する"
                  checked={fn.attributes.InitialListing === 'T'}
                  onChange={(event) =>
                    replace({
                      ...fn,
                      attributes: {
                        ...fn.attributes,
                        InitialListing: event.target.checked ? 'T' : 'F',
                      },
                    })
                  }
                />
                起動時に一覧表示する（編集可能な検索項目がない場合は設定にかかわらず表示）
              </label>
            )}
            {['XF100', 'XF110'].includes(fn.type) && (
              <div className="definition-tools">
                <label>
                  初期検索件数（0で全件）
                  <input
                    type="number"
                    min="0"
                    step="1"
                    aria-label="初期検索件数"
                    value={fn.attributes.InitialReadCount ?? '0'}
                    onChange={(event) =>
                      replace({
                        ...fn,
                        attributes: {
                          ...fn.attributes,
                          InitialReadCount: event.target.value,
                        },
                      })
                    }
                  />
                </label>
                {fn.type === 'XF100' && (
                  <label className="check-label">
                    <input
                      type="checkbox"
                      aria-label="１行だけなら明細処理実行"
                      checked={fn.attributes.ProcessRowIfOnlyOne === 'T'}
                      onChange={(event) =>
                        replace({
                          ...fn,
                          attributes: {
                            ...fn.attributes,
                            ProcessRowIfOnlyOne: event.target.checked ? 'T' : 'F',
                          },
                        })
                      }
                    />
                    １行だけなら明細処理実行
                  </label>
                )}
              </div>
            )}
            {fn.type === 'XF100' && (
              <label>
                一覧から開く機能
                <select
                  aria-label="一覧から開く機能"
                  value={fn.attributes.DetailFunction ?? ''}
                  onChange={(event) =>
                    replace({
                      ...fn,
                      attributes: { ...fn.attributes, DetailFunction: event.target.value },
                    })
                  }
                >
                  <option value="">指定なし</option>
                  {document.functions
                    .filter((item) => item.id !== fn.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                </select>
              </label>
            )}
            {fn.type === 'XF310' && (
              <>
                <AddRowListEditor document={document} fn={fn} onChange={replace} />
                <p className="muted">
                  外部追加: CALL_TO_ADD(機能ID) PUT_FROM(見出し.項目;...) PUT_TO(引数;...)
                  GET_FROM(返信項目;...) GET_TO(明細.項目;...)。対応リストは同じ長さにしてください。
                </p>
              </>
            )}
            {(['XF100', 'XF110', 'XF200', 'XF310'].includes(fn.type) || fn.buttons.length > 0) && (
              <ButtonEditor
                title="操作と呼び出し"
                functionType={fn.type}
                buttons={buttonDefinitions(document, fn)}
                onChange={(buttons) => replace({ ...fn, buttons })}
              />
            )}
            <h3>メニューへの登録</h3>
            {menus.map((menu, menuIndex) => (
              <label key={menu.sourceNodeId ?? `menu:${menuIndex}`} className="check-label">
                <input
                  type="checkbox"
                  checked={menuEntries(menu).some((entry) => entry.functionId === fn.id)}
                  onChange={(event) => {
                    const options = editableMenuEntries(menu);
                    onChange({
                      ...document,
                      menus: menus.map((item) =>
                        item !== menu
                          ? item
                          : withMenuEntries(
                              menu,
                              event.target.checked
                                ? [
                                    ...options,
                                    {
                                      functionId: fn.id,
                                      identity: crypto.randomUUID(),
                                      index: String(
                                        Math.max(
                                          -1,
                                          ...options
                                            .map((entry) => Number(entry.index))
                                            .filter(Number.isSafeInteger),
                                        ) + 1,
                                      ),
                                    },
                                  ]
                                : options.filter((entry) => entry.functionId !== fn.id),
                            ),
                      ),
                    });
                  }}
                />
                {menu.name}
              </label>
            ))}
            <h3>機能のルール</h3>
            <ScriptEditor
              scripts={fn.scripts}
              ownerFunction={fn}
              document={document}
              scope={document.tables.find((table) => table.id === fn.table)}
              searchOwner={{ parent: 'function', parentId: fn.id }}
              launcher={fn.type === 'XF000'}
              syntax={{
                disabled: busy,
                contextKey: [externalRevision, document.id, fn.id].join(':'),
              }}
              onChange={(scripts) => replace({ ...fn, scripts })}
            />
            <details data-definition-retained>
              <summary>保持している元の設定</summary>
              <pre tabIndex={-1} data-native-attributes>
                {JSON.stringify(fn.attributes, null, 2)}
              </pre>
              {retainedNative.length > 0 && (
                <>
                  <h4>元定義の未投影子要素（読み取り専用）</h4>
                  <pre tabIndex={-1} data-native-children>
                    {JSON.stringify(retainedNative, null, 2)}
                  </pre>
                </>
              )}
            </details>
            <button
              className="text-button danger"
              onClick={() => {
                if (window.confirm('この機能定義を削除しますか？')) {
                  const remaining = document.functions.filter((item) => item !== fn);
                  onChange({ ...document, functions: remaining });
                  setSelected(remaining[0] ? functionKey(remaining[0]) : '');
                  // Keep dangling menu references visible for diagnosis rather than erasing them.
                }
              }}
            >
              機能を削除
            </button>
          </fieldset>
        ) : (
          <div className="inspector-empty">
            <Icon name="monitor" size={32} />
            <h3>一覧・入力画面を作成</h3>
            <p>使用するテーブルを選んで、画面の定義を追加してください。</p>
          </div>
        )}
      </div>
      <EditorSystemInspector document={document} busy={busy} onChange={onChange} />
      <ModelerMaintenance
        document={document}
        maintenanceActions={maintenanceActions}
        busy={busy}
        onChange={onChange}
      />
    </section>
  );
}
function DetailEditor({
  document,
  fn,
  externalRevision,
  busy,
  onChange,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  externalRevision: number;
  busy?: boolean;
  onChange: (fn: ModelFunction) => void;
}) {
  const header = document.tables.find((table) => table.id === fn.table);
  if (!header) return null;
  const list = (text: string) =>
    text
      .split(/[;,]/)
      .map((part) => part.trim())
      .filter(Boolean);
  return (
    <div className="detail-editor">
      <h3>見出しと明細の設定</h3>
      <label>
        見出しを検索するキー（; 区切り）
        <input
          aria-label="見出しの検索キー"
          placeholder={primaryKey(header).join(';')}
          value={fn.headerKeys.join(';')}
          onChange={(event) =>
            onChange(editFunctionAttribute(fn, 'HeaderKeyFields', event.target.value))
          }
        />
      </label>
      <label>
        見出しの編集機能
        <select
          aria-label="見出しの編集機能"
          value={fn.attributes.HeaderFunction ?? ''}
          onChange={(event) =>
            onChange({
              ...fn,
              attributes: { ...fn.attributes, HeaderFunction: event.target.value },
            })
          }
        >
          <option value="">指定なし</option>
          {document.functions
            .filter((item) => item.id !== fn.id)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.id})
              </option>
            ))}
        </select>
      </label>
      {fn.details.map((detail, index) => {
        const table = document.tables.find((table) => table.id === detail.table);
        const change = (next: typeof detail) =>
          onChange({ ...fn, details: fn.details.map((item, i) => (i === index ? next : item)) });
        // Transient call edits belong to this exact logical target. The external generation
        // separates same-ID imports/loads; changing the detail table calls newDetail with the
        // same detail ID, so the table must also participate in the identity.
        const detailCallIdentity = JSON.stringify([
          externalRevision,
          document.id,
          fn.id,
          detail.id,
          detail.table,
        ]);
        return (
          <section
            className="detail-editor-panel"
            key={detail.id}
            data-detail-id={detail.id}
            tabIndex={-1}
            aria-label={'明細定義 ' + (index + 1)}
          >
            <div className="two-inputs">
              <label>
                明細名
                <input
                  aria-label="明細名"
                  data-definition-search-key={definitionSearchKey(
                    { kind: 'detail', functionId: fn.id, id: detail.id },
                    'name',
                  )}
                  value={detail.name}
                  onChange={(event) => change({ ...detail, name: event.target.value })}
                />
              </label>
              <label>
                明細テーブル
                <select
                  value={detail.table}
                  onChange={(event) => {
                    const target = document.tables.find((table) => table.id === event.target.value);
                    if (target)
                      change({
                        ...newDetail(detail.id, header, target),
                        sourceNodeId: detail.sourceNodeId,
                        attributes: Object.fromEntries(
                          Object.entries(detail.attributes).filter(
                            ([name]) =>
                              !(functionAttributeMatrix[`${fn.type}/Detail`] ?? []).includes(name),
                          ),
                        ),
                      });
                  }}
                >
                  {document.tables.map((table) => (
                    <option key={table.id} value={table.id}>
                      {table.name} ({table.id})
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="muted">
              見出しの項目と、明細キーの先頭の項目を同じ順番で対応させます。省略時は主キーを使います。
            </p>
            <div className="two-inputs">
              <label>
                対応元の見出し項目
                <input
                  aria-label="対応元の見出し項目"
                  placeholder={primaryKey(header).join(';')}
                  value={detail.headerFields.join(';')}
                  onChange={(event) =>
                    fn.type === 'XF310'
                      ? onChange(editFunctionAttribute(fn, 'HeaderKeyFields', event.target.value))
                      : change({ ...detail, headerFields: list(event.target.value) })
                  }
                />
              </label>
              <label>
                対応先を先頭に並べた明細キー
                <input
                  aria-label="明細キー"
                  placeholder={table ? primaryKey(table).join(';') : ''}
                  value={detail.keyFields.join(';')}
                  onChange={(event) => change({ ...detail, keyFields: list(event.target.value) })}
                />
              </label>
            </div>
            {fn.type === 'XF300' ? (
              <DetailCallEditor
                key={detailCallIdentity}
                document={document}
                fn={fn}
                detail={detail}
                onChange={change}
              />
            ) : (
              <label>
                明細から開く機能
                <select
                  value={detail.attributes.DetailFunction ?? ''}
                  onChange={(event) =>
                    change({
                      ...detail,
                      attributes: { ...detail.attributes, DetailFunction: event.target.value },
                    })
                  }
                >
                  <option value="">指定なし</option>
                  {document.functions
                    .filter((item) => item.id !== fn.id)
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name} ({item.id})
                      </option>
                    ))}
                </select>
              </label>
            )}
            <section aria-label="型別の明細属性">
              {(functionAttributeMatrix[`${fn.type}/Detail`] ?? [])
                .filter(
                  (name) =>
                    !['Caption', 'Order', 'Table', 'KeyFields', 'HeaderKeyFields'].includes(name),
                )
                .map((name) => (
                  <FunctionAttributeControl
                    key={name}
                    name={name}
                    label={`明細属性 ${name}`}
                    value={detail.attributes[name] ?? ''}
                    onChange={(value) =>
                      change({ ...detail, attributes: { ...detail.attributes, [name]: value } })
                    }
                  />
                ))}
            </section>
            <label>
              明細の並び順
              <input
                data-definition-search-key={definitionSearchKey(
                  { kind: 'detail', functionId: fn.id, id: detail.id },
                  'OrderBy',
                )}
                placeholder="テーブル.項目(A);テーブル.項目(D)"
                value={detail.attributes.OrderBy ?? ''}
                onChange={(event) =>
                  change({
                    ...detail,
                    attributes: { ...detail.attributes, OrderBy: event.target.value },
                  })
                }
              />
            </label>
            {fn.type === 'XF300' && (
              <div className="two-inputs">
                <label>
                  明細の初期読取件数（0は全件）
                  <input
                    type="number"
                    min="0"
                    max="2147483647"
                    step="1"
                    aria-label="明細の初期読取件数"
                    value={detail.attributes.InitialReadCount ?? '0'}
                    onChange={(event) =>
                      change({
                        ...detail,
                        attributes: { ...detail.attributes, InitialReadCount: event.target.value },
                      })
                    }
                  />
                </label>
                <label className="check-label">
                  <input
                    type="checkbox"
                    aria-label="明細を初期一覧する"
                    checked={detail.attributes.InitialListing === 'T'}
                    onChange={(event) =>
                      change({
                        ...detail,
                        attributes: {
                          ...detail.attributes,
                          InitialListing: event.target.checked ? 'T' : '',
                        },
                      })
                    }
                  />
                  明細を初期一覧する
                </label>
              </div>
            )}
            <label>
              明細の固定検索条件
              <textarea
                aria-label="明細の固定検索条件"
                data-definition-search-key={definitionSearchKey(
                  { kind: 'detail', functionId: fn.id, id: detail.id },
                  'FixedWhere',
                )}
                rows={3}
                placeholder="項目ID = '値'"
                value={detail.attributes.FixedWhere ?? ''}
                onChange={(event) =>
                  change({
                    ...detail,
                    attributes: { ...detail.attributes, FixedWhere: event.target.value },
                  })
                }
              />
              <small className="muted">
                見出しに対応する明細を、さらにこの条件で絞り込みます。
              </small>
            </label>
            <FieldList
              title="明細の表示項目"
              document={document}
              fn={{ ...fn, table: detail.table }}
              fields={detail.columns}
              onChange={(columns) => change({ ...detail, columns })}
            />
            {(fn.type !== 'XF390' || detail.filters.length > 0) && (
              <FieldList
                title="明細の検索項目"
                document={document}
                fn={{ ...fn, table: detail.table }}
                fields={detail.filters}
                onChange={(filters) => change({ ...detail, filters })}
                search
              />
            )}
            {(fn.type !== 'XF390' || detail.buttons.length > 0) && (
              <ButtonEditor
                title="明細の操作と呼び出し"
                buttons={buttonDefinitions(document, fn, index)}
                onChange={(buttons) => change({ ...detail, buttons })}
              />
            )}
            <ScriptEditor
              scripts={detail.scripts}
              ownerFunction={fn}
              document={document}
              scope={table}
              searchOwner={{ parent: 'detail', parentId: detail.id, functionId: fn.id }}
              syntax={{
                disabled: busy,
                // 明細テーブルの差し替え（同一明細IDのままの内容置換）も論理対象の交代とする。
                contextKey: [externalRevision, document.id, fn.id, detail.id, detail.table].join(
                  ':',
                ),
              }}
              onChange={(scripts) => change({ ...detail, scripts })}
            />
            <div className="definition-tools">
              <button
                type="button"
                className="button secondary small"
                disabled={index === fn.details.length - 1}
                onClick={() => {
                  const details = [...fn.details];
                  [details[index], details[index + 1]] = [details[index + 1]!, details[index]!];
                  onChange({ ...fn, details });
                }}
              >
                タブを後へ
              </button>
              <button
                className="button secondary small"
                disabled={!index}
                onClick={() => {
                  const details = [...fn.details];
                  [details[index - 1], details[index]] = [details[index]!, details[index - 1]!];
                  onChange({ ...fn, details });
                }}
              >
                タブを前へ
              </button>
              <button
                className="text-button danger"
                onClick={() =>
                  onChange({
                    ...fn,
                    details: fn.details.filter((_, i) => i !== index),
                    ...(fn.type === 'XF310' ? { columns: [] } : {}),
                  })
                }
              >
                明細を削除
              </button>
            </div>
            <details>
              <summary>保持している明細の設定</summary>
              <pre>{JSON.stringify(detail.attributes, null, 2)}</pre>
            </details>
          </section>
        );
      })}
      <select
        aria-label="明細テーブルを追加"
        value=""
        disabled={fn.details.length >= (fn.type === 'XF310' ? 1 : fn.type === 'XF390' ? 10 : 20)}
        onChange={(event) => {
          const table = document.tables.find((table) => table.id === event.target.value);
          if (table)
            onChange({
              ...fn,
              details: [...fn.details, newDetail(crypto.randomUUID(), header, table)],
            });
        }}
      >
        <option value="">明細テーブルを追加…</option>
        {document.tables.map((table) => (
          <option key={table.id} value={table.id}>
            {table.name} ({table.id})
          </option>
        ))}
      </select>
    </div>
  );
}
function AddRowListEditor({
  document,
  fn,
  onChange,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  onChange: (fn: ModelFunction) => void;
}) {
  const definition = fn.addRowList;
  const change = (value: NonNullable<ModelFunction['addRowList']>) =>
    onChange({ ...fn, addRowList: value });
  const mapping = (key: 'mapping' | 'headerMapping', label: string) =>
    definition && (
      <section aria-label={label}>
        <h4>{label}</h4>
        {definition[key].map((pair, index) => (
          <div className="two-inputs" key={index}>
            {(['from', 'to'] as const).map((side) => (
              <label key={side}>
                {side === 'from' ? '対応元' : '対応先'} {index + 1}
                <input
                  aria-label={`${label} ${side} ${index + 1}`}
                  value={pair[side]}
                  onChange={(event) =>
                    change({
                      ...definition,
                      [key]: definition[key].map((item, i) =>
                        i === index ? { ...item, [side]: event.target.value } : item,
                      ),
                    })
                  }
                />
              </label>
            ))}
            <button
              type="button"
              className="text-button danger"
              aria-label={`${label} ${index + 1}を削除`}
              onClick={() =>
                change({ ...definition, [key]: definition[key].filter((_, i) => i !== index) })
              }
            >
              対応を削除
            </button>
          </div>
        ))}
        <button
          type="button"
          className="button secondary small"
          onClick={() =>
            change({ ...definition, [key]: [...definition[key], { from: '', to: '' }] })
          }
        >
          {label}の対応を追加
        </button>
      </section>
    );
  return (
    <section className="detail-editor-panel" aria-label="行追加候補の定義">
      <h3>行追加候補</h3>
      <label>
        候補テーブル
        <select
          aria-label="行追加候補テーブル"
          value={definition?.table ?? ''}
          onChange={(event) => {
            if (!event.target.value) {
              const { addRowList: _list, ...rest } = fn;
              onChange(rest);
              return;
            }
            change({
              columns: [],
              filters: [],
              buttons: [{ caption: '選択した行を追加', action: 'ADD_SELECTED' }],
              mapping: [],
              headerMapping: [],
              fixedWhere: '',
              orderBy: '',
              attributes: {},
              ...definition,
              table: event.target.value,
            });
          }}
        >
          <option value="">指定なし</option>
          {document.tables.map((table) => (
            <option key={table.id} value={table.id}>
              {table.name} ({table.id})
            </option>
          ))}
        </select>
      </label>
      {definition && (
        <>
          <p className="runtime-scope-note">
            原典の候補キー交換属性は未照合です。候補テーブルと「候補から明細」の対応を明示するまで候補追加は実行できません。元の設定は保持されます。
          </p>
          {mapping('mapping', '候補から明細')}
          {mapping('headerMapping', '見出しから候補条件')}
          <label>
            候補の固定条件
            <textarea
              aria-label="候補の固定条件"
              value={definition.fixedWhere}
              onChange={(event) => change({ ...definition, fixedWhere: event.target.value })}
            />
          </label>
          <label>
            候補の並び順
            <input
              aria-label="候補の並び順"
              value={definition.orderBy}
              onChange={(event) => change({ ...definition, orderBy: event.target.value })}
            />
          </label>
          <FieldList
            title="候補の表示項目"
            document={document}
            fn={{ ...fn, table: definition.table }}
            fields={definition.columns}
            onChange={(columns) => change({ ...definition, columns })}
          />
          <FieldList
            title="候補の検索条件"
            document={document}
            fn={{ ...fn, table: definition.table }}
            fields={definition.filters}
            search
            onChange={(filters) => change({ ...definition, filters })}
          />
          <ButtonEditor
            title="候補の操作"
            buttons={definition.buttons}
            onChange={(buttons) => change({ ...definition, buttons })}
          />
        </>
      )}
    </section>
  );
}
function FieldList({
  title,
  document,
  fn,
  fields,
  onChange,
  search = false,
  recordLayout = false,
  fnTable,
}: {
  title: string;
  document: ModelDocument;
  fn: ModelFunction;
  fields: ScreenField[];
  onChange: (fields: ScreenField[]) => void;
  search?: boolean;
  recordLayout?: boolean;
  fnTable?: string;
}) {
  const table = document.tables.find((table) => table.id === (fnTable ?? fn.table));
  const options = table
    ? [
        ...table.fields.map((field) => ({ source: table.id + '.' + field.id, name: field.name })),
        ...table.references.flatMap(
          (ref) =>
            document.tables
              .find((item) => item.id === ref.target)
              ?.fields.map((field) => ({
                source: (ref.alias || ref.target) + '.' + field.id,
                name: field.name,
              })) ?? [],
        ),
      ]
    : [];
  function move(index: number, offset: number) {
    const next = [...fields];
    const value = next.splice(index, 1)[0]!;
    next.splice(index + offset, 0, value);
    onChange(next);
  }
  return (
    <div className="screen-fields" role="region" aria-label={title}>
      <h3>{title}</h3>
      {fields.map((field, index) => (
        <div className="screen-field-row" key={index}>
          <input
            type="checkbox"
            aria-label={field.source + ' を表示'}
            checked={field.visible}
            onChange={(event) =>
              onChange(
                fields.map((item, i) =>
                  i === index
                    ? {
                        ...field,
                        visible: event.target.checked,
                        options: [
                          ...optionTokens(field.options).filter((option) => option !== 'HIDDEN'),
                          ...(event.target.checked ? [] : ['HIDDEN']),
                        ].join(','),
                      }
                    : item,
                ),
              )
            }
          />
          <div>
            <label>
              参照項目
              <input
                aria-label={`項目 ${index + 1} DataSource`}
                value={field.source}
                onChange={(event) =>
                  onChange(
                    fields.map((item, i) =>
                      i === index ? { ...item, source: event.target.value } : item,
                    ),
                  )
                }
              />
            </label>
            <strong>
              {options.find((item) => item.source === field.source)?.name ?? field.source}
            </strong>
            <code>{field.source}</code>
            <input
              aria-label={field.source + ' のオプション'}
              placeholder={search ? '例: EQ,VALUE(T)' : '表示・入力オプション'}
              value={field.options}
              onChange={(event) =>
                onChange(
                  fields.map((item, i) =>
                    i === index ? screenFieldWithOptions(field, event.target.value) : item,
                  ),
                )
              }
            />
          </div>
          {fn.type === 'XF390' && (
            <div>
              {['Width', 'Alignment'].map((name) => (
                <FunctionAttributeControl
                  key={name}
                  name={name}
                  label={`項目 ${index + 1} ${name}`}
                  value={field.attributes?.[name] ?? ''}
                  onChange={(value) =>
                    onChange(
                      fields.map((item, i) =>
                        i === index
                          ? { ...item, attributes: { ...item.attributes, [name]: value } }
                          : item,
                      ),
                    )
                  }
                />
              ))}
            </div>
          )}
          {recordLayout && (
            <select
              aria-label={field.source + ' の配置先'}
              value={field.tab ?? ''}
              onChange={(event) =>
                onChange(
                  fields.map((item, i) => {
                    if (i !== index) return item;
                    const { tab: _tab, ...main } = item;
                    return event.target.value ? { ...main, tab: event.target.value } : main;
                  }),
                )
              }
            >
              <option value="">基本項目</option>
              {(fn.tabs ?? []).map((tab, i) => (
                <option key={tab.id} value={tab.id}>
                  {tab.caption || 'タブ ' + (i + 1)}
                </option>
              ))}
            </select>
          )}
          <input
            aria-label={field.source + ' の見出し'}
            placeholder="元の項目名"
            value={field.caption}
            onChange={(event) =>
              onChange(
                fields.map((item, i) =>
                  i === index ? { ...field, caption: event.target.value } : item,
                ),
              )
            }
          />
          <button
            className="icon-button"
            aria-label={field.source + ' を上へ'}
            disabled={!index}
            onClick={() => move(index, -1)}
          >
            <Icon name="up" />
          </button>
          <button
            className="icon-button"
            aria-label={field.source + ' を下へ'}
            disabled={index === fields.length - 1}
            onClick={() => move(index, 1)}
          >
            <Icon name="down" />
          </button>
          <button
            className="icon-button"
            aria-label={field.source + ' を削除'}
            onClick={() => onChange(fields.filter((_, i) => i !== index))}
          >
            <Icon name="close" />
          </button>
        </div>
      ))}
      <select
        aria-label={title + 'を追加'}
        value=""
        onChange={(event) => {
          if (event.target.value)
            onChange([
              ...fields,
              {
                source: event.target.value,
                caption: '',
                options: search ? 'SCAN' : '',
                visible: true,
              },
            ]);
        }}
      >
        <option value="">項目を追加…</option>
        {options
          .filter((item) => search || !fields.some((field) => field.source === item.source))
          .map((option) => (
            <option key={option.source} value={option.source}>
              {option.name} ({option.source})
            </option>
          ))}
      </select>
    </div>
  );
}
