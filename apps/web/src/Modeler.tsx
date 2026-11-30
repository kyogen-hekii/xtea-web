import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { activityTimeout } from './activity';
import {
  autoNumberId,
  optionTokens,
  canMoveTableField,
  moveTableField,
  nativeFieldOrderAttributeFor,
  invalidRetainedNativeSize,
  newField,
  createTable,
  copyTable,
  deleteTable,
  saveTable,
  tableIdentity,
  classificationEntries,
  primaryKey,
  KEY_TYPE_LABELS,
  isTopKey,
  nativeKeyListOrder,
  keyCompositionBlock,
  fieldDeleteBlock,
  fieldDependencies,
  fieldIdentity,
  addTableField,
  deleteTableField,
  tableFieldProperties,
  addTableKey,
  addKeyComponent,
  removeKeyComponent,
  removeTableKey,
  keyDeleteBlock,
  moveKeyComponent,
  setPrimaryKeyFields,
  toggleKeyComponentDirection,
  designDocumentUrl,
  sortSystemTerms,
  systemContentOf,
  systemSourceLinks,
  renderedDiagramWidth,
  setDiagramTableWidth,
  setDiagramTableSplit,
  validDiagramSplit,
  moveDiagramTables,
  shiftDiagramTables,
  autoArrangeDiagram,
  diagramRelation,
  effectiveDiagramTerminals,
  diagramMetadataDiagnostics,
  editDiagramPlacement,
  sampleAt,
  sampleTimeline,
  setDiagramRelation,
  validDiagramWidth,
  MIN_DIAGRAM_WIDTH,
  MAX_DIAGRAM_WIDTH,
  relationLabel,
  modelRelationIdentity,
  moveModelRelation,
  modelRelationDiagnostics,
  modelRelationTerminals,
  modelRelationEndpointLabel,
  type ModelRelation,
  relationshipExistenceLabel,
  resolveModelerSearchMatch,
  resolveDefinitionSearchMatch,
  definitionSearchKey,
  type DefinitionSearchMatch,
  type ModelerSearchMatch,
  type ModelDocument,
  type ClassificationTarget,
  type MaintenanceAction,
  type ModelKeyComponent,
  type ModelTable,
  type SystemContent,
  type SystemTerm,
} from '@xtea/model';
import { Icon, Modal } from './components';
import { ScriptEditor } from './ScriptEditor';
import { ModelerMaintenance } from './ModelerMaintenance';
import { ModelerDomains, FieldDomainSelector } from './ModelerDomains';
import { ModelerFieldProperties } from './ModelerFieldProperties';
import { ModelerClassifications } from './ModelerClassifications';
import { ModelerRoles } from './ModelerRoles';
import { ModelerBusinessFlow } from './ModelerBusinessFlow';
import { ModelerDesignFunctions } from './ModelerDesignFunctions';
import { ModelerFieldUses, ModelerTableUses } from './ModelerTableIO';
import { ModelerRelationship } from './ModelerRelationship';
import { ModelerRelationEdge } from './ModelerRelationEdge';
import { ModelerRelationDetails } from './ModelerRelationDetails';
import { ModelerRelationshipConditions } from './ModelerRelationshipConditions';
import { ModelerRuntimeReference } from './ModelerRuntimeReference';
import { ReferenceEditor } from './ReferenceEditor';
import { DefinitionBookmarks } from './DefinitionBookmarks';
import { ModelerSearch } from './ModelerSearch';
import { ModelerNameReplace } from './ModelerNameReplace';
import { ModelerWholeScan } from './ModelerWholeScan';
import { ModelerNativeStructure } from './ModelerNativeStructure';
import { modelerScanEditorTarget } from './modeler-scan-editor-target';
import { ModelerSubsystems } from './ModelerSubsystems';
import { DefinitionSearch } from './DefinitionSearch';
import { ModelerDdl } from './ModelerDdl';
import { ModelerFieldCopy } from './ModelerFieldCopy';
import { ModelerResourceLink } from './ModelerResourceLink';
import {
  ModelerExternalModels,
  ModelerExternalTableUses,
  ModelerTableSync,
} from './ModelerExternalModels';
import { ModelerManual } from './ModelerManual';
import { ModelerExternalMonitor } from './ModelerExternalMonitor';
import { ModelerDesignOutput } from './ModelerDesignOutput';
import { ModelerGridExport } from './ModelerGridExport';
import { ModelerDiagramOutput } from './ModelerDiagramOutput';
import { ERSampleEditor, ERSlideControls, ERSlidePresentation } from './ModelerERSamples';
import { ModelerImport, ModelerLastMergeLog, modelerImportTitles } from './ModelerImport';
import { ModelerMatrices } from './ModelerMatrices';

type TableNode = Node<{ table: ModelTable; width?: number; sample?: string }>;
function RelationTable({ data, selected }: NodeProps<TableNode>) {
  const table = data.table;
  const keys = primaryKey(table);
  return (
    <div
      className={'model-table-node' + (selected ? ' selected' : '')}
      style={data.width === undefined ? undefined : { width: data.width }}
    >
      <Handle type="target" position={Position.Left} id="table" />
      <Handle type="source" position={Position.Right} id="keys" />
      {Array.from({ length: 42 }, (_, offset) => offset - 1).map((index) => {
        const side =
          index === -1 || (index >= 18 && index <= 22)
            ? Position.Left
            : index >= 23
              ? Position.Top
              : Position.Bottom;
        const fraction =
          index === -1
            ? 50
            : side === Position.Left
              ? (22 - index) * 20
              : side === Position.Top
                ? ((index - 23) / 17) * 100
                : ((17 - index) / 17) * 100;
        // Keep the M10 table connection target as the only .react-flow__handle-left.
        // Top-classed handles can still be positioned on the native left edge.
        const style =
          side === Position.Left ? { top: `${fraction}%`, left: '0%' } : { left: `${fraction}%` };
        const handleSide = side === Position.Left ? Position.Top : side;
        return (
          <span key={index}>
            <Handle
              type="source"
              position={handleSide}
              id={`terminal-${index}`}
              style={{ ...style, opacity: 0, pointerEvents: 'none' }}
            />
            <Handle
              type="target"
              position={handleSide}
              id={`terminal-${index}`}
              style={{ ...style, opacity: 0, pointerEvents: 'none' }}
            />
          </span>
        );
      })}
      <div className="model-table-name">
        <strong>{table.name || table.id}</strong>
        <code>{table.code || table.id}</code>
      </div>
      <div className="model-table-fields">
        {table.fields.length ? (
          table.fields
            .filter((field) => tableFieldProperties(table, field).showOnModel)
            .map((field) => (
              <span
                className={keys.includes(field.id) ? 'model-key' : ''}
                key={field.id}
                title={field.id + ' / ' + field.type}
              >
                {field.name || field.id}
                {keys.includes(field.id) && (
                  <Handle type="source" position={Position.Bottom} id={field.id} />
                )}
              </span>
            ))
        ) : (
          <span className="muted">項目を追加してください</span>
        )}
      </div>
      {data.sample && (
        <pre
          aria-label={`${table.name || table.id} のER例データ`}
          className="nodrag nowheel"
          style={{ maxHeight: '8rem', overflow: 'auto', margin: 4 }}
        >
          {data.sample}
        </pre>
      )}
    </div>
  );
}
const nodeTypes = { table: RelationTable };
const edgeTypes = { relationship: ModelerRelationEdge };
const terminalSide = (index: number) =>
  index >= 23 ? Position.Top : index >= 18 ? Position.Left : Position.Bottom;

function DiagramWidthEditor({
  width,
  busy,
  onCommit,
}: {
  width: number;
  busy: boolean;
  onCommit: (width: number) => void;
}) {
  const effective = width;
  const [draft, setDraft] = useState(String(effective));
  const number = Number(draft);
  const valid = /^\d+$/.test(draft) && validDiagramWidth(number);
  return (
    <div className="diagram-width-editor">
      <label htmlFor="diagram-table-width">この図のボックス幅 (px)</label>
      <input
        id="diagram-table-width"
        aria-label="この図のボックス幅 (px)"
        type="number"
        min={MIN_DIAGRAM_WIDTH}
        max={MAX_DIAGRAM_WIDTH}
        step="1"
        value={draft}
        disabled={busy}
        aria-invalid={!valid}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && valid && !busy) onCommit(number);
        }}
      />
      <button
        className="button secondary small"
        disabled={busy || !valid || number === effective}
        onClick={() => onCommit(number)}
      >
        幅を適用
      </button>
      {!valid && (
        <small role="alert">
          {MIN_DIAGRAM_WIDTH}～{MAX_DIAGRAM_WIDTH} の整数を入力してください。
        </small>
      )}
    </div>
  );
}

function NativeDiagramSplit({
  value,
  busy,
  onCommit,
}: {
  value: string;
  busy: boolean;
  onCommit: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const valid = validDiagramSplit(draft);
  return (
    <div className="diagram-width-editor">
      <label htmlFor="native-table-split">旧Modelerの内部区切り位置 (IntDivLoc)</label>
      <input
        id="native-table-split"
        type="text"
        inputMode="numeric"
        value={draft}
        disabled={busy}
        aria-invalid={draft !== '' && !valid}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button
        type="button"
        className="button secondary small"
        disabled={busy || !valid || value === draft}
        onClick={() => onCommit(draft)}
      >
        内部区切りを適用
      </button>
    </div>
  );
}

export function Modeler({
  projectId,
  document,
  maintenanceActions,
  externalRevision,
  draftRevision,
  dirty,
  historyRevision = 0,
  onChange,
  busy = false,
}: {
  document: ModelDocument;
  projectId: string;
  maintenanceActions: readonly MaintenanceAction[];
  externalRevision: number;
  draftRevision: number;
  dirty: boolean;
  /** Successful Modeler persistence clears inverse-operation buffers, not editable drafts. */
  historyRevision?: number;
  onChange: (document: ModelDocument) => void;
  /** 保存（PUT）の応答待機中。応答がdraftを置き換えるため、待機中の新たな並替は受け付けない。 */
  busy?: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const [search, setSearch] = useState('');
  const [systemOpen, setSystemOpen] = useState(false);
  const [subsystemsOpen, setSubsystemsOpen] = useState(false);
  const [domainsOpen, setDomainsOpen] = useState(false);
  const [conditionsOpen, setConditionsOpen] = useState(false);
  const [ddlOpen, setDdlOpen] = useState(false);
  const [designOutputOpen, setDesignOutputOpen] = useState(false);
  const [matricesOpen, setMatricesOpen] = useState(false);
  const [importMode, setImportMode] = useState<keyof typeof modelerImportTitles>();
  const [classificationsOpen, setClassificationsOpen] = useState(false);
  const [rolesOpen, setRolesOpen] = useState(false);
  const [businessFlowOpen, setBusinessFlowOpen] = useState(false);
  const [roleTarget, setRoleTarget] = useState<{
    kind: 'Role' | 'Task';
    id: string;
  }>();
  const [actionTarget, setActionTarget] = useState<string>();
  const [ioTarget, setIOTarget] = useState<string>();
  const [ioFieldTarget, setIOFieldTarget] = useState<string>();
  const [tableFieldTarget, setTableFieldTarget] = useState<{ table: string; field: string }>();
  const [designFunctionsOpen, setDesignFunctionsOpen] = useState(false);
  const [functionTarget, setFunctionTarget] = useState<number>();
  const [domainCreateFor, setDomainCreateFor] = useState<{
    table: string;
    field: string;
  }>();
  const [searchTarget, setSearchTarget] = useState<ModelerSearchMatch & { query: string }>();
  const [scriptTarget, setScriptTarget] = useState<{
    query: string;
    match: DefinitionSearchMatch;
  }>();
  useEffect(() => {
    if (!scriptTarget) return;
    // Consume each navigation request once; unrelated edits must not reselect the old hit.
    const consume = () =>
      setScriptTarget((current) => (current === scriptTarget ? undefined : current));
    if (
      busy ||
      !resolveDefinitionSearchMatch(document, scriptTarget.query, scriptTarget.match, 'tables')
    ) {
      consume();
      return;
    }
    const cancel = activityTimeout(() => {
      if (
        resolveDefinitionSearchMatch(document, scriptTarget.query, scriptTarget.match, 'tables')
      ) {
        const key = definitionSearchKey(scriptTarget.match.owner, scriptTarget.match.attribute);
        const input = Array.from(
          window.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
            '[data-definition-search-key]',
          ),
        ).find(
          (element) =>
            element.dataset.definitionSearchKey === key &&
            element.value === scriptTarget.match.snapshot,
        );
        if (input) {
          input.closest('details')?.setAttribute('open', '');
          input.focus();
          input.setSelectionRange(scriptTarget.match.start, scriptTarget.match.end);
          input.scrollIntoView({ block: 'nearest' });
        }
      }
      consume();
    }, 30);
    return cancel;
  }, [document, scriptTarget, busy]);
  // Focus the live editor control, not a copy of the value in the result list.
  useEffect(() => {
    if (!searchTarget) return;
    const consume = () =>
      setSearchTarget((current) => (current === searchTarget ? undefined : current));
    if (busy || !resolveModelerSearchMatch(document, searchTarget.query, searchTarget)) {
      consume();
      return;
    }
    const cancel = activityTimeout(() => {
      if (busy || !resolveModelerSearchMatch(document, searchTarget.query, searchTarget)) {
        consume();
        return;
      }
      const key = JSON.stringify(searchTarget.owner) + ':' + searchTarget.attribute;
      const input = Array.from(
        documentRoot().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
          '[data-modeler-search-key]',
        ),
      ).find((element) => element.dataset.modelerSearchKey === key);
      if (
        input &&
        !input.disabled &&
        input.value.slice(searchTarget.start, searchTarget.end) === searchTarget.matched
      ) {
        input.closest('details')?.setAttribute('open', '');
        input.focus();
        input.setSelectionRange(searchTarget.start, searchTarget.end);
        input.scrollIntoView({ block: 'nearest' });
      }
      consume();
    }, 50);
    return cancel;
  }, [searchTarget, document, busy]);
  function documentRoot() {
    return window.document;
  }
  function navigate(query: string, match: ModelerSearchMatch) {
    if (busy || !resolveModelerSearchMatch(document, query, match)) return;
    setSearchTarget({ ...match, query });
    if (
      match.owner.kind === 'system' ||
      match.owner.kind === 'term' ||
      match.owner.kind === 'maintenance'
    )
      setSystemOpen(true);
    if (match.owner.kind === 'domain') {
      setDomainCreateFor(undefined);
      setDomainsOpen(true);
    }
    if (match.owner.kind === 'table' || match.owner.kind === 'field') {
      setSystemOpen(false);
      setDomainsOpen(false);
      setSearch('');
      setGroup('');
      setSelected(match.owner.kind === 'table' ? match.owner.id : match.owner.tableId);
    }
  }
  const [group, setGroup] = useState(document.diagrams[0]?.id ?? document.groups[0]?.id ?? '');
  const diagram = document.diagrams.find((item) => item.id === group);
  const timeline = useMemo(
    () => (document.kind === 'design' && diagram ? sampleTimeline(document, diagram) : undefined),
    [document, diagram],
  );
  const [slide, setSlide] = useState<number>();
  const [slidePresentation, setSlidePresentation] = useState(false);
  useEffect(() => {
    setSlide(undefined);
    setSlidePresentation(false);
  }, [document.id, group, externalRevision, historyRevision]);
  const slidePlayable = !!timeline?.tracks.size && !timeline.problems.length;
  const [connecting, setConnecting] = useState<{ from: string; to: string }>();
  const [editingRelation, setEditingRelation] = useState<ModelRelation>();
  const [selectedRelationIdentity, setSelectedRelationIdentity] = useState('');
  const activeRelation = document.relationships.find(
    (item) => modelRelationIdentity(item) === selectedRelationIdentity,
  );
  const [selectedTables, setSelectedTables] = useState<string[]>([]);
  const [selectedRelations, setSelectedRelations] = useState<string[]>([]);
  const [endpointDraft, setEndpointDraft] = useState<Record<string, number>>({});
  const [transientPositions, setTransientPositions] = useState<
    Record<string, { x: number; y: number }>
  >({});
  const [diagramUndo, setDiagramUndo] = useState<{
    id: string;
    before: ModelDocument['diagrams'][number];
    after: ModelDocument['diagrams'][number];
  }>();
  useEffect(() => {
    setSelectedTables([]);
    setSelectedRelations([]);
    setEndpointDraft({});
    setTransientPositions({});
    setDiagramUndo(undefined);
    setSelectedRelationIdentity('');
    setEditingRelation(undefined);
  }, [document.id, group]);
  // Global replay/revert must not leave stale drag buffers or a second inverse snapshot.
  useEffect(() => {
    setEndpointDraft({});
    setTransientPositions({});
    setDiagramUndo(undefined);
    setConnecting(undefined);
    setEditingRelation(undefined);
    setSelectedTables((ids) =>
      ids.filter((id) => document.tables.some((table) => table.id === id)),
    );
    setSelectedRelations((ids) =>
      ids.filter((id) => document.relationships.some((relation) => relation.id === id)),
    );
    if (
      group &&
      !document.diagrams.some((item) => item.id === group) &&
      !document.groups.some((item) => item.id === group)
    )
      setGroup('');
    const owner = document.tables.find((table) => tableIdentity(table) === tableIdentitySelection);
    if (owner) setSelected(owner.id);
    else if (!document.tables.some((table) => table.id === selected)) setSelected(undefined);
  }, [externalRevision, historyRevision]);
  function commitDiagram(next: ModelDocument) {
    if (busy || !diagram || next === document) return;
    const after = next.diagrams.find((item) => item.id === diagram.id);
    if (!after || after === diagram) return;
    setDiagramUndo({ id: diagram.id, before: diagram, after });
    onChange(next);
  }
  function runPlacement(
    kind: 'table' | 'relationship',
    id: string,
    operation: 'add' | 'delete' | -1 | 1,
  ) {
    if (!diagram || busy) return;
    try {
      commitDiagram(editDiagramPlacement(document, diagram.id, kind, id, operation));
      setPlacementError('');
      if (operation === 'delete' && kind === 'table')
        setSelectedTables((ids) => ids.filter((selected) => selected !== id));
      if (operation === 'delete' && kind === 'relationship')
        setSelectedRelations((ids) => ids.filter((selected) => selected !== id));
    } catch (cause) {
      setPlacementError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  const tables = document.tables.filter(
    (table) =>
      (!group ||
        (diagram
          ? diagram.nodes.some((node) => node.table === table.id && node.visible)
          : table.group === group)) &&
      (!search ||
        (table.id + table.name + table.code + table.fields.map((field) => field.name).join(' '))
          .toLowerCase()
          .includes(search.toLowerCase())),
  );
  const nodes: TableNode[] = tables.map((table) => ({
    id: table.id,
    type: 'table',
    position:
      transientPositions[table.id] ??
      diagram?.nodes.find((node) => node.table === table.id) ??
      table.position,
    selected: selectedTables.includes(table.id),
    data: {
      table,
      sample:
        slidePlayable && slide !== undefined
          ? sampleAt(timeline?.tracks.get(table.id), slide)
          : undefined,
      width: diagram
        ? renderedDiagramWidth(
            diagram.nodes.find((node) => node.table === table.id)?.attributes ?? {},
          )
        : undefined,
    },
  }));
  const edges = useMemo(
    () =>
      (document.kind === 'design'
        ? document.relationships.map((relation) => ({
            id:
              document.relationships.filter((item) => item.id === relation.id).length === 1
                ? relation.id
                : modelRelationIdentity(relation),
            source: relation.from,
            target: relation.to,
            label: `${relationLabel(relation.type)} — ${relationshipExistenceLabel(document, relation)}`,
            type: 'relationship',
            data: {
              kind: 'relationship',
              ...modelRelationTerminals(document, relation),
              diagnostics: modelRelationDiagnostics(document, relation),
              sourceLabel: modelRelationEndpointLabel(document, relation, 'source'),
              targetLabel: modelRelationEndpointLabel(document, relation, 'target'),
              ...(diagram
                ? {
                    sourcePosition: terminalSide(
                      effectiveDiagramTerminals(diagram, relation.id, relation.from, relation.to)
                        .sourceIndex,
                    ),
                    targetPosition: terminalSide(
                      effectiveDiagramTerminals(diagram, relation.id, relation.from, relation.to)
                        .targetIndex,
                    ),
                  }
                : {}),
            },
            selected: selectedRelations.includes(relation.id),
            ...(diagram
              ? {
                  sourceHandle: `terminal-${effectiveDiagramTerminals(diagram, relation.id, relation.from, relation.to).sourceIndex}`,
                  targetHandle: `terminal-${effectiveDiagramTerminals(diagram, relation.id, relation.from, relation.to).targetIndex}`,
                }
              : {}),
          }))
        : document.tables.flatMap((table) =>
            table.references.map((reference) => ({
              id: table.id + ':' + reference.id,
              source: reference.target,
              target: table.id,
              label: reference.enforce ? '参照・削除制約' : '参照',
              type: 'smoothstep',
              data: { kind: 'reference' },
            })),
          )
      )
        .filter(
          (edge) =>
            tables.some((table) => table.id === edge.source) &&
            tables.some((table) => table.id === edge.target) &&
            (!diagram ||
              edge.data.kind !== 'relationship' ||
              (diagramRelation(diagram, edge.id)?.visible ?? !diagram.nativeRelationsExplicit)),
        )
        .map((edge) => ({
          ...edge,
          style: { stroke: '#398d86', strokeWidth: 1.5 },
        })),
    [document, tables, selectedRelations, diagram],
  );
  const [tableIdentitySelection, setTableIdentitySelection] = useState<string>();
  const [tableError, setTableError] = useState('');
  const [placementError, setPlacementError] = useState('');
  const [relationOrderError, setRelationOrderError] = useState('');
  useEffect(() => setPlacementError(''), [diagram?.id, externalRevision]);
  const activeTable =
    document.tables.find(
      (table) => tableIdentity(table) === tableIdentitySelection && table.id === selected,
    ) ?? document.tables.find((table) => table.id === selected);
  function applyTable(action: () => { document: ModelDocument; table?: ModelTable }) {
    try {
      const result = action();
      setDiagramUndo(undefined);
      onChange(result.document);
      if (result.table) {
        setSelected(result.table.id);
        setTableIdentitySelection(tableIdentity(result.table));
      }
      setTableError('');
      return true;
    } catch (error) {
      setTableError(error instanceof Error ? error.message : String(error));
      return false;
    }
  }
  function replace(table: ModelTable) {
    if (!activeTable) return;
    applyTable(() => ({
      document: saveTable(document, tableIdentity(activeTable), table),
    }));
  }
  function add() {
    applyTable(() => createTable(document, group));
  }
  return (
    <section className="modeler-workspace" aria-busy={busy}>
      <div className="studio-toolbar">
        <div>
          <p className="eyebrow">MODELER</p>
          <h2>データモデル</h2>
          <p className="muted">
            テーブルを選んで項目を編集。キーの接続点から関連先へ線を引き、両端のキーを選べます。
          </p>
        </div>
        <button className="button primary" disabled={busy} onClick={add}>
          <Icon name="plus" />
          テーブルを追加
        </button>
      </div>
      <button className="button secondary" onClick={() => setSubsystemsOpen((open) => !open)}>
        アプリケーション構成
      </button>
      {subsystemsOpen && (
        <ModelerSubsystems
          key={`subsystems:${document.id}:${externalRevision}`}
          document={document}
          onChange={onChange}
          busy={busy}
          onTable={(id) => {
            setSubsystemsOpen(false);
            setSearch('');
            setGroup('');
            setSelected(id);
            setTableIdentitySelection(undefined);
            setTableFieldTarget(undefined);
          }}
          onIO={(index, id) => {
            setFunctionTarget(index);
            setIOTarget(id);
            setIOFieldTarget(undefined);
            setDesignFunctionsOpen(true);
          }}
        />
      )}
      <div className="modeler-tools">
        <input
          aria-label="モデルを検索"
          placeholder="テーブル・項目を検索…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <select
          aria-label="アプリケーションで絞り込む"
          value={group}
          disabled={busy}
          onChange={(event) => setGroup(event.target.value)}
        >
          <option value="">すべてのアプリケーション</option>
          {document.groups.map((item) => (
            <option value={item.id} key={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => {
            let index = document.diagrams.length + 1;
            while (
              document.diagrams.some((item) => item.id === `DIAGRAM_${index}`) ||
              document.groups.some((item) => item.id === `DIAGRAM_${index}`)
            )
              index++;
            const id = `DIAGRAM_${index}`;
            onChange({
              ...document,
              groups: [...document.groups, { id, name: `図 ${index}` }],
              diagrams: [
                ...document.diagrams,
                {
                  id,
                  name: `図 ${index}`,
                  attributes: {},
                  nodes: [],
                  relations: [],
                  ...(document.kind === 'design' ? { nativeRelationsExplicit: true } : {}),
                },
              ],
            });
            setGroup(id);
          }}
        >
          図を追加
        </button>
        {diagram && (
          <label>
            この図にテーブルを配置{' '}
            <select
              aria-label="この図にテーブルを配置"
              value=""
              disabled={busy}
              onChange={(event) => {
                const table = document.tables.find((item) => item.id === event.target.value);
                if (!table) return;
                if (document.kind === 'design') {
                  runPlacement('table', table.id, 'add');
                  return;
                }
                commitDiagram({
                  ...document,
                  diagrams: document.diagrams.map((item) =>
                    item.id === diagram.id
                      ? {
                          ...item,
                          nodes: [
                            ...item.nodes,
                            {
                              table: table.id,
                              x: 48 + item.nodes.length * 80,
                              y: 48 + item.nodes.length * 80,
                              visible: true,
                              instance: '',
                              attributes: {},
                            },
                          ],
                        }
                      : item,
                  ),
                });
              }}
            >
              <option value="">テーブルを選択</option>
              {document.tables
                .filter((table) => !diagram.nodes.some((node) => node.table === table.id))
                .map((table) => (
                  <option value={table.id} key={table.id}>
                    {table.name || table.id}
                  </option>
                ))}
            </select>
          </label>
        )}
        <button
          className="button secondary"
          disabled={busy || !!diagram}
          onClick={() =>
            onChange({
              ...document,
              tables: document.tables.map((table, index) => ({
                ...table,
                position: {
                  x: (index % 3) * 660,
                  y: Math.floor(index / 3) * 150,
                },
              })),
            })
          }
        >
          一覧のテーブルを整列する
        </button>
        {document.kind === 'design' && (
          <button
            className="button secondary"
            disabled={busy || !document.relationships.length}
            onClick={() => setConditionsOpen(true)}
          >
            関連の存在条件
          </button>
        )}
        {diagram && (
          <>
            <button
              className="button secondary"
              disabled={busy || !diagram.nodes.length}
              onClick={() => commitDiagram(autoArrangeDiagram(document, diagram.id))}
            >
              位置と幅を自動調整
            </button>
            <button
              className="button secondary"
              disabled={
                busy ||
                !diagramUndo ||
                diagramUndo.id !== diagram.id ||
                diagramUndo.after !== diagram
              }
              onClick={() => {
                if (diagramUndo?.id === diagram.id && diagramUndo.after === diagram) {
                  onChange({
                    ...document,
                    diagrams: document.diagrams.map((item) =>
                      item.id === diagram.id ? diagramUndo.before : item,
                    ),
                  });
                  setDiagramUndo(undefined);
                }
              }}
            >
              図の操作を元に戻す
            </button>
            <button
              className="button secondary"
              disabled={busy || !diagram.nodes.length}
              onClick={() =>
                setSelectedTables(
                  diagram.nodes.filter((node) => node.visible).map((node) => node.table),
                )
              }
            >
              全テーブルを選択
            </button>
            {(
              [
                ['左', -24, 0],
                ['右', 24, 0],
                ['上', 0, -24],
                ['下', 0, 24],
              ] as const
            ).map(([label, dx, dy]) => (
              <button
                key={label}
                className="button secondary"
                disabled={busy || !selectedTables.length}
                onClick={() =>
                  commitDiagram(
                    shiftDiagramTables(document, diagram.id, new Set(selectedTables), dx, dy),
                  )
                }
              >
                選択を{label}へ移動
              </button>
            ))}
            <button
              className="button secondary"
              disabled={busy || !selectedRelations.length}
              onClick={() => {
                let next = document;
                for (const id of selectedRelations)
                  next = setDiagramRelation(next, diagram.id, id, {
                    visible: false,
                  });
                commitDiagram(next);
                setSelectedRelations([]);
              }}
            >
              選択した関連を非表示
            </button>
            <label>
              関連を復元・追加{' '}
              <select
                aria-label="非表示の関連を復元"
                disabled={busy}
                value=""
                onChange={(event) => {
                  commitDiagram(
                    setDiagramRelation(document, diagram.id, event.target.value, { visible: true }),
                  );
                }}
              >
                <option value="">非表示の関連を選択</option>
                {document.relationships
                  .filter(
                    (relation) =>
                      diagram.nodes.some((node) => node.table === relation.from && node.visible) &&
                      diagram.nodes.some((node) => node.table === relation.to && node.visible) &&
                      (diagramRelation(diagram, relation.id)?.visible === false ||
                        (diagram.nativeRelationsExplicit &&
                          !diagramRelation(diagram, relation.id))),
                  )
                  .map((relation) => (
                    <option value={relation.id} key={relation.id}>
                      {relation.id}
                    </option>
                  ))}
              </select>
            </label>
          </>
        )}
        {/* 保存中（busy）は応答が下書きを置き換えるため、開く操作自体を無効化する（RV-01）。 */}
        <button className="button secondary" disabled={busy} onClick={() => setSystemOpen(true)}>
          <Icon name="edit" />
          システム定義
        </button>
        {document.kind === 'design' && (
          <>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setClassificationsOpen(true)}
            >
              分類辞書
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setRoleTarget(undefined);
                setActionTarget(undefined);
                setRolesOpen(true);
              }}
            >
              職種別担当業務
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setBusinessFlowOpen(true)}
            >
              業務フロー
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setFunctionTarget(undefined);
                setIOTarget(undefined);
                setDesignFunctionsOpen(true);
              }}
            >
              設計機能
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setDomainsOpen(true)}
            >
              共有データタイプ
            </button>
            <ModelerManual
              projectId={projectId}
              documentId={document.id}
              revision={draftRevision}
              disabled={busy || dirty || !draftRevision}
            />
            <button className="button secondary" disabled={busy} onClick={() => setDdlOpen(true)}>
              DDLの設定と出力
            </button>
            <button className="button secondary" onClick={() => setDesignOutputOpen(true)}>
              一覧・設計書出力
            </button>
            <ModelerDiagramOutput document={document} group={group} />
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setMatricesOpen(true)}
            >
              マトリックスリスト
            </button>
            {(['bulk', 'sql', 'merge'] as const).map((mode) => (
              <button
                key={mode}
                className="button secondary"
                disabled={busy}
                onClick={() => setImportMode(mode)}
              >
                {modelerImportTitles[mode]}
              </button>
            ))}
            {document.modelerMergeLog && <ModelerLastMergeLog log={document.modelerMergeLog} />}
          </>
        )}
        <span className="muted">{tables.length} テーブル</span>
        <ModelerGridExport
          projectId={projectId}
          document={document}
          kind="tables"
          label="テーブル一覧"
        >
          <label>
            テーブル定義を選ぶ
            <select
              aria-label="テーブル定義を選ぶ"
              value={activeTable ? tableIdentity(activeTable) : ''}
              onChange={(event) => {
                const table = document.tables.find(
                  (item) => tableIdentity(item) === event.target.value,
                );
                if (!table) return;
                setSelected(table.id);
                setTableIdentitySelection(tableIdentity(table));
                setTableError('');
              }}
            >
              <option value="">テーブルを選択</option>
              {[...document.tables]
                .sort((a, b) =>
                  (a.attributes.SortKey ?? '').localeCompare(b.attributes.SortKey ?? ''),
                )
                .map((table, index) => (
                  <option key={tableIdentity(table)} value={tableIdentity(table)}>
                    {table.name || '名称なし'} (
                    {table.sourceNodeId && table.id === `native:${table.sourceNodeId}`
                      ? 'IDなし'
                      : table.id}
                    ) · {table.group || '未割当'} · {table.sourceNodeId ?? `Web ${index + 1}`}
                  </option>
                ))}
            </select>
          </label>
        </ModelerGridExport>
      </div>
      <DefinitionBookmarks
        key={`table-bookmarks:${document.id}:${externalRevision}`}
        documentId={document.id}
        ownerIds={document.tables.map((table) => table.id)}
        selectedId={selected}
        busy={busy}
        kind="モデルのテーブル"
        onSelect={(id) => {
          setSearch('');
          setGroup('');
          setSystemOpen(false);
          setDomainsOpen(false);
          setSelected(id);
        }}
        focusEditor={() => window.document.querySelector('.modeler-inspector .table-editor input')}
      />
      {document.kind === 'design' && (
        <ModelerNativeStructure
          key={document.id}
          document={document}
          busy={!!busy}
          onChange={onChange}
        />
      )}
      {document.kind === 'design' && (
        <ModelerExternalMonitor
          key={`${projectId}:${document.id}`}
          projectId={projectId}
          document={document}
          busy={!!busy}
          select={(id) => {
            setSearch('');
            setGroup('');
            setSelected(id);
          }}
        />
      )}
      <ModelerSearch document={document} onNavigate={navigate} />
      <ModelerWholeScan
        key={`whole-scan:${projectId}:${document.id}:${externalRevision}`}
        projectId={projectId}
        document={document}
        busy={!!busy}
        editorTarget={(address) => {
          const target = modelerScanEditorTarget(document, address);
          if (!target) return;
          return () => {
            if (target.kind === 'Function') {
              setFunctionTarget(target.index);
              setIOTarget(target.io);
              setIOFieldTarget(target.field);
              setDesignFunctionsOpen(true);
            } else {
              setRoleTarget({ kind: target.kind, id: target.id });
              setActionTarget(target.action);
              setRolesOpen(true);
            }
          };
        }}
        externalRevision={externalRevision}
        onChange={onChange}
        selectedTableId={selected}
        onNavigateOwner={(address) => {
          if (address.collection === 'relationships') {
            const relation = document.relationships.find(
              (item) =>
                (item.sourceNodeId ? `source:${item.sourceNodeId}` : item.id) === address.ids[0],
            );
            if (relation) setSelectedRelationIdentity(modelRelationIdentity(relation));
          } else if (['diagrams', 'diagramNodes', 'erSamples'].includes(address.collection)) {
            setSystemOpen(false);
            setDomainsOpen(false);
            setGroup(address.ids[0] ?? '');
          } else if (
            ['tables', 'fields', 'keys', 'keyComponents', 'tableScripts', 'references'].includes(
              address.collection,
            )
          ) {
            setSystemOpen(false);
            setDomainsOpen(false);
            setGroup('');
            setSearch('');
            setSelected(address.ids[0]);
            if (address.collection === 'fields')
              activityTimeout(() => {
                const field = Array.from(
                  window.document.querySelectorAll('.field-definition'),
                ).find((node) =>
                  Array.from(node.querySelectorAll('input[aria-label]')).some(
                    (input) => input.getAttribute('aria-label') === address.ids[1] + ' の項目名',
                  ),
                );
                field?.setAttribute('open', '');
                field?.scrollIntoView({ block: 'nearest' });
              }, 50);
          }
        }}
      />
      <ModelerNameReplace
        document={document}
        externalRevision={externalRevision}
        busy={busy}
        onChange={onChange}
      />
      {document.kind === 'runtime' && (
        <DefinitionSearch
          document={document}
          area="tables"
          onQueryChange={() => setScriptTarget(undefined)}
          onNavigate={(query, match) => {
            if (
              busy ||
              !resolveDefinitionSearchMatch(document, query, match, 'tables') ||
              match.owner.kind !== 'script'
            )
              return;
            setScriptTarget({ query, match });
            setSearch('');
            setGroup('');
            setSelected(match.owner.parentId);
          }}
        />
      )}
      {document.kind === 'design' && (
        <div className="modeler-tools">
          <label>
            関連定義を選ぶ
            <select
              aria-label="関連定義を選ぶ"
              value={activeRelation ? selectedRelationIdentity : ''}
              disabled={busy}
              onChange={(event) => {
                setSelectedRelationIdentity(event.target.value);
                const relation = document.relationships.find(
                  (item) => modelRelationIdentity(item) === event.target.value,
                );
                setSelectedRelations(relation ? [relation.id] : []);
              }}
            >
              <option value="">関連を選択</option>
              {document.relationships.map((relation) => (
                <option
                  key={modelRelationIdentity(relation)}
                  value={modelRelationIdentity(relation)}
                >
                  {relationLabel(relation.type)} · {relation.from} → {relation.to} ({relation.id})
                </option>
              ))}
            </select>
          </label>
          {activeRelation &&
            ([-1, 1] as const).map((offset) => (
              <button
                key={offset}
                type="button"
                className="button secondary small"
                disabled={
                  busy ||
                  !document.relationships[document.relationships.indexOf(activeRelation) + offset]
                }
                onClick={() => {
                  try {
                    onChange(moveModelRelation(document, activeRelation, offset));
                    setRelationOrderError('');
                  } catch (cause) {
                    setRelationOrderError(cause instanceof Error ? cause.message : String(cause));
                  }
                }}
              >
                関連定義を{offset < 0 ? '前へ' : '後へ'}
              </button>
            ))}
          {relationOrderError && <p role="alert">{relationOrderError}</p>}
          {document.relationships.some(
            (relation) => modelRelationDiagnostics(document, relation).length > 0,
          ) && (
            <details>
              <summary>関連の診断（元定義は保持）</summary>
              {document.relationships.flatMap((relation) =>
                modelRelationDiagnostics(document, relation).map((message) => (
                  <p key={modelRelationIdentity(relation) + message}>
                    {relation.id}: {message}
                  </p>
                )),
              )}
            </details>
          )}
        </div>
      )}
      {diagram && document.kind === 'design' && (
        <details className="system-editor">
          <summary>図の配置と順序</summary>
          <label>
            関連を配置{' '}
            <select
              aria-label="図に配置する関連"
              value=""
              disabled={busy}
              onChange={(e) => {
                if (e.target.value) runPlacement('relationship', e.target.value, 'add');
              }}
            >
              <option value="">選択してください</option>
              {document.relationships
                .filter(
                  (relation) => !diagram.relations.some((row) => row.relationship === relation.id),
                )
                .map((relation) => (
                  <option key={modelRelationIdentity(relation)} value={relation.id}>
                    {relation.id} · {relation.from} → {relation.to}
                  </option>
                ))}
            </select>
          </label>
          {(['table', 'relationship'] as const).map((kind) => (
            <ol key={kind} aria-label={kind === 'table' ? 'テーブルの配置順' : '関連の配置順'}>
              {(kind === 'table'
                ? diagram.nodes.map((item) => item.table)
                : diagram.relations.map((item) => item.relationship)
              ).map((id, index) => (
                <li key={`${index}:${id}`}>
                  {id}{' '}
                  {(
                    [
                      [-1, '前へ'],
                      [1, '後へ'],
                      ['delete', '解除'],
                    ] as const
                  ).map(([op, label]) => (
                    <button
                      key={label}
                      type="button"
                      className="button secondary small"
                      aria-label={`${id} の配置を${label}`}
                      disabled={busy}
                      onClick={() => runPlacement(kind, id, op)}
                    >
                      {label}
                    </button>
                  ))}
                </li>
              ))}
            </ol>
          ))}
          {placementError && <p role="alert">{placementError}</p>}
        </details>
      )}
      {diagram && diagramMetadataDiagnostics(diagram).length > 0 && (
        <div role="status" className="muted">
          読み込んだ図の配置メタデータが不正です (表示には安全な初期値を使用):{' '}
          {diagramMetadataDiagnostics(diagram).join(' / ')}
        </div>
      )}
      {timeline && (slidePlayable || !!timeline.problems.length) && (
        <>
          <ERSlideControls
            key={`${document.id}:${group}:${externalRevision}:${historyRevision}`}
            frame={slide}
            last={timeline.last}
            playable={slidePlayable}
            onFrame={setSlide}
            onPresent={() => setSlidePresentation(true)}
          />
          {slidePresentation && diagram && slidePlayable && (
            <ERSlidePresentation
              document={document}
              diagram={diagram}
              last={timeline.last}
              onClose={() => setSlidePresentation(false)}
            />
          )}
          {!!timeline.problems.length && (
            <p role="alert">ER例データを再生できません: {timeline.problems.join(' / ')}</p>
          )}
        </>
      )}
      <div className="modeler-panels">
        <div className="modeler-canvas" aria-label="ER図">
          <ReactFlow
            key={document.id + group}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            minZoom={0.12}
            maxZoom={1.7}
            nodesDraggable={!busy}
            elementsSelectable={!busy}
            selectionOnDrag
            multiSelectionKeyCode="Shift"
            onNodeClick={(_, node) => setSelected(node.id)}
            onNodeDragStop={(_, node, dragged) => {
              if (busy) return;
              const moved = dragged.length ? dragged : [node];
              const positions = new Map(moved.map((entry) => [entry.id, entry.position]));
              if (diagram) commitDiagram(moveDiagramTables(document, diagram.id, positions));
              else
                onChange({
                  ...document,
                  tables: document.tables.map((table) =>
                    positions.has(table.id)
                      ? { ...table, position: positions.get(table.id)! }
                      : table,
                  ),
                });
              setTransientPositions({});
            }}
            onEdgeClick={(event, edge) => {
              if (busy) return;
              const relation = document.relationships.find(
                (item) => modelRelationIdentity(item) === edge.id || item.id === edge.id,
              );
              if (relation) setSelectedRelationIdentity(modelRelationIdentity(relation));
              const relationId = relation?.id ?? edge.id;
              setSelectedRelations((previous) =>
                event.shiftKey
                  ? previous.includes(relationId)
                    ? previous.filter((id) => id !== relationId)
                    : [...previous, relationId]
                  : [relationId],
              );
            }}
            onNodesChange={(changes) => {
              if (busy) return;
              const selections = changes.filter((change) => change.type === 'select');
              if (selections.length)
                setSelectedTables((previous) => {
                  const next = new Set(previous);
                  for (const change of selections) {
                    if (change.selected) next.add(change.id);
                    else next.delete(change.id);
                  }
                  return [...next];
                });
              const moved = changes.filter(
                (change) => change.type === 'position' && change.position,
              );
              if (moved.length)
                setTransientPositions((previous) => {
                  const next = { ...previous };
                  for (const change of moved)
                    if (change.type === 'position' && change.position)
                      next[change.id] = change.position;
                  return next;
                });
            }}
            onConnect={(connection) => {
              if (
                !busy &&
                connection.source &&
                connection.target &&
                connection.source !== connection.target
              )
                setConnecting({
                  from: connection.source,
                  to: connection.target,
                });
            }}
            deleteKeyCode={null}
            nodesConnectable
          >
            <Background gap={24} color="#dbe4e2" />
            <Controls />
            <MiniMap
              nodeColor="#789e8d"
              maskColor="#34443a18"
              style={{ width: 140, height: 90 }}
              pannable
              zoomable
            />
          </ReactFlow>
          {!document.tables.length && (
            <div className="canvas-empty">
              <Icon name="grid" size={32} />
              <strong>最初のテーブルから始めましょう</strong>
              <p>項目と関連が、この図に並びます。</p>
            </div>
          )}
        </div>
        <aside className="modeler-inspector">
          {document.kind === 'design' && activeRelation && (
            <ModelerRelationDetails
              key={modelRelationIdentity(activeRelation)}
              document={document}
              relation={activeRelation}
              busy={busy}
              onChange={onChange}
              onEdit={setEditingRelation}
            />
          )}
          {diagram &&
            selectedRelations.length === 1 &&
            (() => {
              const relation = document.relationships.find(
                (item) => item.id === selectedRelations[0],
              );
              if (!relation) return null;
              const placement = diagramRelation(diagram, relation.id);
              return (
                <div className="diagram-relation-editor">
                  <strong>関連 {relation.id} の接続位置</strong>
                  {(['sourceIndex', 'targetIndex'] as const).map((key) => (
                    <label key={key}>
                      {key === 'sourceIndex' ? '始点' : '終点'} (
                      {key === 'sourceIndex' ? relation.from : relation.to})
                      <input
                        type="range"
                        min={-1}
                        max={40}
                        step={1}
                        aria-label={
                          key === 'sourceIndex'
                            ? '始点をドラッグして移動'
                            : '終点をドラッグして移動'
                        }
                        value={endpointDraft[relation.id + key] ?? placement?.[key] ?? -1}
                        disabled={busy}
                        onChange={(event) =>
                          setEndpointDraft((current) => ({
                            ...current,
                            [relation.id + key]: Number(event.target.value),
                          }))
                        }
                        onPointerUp={(event) => {
                          if (busy) return;
                          const value = Number(event.currentTarget.value);
                          commitDiagram(
                            setDiagramRelation(document, diagram.id, relation.id, { [key]: value }),
                          );
                          setEndpointDraft((current) => {
                            const next = { ...current };
                            delete next[relation.id + key];
                            return next;
                          });
                        }}
                        onKeyUp={(event) => {
                          if (
                            busy ||
                            ![
                              'ArrowLeft',
                              'ArrowRight',
                              'ArrowUp',
                              'ArrowDown',
                              'Home',
                              'End',
                            ].includes(event.key)
                          )
                            return;
                          commitDiagram(
                            setDiagramRelation(document, diagram.id, relation.id, {
                              [key]: Number(event.currentTarget.value),
                            }),
                          );
                          setEndpointDraft((current) => {
                            const next = { ...current };
                            delete next[relation.id + key];
                            return next;
                          });
                        }}
                      />
                      <select
                        aria-label={key === 'sourceIndex' ? '関連の始点位置' : '関連の終点位置'}
                        value={placement?.[key] ?? -1}
                        disabled={busy}
                        onChange={(event) =>
                          commitDiagram(
                            setDiagramRelation(document, diagram.id, relation.id, {
                              [key]: Number(event.target.value),
                            }),
                          )
                        }
                      >
                        <option value={-1}>自動</option>
                        {Array.from({ length: 41 }, (_, index) => (
                          <option key={index} value={index}>
                            {index} {index <= 17 ? '下' : index <= 22 ? '左' : '上'}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              );
            })()}
          {diagram &&
            selected &&
            diagram.nodes.some((node) => node.table === selected && node.visible) && (
              <DiagramWidthEditor
                key={
                  diagram.id +
                  ':' +
                  selected +
                  ':' +
                  (diagram.nodes.find((node) => node.table === selected)?.attributes.ExtDivLoc ??
                    '')
                }
                width={renderedDiagramWidth(
                  diagram.nodes.find((node) => node.table === selected)?.attributes ?? {},
                )}
                busy={busy}
                onCommit={(width) => {
                  if (!busy)
                    commitDiagram(setDiagramTableWidth(document, diagram.id, selected, width));
                }}
              />
            )}
          {document.kind === 'design' &&
            diagram &&
            selected &&
            document.diagrams.filter((item) => item.id === diagram.id).length === 1 &&
            diagram.nodes.filter((node) => node.table === selected).length === 1 &&
            (() => {
              const value =
                diagram.nodes.find((node) => node.table === selected)!.attributes.IntDivLoc ?? '';
              return (
                <NativeDiagramSplit
                  key={JSON.stringify([diagram.id, selected, value, externalRevision])}
                  value={value}
                  busy={busy}
                  onCommit={(next) =>
                    commitDiagram(setDiagramTableSplit(document, diagram.id, selected, next))
                  }
                />
              );
            })()}
          {tableError && <p role="alert">{tableError}</p>}
          {document.kind === 'design' && diagram && activeTable && (
            <ERSampleEditor
              key={`${diagram.id}:${tableIdentity(activeTable)}:${externalRevision}:${historyRevision}`}
              document={document}
              diagram={diagram}
              table={activeTable.id}
              busy={busy}
              onChange={(next) => {
                setSlide(undefined);
                commitDiagram(next);
              }}
            />
          )}
          {activeTable ? (
            <TableEditor
              key={`${tableIdentity(activeTable)}:${externalRevision}`}
              projectId={projectId}
              table={activeTable}
              externalRevision={externalRevision}
              documentKind={document.kind}
              document={document}
              onDocumentChange={onChange}
              fieldTarget={
                tableFieldTarget?.table === activeTable.id ? tableFieldTarget : undefined
              }
              onNavigateFunction={(index, ioId, field) => {
                setFunctionTarget(index);
                setIOTarget(ioId);
                setIOFieldTarget(field);
                setDesignFunctionsOpen(true);
              }}
              onCreateDomain={(table, field) => {
                setDomainCreateFor({ table, field });
                setDomainsOpen(true);
              }}
              relationships={document.relationships}
              busy={busy}
              onChange={replace}
              onSaveMetadata={(draft) =>
                applyTable(() => ({
                  document: saveTable(document, tableIdentity(activeTable), draft),
                  table: draft,
                }))
              }
              onCopy={() => applyTable(() => copyTable(document, tableIdentity(activeTable)))}
              onDelete={() => {
                if (
                  window.confirm(
                    'テーブル定義を削除しますか？ 参照や業務データは自動削除されません。',
                  )
                ) {
                  if (
                    applyTable(() => ({
                      document: deleteTable(document, tableIdentity(activeTable)),
                    }))
                  ) {
                    setSelected(undefined);
                    setTableIdentitySelection(undefined);
                  }
                }
              }}
            />
          ) : (
            <div className="inspector-empty">
              <Icon name="edit" size={24} />
              <h3>テーブルの詳細</h3>
              <p>図のテーブルをクリックすると、項目・キー・関連を編集できます。</p>
              <div className="table-selector">
                {tables.map((table) => (
                  <button
                    key={tableIdentity(table)}
                    onClick={() => {
                      setSelected(table.id);
                      setTableIdentitySelection(tableIdentity(table));
                    }}
                  >
                    <strong>{table.name}</strong>
                    <code>{table.code || table.id}</code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
      {editingRelation && document.kind === 'design' && (
        <ModelerRelationship
          document={document}
          relation={editingRelation}
          from={editingRelation.from}
          to={editingRelation.to}
          busy={busy}
          onChange={onChange}
          onClose={() => setEditingRelation(undefined)}
        />
      )}
      {conditionsOpen && document.kind === 'design' && (
        <ModelerRelationshipConditions
          key={`${document.id}:${externalRevision}`}
          document={document}
          initialId={selectedRelations[0]}
          busy={busy}
          onChange={onChange}
          onClose={() => setConditionsOpen(false)}
        />
      )}
      {connecting &&
        (document.kind === 'design' ? (
          <ModelerRelationship
            document={document}
            from={connecting.from}
            to={connecting.to}
            busy={busy}
            onChange={(next) => {
              const created = next.relationships.find(
                (relation) => !document.relationships.some((current) => current.id === relation.id),
              );
              if (created && diagram) {
                // Web/M12 policy: show the new relation in the active diagram only.
                // Native Modeler.java 26027–26031 instead visits every eligible Subsystem.
                onChange(
                  setDiagramRelation(next, diagram.id, created.id, {
                    visible: true,
                  }),
                );
              } else onChange(next);
            }}
            onClose={() => setConnecting(undefined)}
          />
        ) : (
          <ModelerRuntimeReference
            document={document}
            from={connecting.from}
            to={connecting.to}
            busy={busy}
            onChange={onChange}
            onClose={() => setConnecting(undefined)}
          />
        ))}
      {designOutputOpen && (
        <ModelerDesignOutput
          document={document}
          projectId={projectId}
          onClose={() => setDesignOutputOpen(false)}
        />
      )}
      {businessFlowOpen && (
        <ModelerBusinessFlow
          key={`business-flow:${document.id}:${externalRevision}:${historyRevision}`}
          document={document}
          busy={busy}
          onChange={onChange}
          onClose={() => setBusinessFlowOpen(false)}
          onNavigateOwner={(kind, id) => {
            setBusinessFlowOpen(false);
            setRoleTarget({ kind, id });
            setActionTarget(undefined);
            setRolesOpen(true);
          }}
        />
      )}
      {rolesOpen && (
        <ModelerRoles
          projectId={projectId}
          key={`roles:${document.id}:${externalRevision}:${roleTarget?.id ?? ''}`}
          document={document}
          busy={busy}
          initialSelection={roleTarget}
          initialActionId={actionTarget}
          onNavigateFunction={(index, ioId) => {
            setRolesOpen(false);
            setFunctionTarget(index);
            setIOTarget(ioId);
            setDesignFunctionsOpen(true);
          }}
          onChange={onChange}
          onClose={() => {
            setRolesOpen(false);
            setRoleTarget(undefined);
            setActionTarget(undefined);
          }}
        />
      )}
      {designFunctionsOpen && (
        <ModelerDesignFunctions
          projectId={projectId}
          key={`design-functions:${document.id}:${externalRevision}:${functionTarget ?? ''}`}
          document={document}
          initialIndex={functionTarget}
          initialIOId={ioTarget}
          initialField={ioFieldTarget}
          onChange={onChange}
          busy={busy}
          onClose={() => {
            setDesignFunctionsOpen(false);
            setIOTarget(undefined);
            setIOFieldTarget(undefined);
          }}
          onNavigateTable={(id, field) => {
            setDesignFunctionsOpen(false);
            setIOTarget(undefined);
            setIOFieldTarget(undefined);
            setSearch('');
            setGroup('');
            setSelected(id);
            setTableFieldTarget(field ? { table: id, field } : undefined);
          }}
          onNavigateTask={(id, actionId) => {
            setDesignFunctionsOpen(false);
            setRoleTarget({ kind: 'Task', id });
            setActionTarget(actionId);
            setRolesOpen(true);
          }}
        />
      )}
      {classificationsOpen && (
        <ModelerClassifications
          projectId={projectId}
          key={`classifications:${document.id}:${externalRevision}`}
          document={document}
          busy={busy}
          onChange={onChange}
          onClose={() => setClassificationsOpen(false)}
          onNavigate={(target: ClassificationTarget) => {
            setClassificationsOpen(false);
            if (target.kind === 'table') {
              setGroup('');
              setSearch('');
              setSelected(target.id);
              setTableIdentitySelection(target.identity);
            } else if (target.kind === 'function') {
              setFunctionTarget(target.index);
              setIOTarget(undefined);
              setDesignFunctionsOpen(true);
            } else {
              setRoleTarget({
                kind: target.kind === 'role' ? 'Role' : 'Task',
                id: target.id,
              });
              setRolesOpen(true);
            }
          }}
        />
      )}
      {matricesOpen && document.kind === 'design' && (
        <ModelerMatrices
          key={`matrices:${document.id}:${externalRevision}`}
          projectId={projectId}
          document={document}
          onClose={() => setMatricesOpen(false)}
        />
      )}
      {importMode && document.kind === 'design' && (
        <ModelerImport
          key={`${document.id}:${externalRevision}:${importMode}`}
          mode={importMode}
          projectId={projectId}
          document={document}
          busy={busy}
          onChange={onChange}
          onClose={() => setImportMode(undefined)}
        />
      )}
      {ddlOpen && (
        <ModelerDdl
          projectId={projectId}
          key={`ddl:${document.id}:${externalRevision}:${historyRevision}`}
          document={document}
          busy={busy}
          inputError={tableError}
          onChange={onChange}
          onClose={() => setDdlOpen(false)}
        />
      )}
      {domainsOpen && (
        <ModelerDomains
          projectId={projectId}
          key={`domains:${document.id}:${externalRevision}`}
          document={document}
          onChange={onChange}
          onClose={() => {
            setDomainsOpen(false);
            setDomainCreateFor(undefined);
          }}
          onNavigateField={(table, field) => {
            setDomainsOpen(false);
            setDomainCreateFor(undefined);
            setGroup('');
            setSearch('');
            setSelected(table);
            activityTimeout(() => {
              const details = Array.from(
                window.document.querySelectorAll('.field-definition'),
              ).find((node) => node.querySelector('code')?.textContent === field);
              details?.setAttribute('open', '');
              details?.scrollIntoView({ block: 'nearest' });
            }, 50);
          }}
          createFor={domainCreateFor}
          busy={busy}
          searchTarget={searchTarget?.owner.kind === 'domain' ? searchTarget : undefined}
        />
      )}
      {systemOpen && (
        <SystemEditor
          key={`system:${document.id}:${externalRevision}`}
          projectId={projectId}
          document={document}
          externalRevision={externalRevision}
          maintenanceActions={maintenanceActions}
          busy={busy}
          onChange={onChange}
          onClose={() => setSystemOpen(false)}
          searchTarget={
            searchTarget?.owner.kind === 'system' ||
            searchTarget?.owner.kind === 'term' ||
            searchTarget?.owner.kind === 'maintenance'
              ? searchTarget
              : undefined
          }
        />
      )}
    </section>
  );
}
function SystemEditor({
  projectId,
  document,
  externalRevision,
  maintenanceActions,
  busy,
  onChange,
  onClose,
  searchTarget,
}: {
  projectId: string;
  document: ModelDocument;
  externalRevision: number;
  maintenanceActions: readonly MaintenanceAction[];
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
  onClose: () => void;
  searchTarget?: ModelerSearchMatch;
}) {
  const system = systemContentOf(document);
  const [selectedTermId, setSelectedTermId] = useState<string>();
  useEffect(() => {
    if (searchTarget?.owner.kind === 'term') setSelectedTermId(searchTarget.owner.id);
  }, [searchTarget]);
  const selectedTerm = system.terms.find((term) => term.id === selectedTermId);
  function replaceSystem(next: SystemContent) {
    onChange({ ...document, system: next });
  }
  function replaceTerm(term: SystemTerm) {
    replaceSystem({
      ...system,
      // 原典と同じく、一覧順はSortKeyのコード単位昇順へ常に正規化して保存する。
      terms: sortSystemTerms(system.terms.map((item) => (item.id === term.id ? term : item))),
    });
  }
  function addTerm() {
    // 原典の新規作成（Res_ja S2236）と同じ初期タイトル。並びは空SortKeyで先頭になる。
    const term: SystemTerm = {
      id: crypto.randomUUID(),
      header: '新規用語定義',
      description: '',
      htmlFileName: '',
      sortKey: '',
      attributes: {},
    };
    replaceSystem({
      ...system,
      terms: sortSystemTerms([...system.terms, term]),
    });
    setSelectedTermId(term.id);
  }
  return (
    <Modal title="システム定義" onClose={onClose}>
      <div className="system-editor">
        {/* 保存中（busy）はPUT応答が下書きを置き換えるため、変更操作をすべて無効化する（RV-01）。
            一覧の行選択は下書きを変えないため許可する。 */}
        <div className="two-inputs">
          <label>
            システム名
            <input
              data-modeler-search-key={JSON.stringify({ kind: 'system' }) + ':name'}
              aria-label="システム名"
              disabled={busy}
              value={document.name}
              onChange={(event) => onChange({ ...document, name: event.target.value })}
            />
          </label>
          <label>
            バージョン
            <input
              data-modeler-search-key={JSON.stringify({ kind: 'system' }) + ':version'}
              aria-label="バージョン"
              disabled={busy}
              value={system.version}
              onChange={(event) => replaceSystem({ ...system, version: event.target.value })}
            />
          </label>
        </div>
        <label>
          システムの説明
          <textarea
            data-modeler-search-key={JSON.stringify({ kind: 'system' }) + ':description'}
            aria-label="システムの説明"
            rows={5}
            disabled={busy}
            value={system.description}
            onChange={(event) => replaceSystem({ ...system, description: event.target.value })}
          />
        </label>
        <div className="two-inputs">
          <label>
            参照元ファイル
            <input
              data-modeler-search-key={JSON.stringify({ kind: 'system' }) + ':refFiles'}
              aria-label="参照元ファイル"
              placeholder="*None"
              disabled={busy}
              value={system.refFiles}
              onChange={(event) => replaceSystem({ ...system, refFiles: event.target.value })}
            />
          </label>
          <label>
            外部資料Path様式
            <input
              data-modeler-search-key={JSON.stringify({ kind: 'system' }) + ':docFileFormat'}
              aria-label="外部資料Path様式"
              placeholder="*None"
              disabled={busy}
              value={system.docFileFormat}
              onChange={(event) => replaceSystem({ ...system, docFileFormat: event.target.value })}
            />
          </label>
        </div>
        <p className="muted">
          参照元ファイルはこの定義を参照するコンテンツファイル名（;区切り）。外部資料Path様式は
          &lt;CURRENT&gt;（定義と同じ場所）に機能ID・機能名を組み合わせた資料パスの様式（;区切り）。
        </p>
        {document.kind === 'design' && (
          <ModelerExternalModels projectId={projectId} references={system.refFiles} />
        )}
        <h3>ログインスクリプト・共用関数</h3>
        {(['LoginScript', 'ScriptFunctions'] as const).map((kind) => {
          const existing = document.scripts.find(
            (script) => script.id === kind || script.event === kind,
          );
          const scripts = existing ? [existing] : [];
          return (
            <section key={kind} aria-label={kind}>
              <h4>{kind === 'LoginScript' ? 'ログインスクリプト' : '共用関数'}</h4>
              <ScriptEditor
                scripts={scripts}
                document={document}
                shared
                syntax={{
                  disabled: busy,
                  contextKey: JSON.stringify([externalRevision, document.id, kind]),
                }}
                onChange={(next) =>
                  onChange({
                    ...document,
                    scripts: [
                      ...document.scripts.filter((script) => script !== existing),
                      ...next.map((script) => ({
                        ...script,
                        id: kind,
                        event: kind,
                      })),
                    ],
                  })
                }
              />
            </section>
          );
        })}
        <div className="section-heading">
          <h3>用語とルール</h3>
          <button className="button secondary small" onClick={addTerm} disabled={busy}>
            <Icon name="plus" />
            用語を追加
          </button>
        </div>
        <table className="system-terms" aria-label="用語とルール">
          <thead>
            <tr>
              <th>#</th>
              <th>ID（一覧順）</th>
              <th>タイトル</th>
              <th>説明</th>
              <th>外部ファイル名</th>
            </tr>
          </thead>
          <tbody>
            {system.terms.map((term, index) => (
              <tr
                key={term.id}
                className={term.id === selectedTermId ? 'selected' : ''}
                onClick={() => setSelectedTermId(term.id)}
              >
                <td>{index + 1}</td>
                <td>
                  <code>{term.sortKey}</code>
                </td>
                <td>{term.header || <span className="muted">（無題）</span>}</td>
                <td className="system-term-description">
                  {term.description.split('\n')[0] || <span className="muted">（空欄）</span>}
                  {term.description.includes('\n') && '…'}
                </td>
                <td>
                  <TermSourceLinks projectId={projectId} htmlFileName={term.htmlFileName} />
                </td>
              </tr>
            ))}
            {!system.terms.length && (
              <tr>
                <td colSpan={5} className="muted">
                  用語とルールはありません。
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {selectedTerm ? (
          <div className="system-term-editor">
            <div className="two-inputs">
              <label>
                タイトル
                <input
                  data-modeler-search-key={
                    JSON.stringify({ kind: 'term', id: selectedTerm.id }) + ':header'
                  }
                  aria-label="用語のタイトル"
                  disabled={busy}
                  value={selectedTerm.header}
                  onChange={(event) => replaceTerm({ ...selectedTerm, header: event.target.value })}
                />
              </label>
              <label>
                ID（一覧順）
                <input
                  data-modeler-search-key={
                    JSON.stringify({ kind: 'term', id: selectedTerm.id }) + ':sortKey'
                  }
                  aria-label="用語の一覧順"
                  disabled={busy}
                  value={selectedTerm.sortKey}
                  onChange={(event) =>
                    replaceTerm({
                      ...selectedTerm,
                      sortKey: event.target.value,
                    })
                  }
                />
              </label>
            </div>
            <label>
              外部ファイル名（HTMLファイル名 または URL。; 区切り）
              <input
                data-modeler-search-key={
                  JSON.stringify({ kind: 'term', id: selectedTerm.id }) + ':htmlFileName'
                }
                aria-label="用語の外部ファイル名"
                disabled={busy}
                value={selectedTerm.htmlFileName}
                onChange={(event) =>
                  replaceTerm({
                    ...selectedTerm,
                    htmlFileName: event.target.value,
                  })
                }
              />
            </label>
            <label>
              説明
              <textarea
                data-modeler-search-key={
                  JSON.stringify({ kind: 'term', id: selectedTerm.id }) + ':description'
                }
                aria-label="用語の説明"
                rows={4}
                disabled={busy}
                value={selectedTerm.description}
                onChange={(event) =>
                  replaceTerm({
                    ...selectedTerm,
                    description: event.target.value,
                  })
                }
              />
            </label>
            <button
              className="text-button danger"
              disabled={busy}
              onClick={() => {
                replaceSystem({
                  ...system,
                  terms: system.terms.filter((item) => item.id !== selectedTerm.id),
                });
                setSelectedTermId(undefined);
              }}
            >
              用語を削除
            </button>
          </div>
        ) : (
          <p className="muted">一覧で行を選ぶと編集できます。</p>
        )}
        <ModelerMaintenance
          document={document}
          maintenanceActions={maintenanceActions}
          busy={!!busy}
          onChange={onChange}
          searchTarget={searchTarget?.owner.kind === 'maintenance' ? searchTarget : undefined}
        />
      </div>
    </Modal>
  );
}

function TermSourceLinks({ projectId, htmlFileName }: { projectId: string; htmlFileName: string }) {
  const links = systemSourceLinks(htmlFileName);
  if (!links.length) return <span className="muted">なし</span>;
  return links.map((link, index) => {
    const url = link.kind === 'url' ? designDocumentUrl(link.text) : undefined;
    const key = link.text + index;
    if (url)
      return (
        <a key={key} href={url} target="_blank" rel="noopener noreferrer">
          {link.text}
        </a>
      );
    if (link.kind === 'file-uri') return <small key={key}>{link.text}（file:は開けません）</small>;
    return <ModelerResourceLink key={key} projectId={projectId} reference={link.text} />;
  });
}
function TableEditor({
  projectId,
  table,
  externalRevision,
  documentKind,
  document,
  onDocumentChange,
  onCreateDomain,
  onNavigateFunction,
  fieldTarget,
  relationships,
  busy,
  onChange,
  onSaveMetadata,
  onCopy,
  onDelete,
}: {
  projectId: string;
  table: ModelTable;
  externalRevision: number;
  documentKind: ModelDocument['kind'];
  document: ModelDocument;
  onDocumentChange: (document: ModelDocument) => void;
  onCreateDomain: (table: string, field: string) => void;
  onNavigateFunction: (index: number, ioId: string, field?: string) => void;
  fieldTarget?: { table: string; field: string };
  relationships: ModelDocument['relationships'];
  busy?: boolean;
  onChange: (table: ModelTable) => void;
  onSaveMetadata: (table: ModelTable) => void;
  onCopy: () => void;
  onDelete: () => void;
}) {
  const [metadata, setMetadata] = useState(table);
  const [fieldError, setFieldError] = useState('');
  const fieldDetails = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!fieldTarget || !fieldDetails.current) return;
    fieldDetails.current.open = true;
    fieldDetails.current.querySelector('summary')?.focus();
  }, [fieldTarget]);
  useEffect(() => {
    setMetadata((draft) => ({
      ...draft,
      name: table.name,
      description: table.description,
    }));
  }, [table.name, table.description]);
  const keys = primaryKey(table);
  // 関係使用中のPKは構成を変えられない（S5586と同じ規則）。キーに含まれる項目は
  // 削除できない（S3858）。どちらもUIの無効化とモデル側の変換で同じ根拠を使う。
  const pkBlock = keyCompositionBlock(
    relationships,
    table.id,
    table.keys.find((key) => key.type === 'PK') ?? { type: 'PK', fields: [] },
  );
  return (
    <div className="table-editor">
      <p className="eyebrow">TABLE</p>
      <label>
        テーブル名
        <input
          data-modeler-search-key={JSON.stringify({ kind: 'table', id: table.id }) + ':name'}
          aria-label="テーブル名"
          value={metadata.name}
          disabled={busy}
          onChange={(event) => {
            setMetadata({ ...metadata, name: event.target.value });
            if (event.target.value.trim()) onChange({ ...table, name: event.target.value });
          }}
        />
      </label>
      <div className="two-inputs">
        <label>
          テーブルID
          <input
            aria-label="テーブルID"
            disabled={busy}
            value={metadata.id}
            onChange={(event) => setMetadata({ ...metadata, id: event.target.value })}
          />
        </label>
        <label>
          エイリアス
          <input
            aria-label="テーブルエイリアス"
            disabled={busy}
            value={metadata.attributes.Alias ?? ''}
            onChange={(event) =>
              setMetadata({
                ...metadata,
                attributes: {
                  ...metadata.attributes,
                  Alias: event.target.value,
                },
              })
            }
          />
        </label>
      </div>
      <div className="two-inputs">
        <label>
          一覧順
          <input
            aria-label="テーブル一覧順"
            disabled={busy}
            value={metadata.attributes.SortKey ?? ''}
            onChange={(event) =>
              setMetadata({
                ...metadata,
                code: event.target.value,
                attributes: {
                  ...metadata.attributes,
                  SortKey: event.target.value,
                },
              })
            }
          />
        </label>
        <label>
          テーブルタイプ
          <select
            aria-label="テーブルタイプ"
            disabled={busy}
            value={metadata.attributes.TableTypeID ?? ''}
            onChange={(event) =>
              setMetadata({
                ...metadata,
                attributes: {
                  ...metadata.attributes,
                  TableTypeID: event.target.value,
                },
              })
            }
          >
            <option value="">未指定</option>
            {metadata.attributes.TableTypeID &&
              !classificationEntries(document, 'TableType').some(
                (item) => item.attributes.ID === metadata.attributes.TableTypeID,
              ) && (
                <option value={metadata.attributes.TableTypeID}>
                  不明: {metadata.attributes.TableTypeID}
                </option>
              )}
            {classificationEntries(document, 'TableType').map((item) => (
              <option key={item.id} value={item.attributes.ID}>
                {item.attributes.Name || item.attributes.ID}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label>
        参照先ファイル
        <input
          aria-label="テーブル参照先ファイル"
          disabled={busy}
          value={metadata.attributes.SynchFile ?? ''}
          onChange={(event) =>
            setMetadata({
              ...metadata,
              attributes: {
                ...metadata.attributes,
                SynchFile: event.target.value,
              },
            })
          }
        />
      </label>
      {documentKind === 'design' &&
        !!table.attributes.SynchFile &&
        table.attributes.SynchFile.toUpperCase() !== '*NONE' && (
          <ModelerTableSync
            key={table.attributes.SynchFile}
            projectId={projectId}
            document={document}
            table={table}
            busy={busy}
            onChange={onDocumentChange}
          />
        )}
      <label>
        説明
        <textarea
          aria-label="テーブル説明"
          disabled={busy}
          data-modeler-search-key={JSON.stringify({ kind: 'table', id: table.id }) + ':description'}
          value={metadata.description}
          onChange={(event) => {
            setMetadata({ ...metadata, description: event.target.value });
            onChange({ ...table, description: event.target.value });
          }}
        />
      </label>
      {documentKind === 'design' && (
        <>
          <ModelerGridExport
            projectId={projectId}
            document={document}
            kind="table-uses"
            label="利用機能一覧"
            index={document.tables.indexOf(table)}
          >
            <ModelerTableUses
              document={document}
              tableId={table.id}
              navigateFunction={onNavigateFunction}
            />
          </ModelerGridExport>
          {systemContentOf(document).refFiles && (
            <ModelerExternalTableUses
              projectId={projectId}
              documentId={document.id}
              tableId={table.id}
            />
          )}
        </>
      )}
      <p>
        所属:{' '}
        {(document.groups.find((item) => item.id === table.group)?.name ?? table.group) || '未割当'}{' '}
        · 一次識別子 (読取専用): {keys.join(', ') || 'なし'}
      </p>
      <div className="modeler-tools">
        <button
          className="button primary small"
          disabled={busy}
          onClick={() => {
            // ReferenceEditor writes these table attributes directly to the canonical
            // table. Its edits (including undo/redo) must not be replaced by this
            // panel's independently buffered metadata draft.
            const attributes = { ...metadata.attributes };
            for (const key of ['RangeKey', 'ActiveWhere', 'DeleteOperation']) {
              if (Object.hasOwn(table.attributes, key)) attributes[key] = table.attributes[key]!;
              else delete attributes[key];
            }
            onSaveMetadata({
              ...table,
              id: metadata.id,
              name: metadata.name,
              code: metadata.code,
              description: metadata.description,
              attributes,
            });
          }}
        >
          テーブル属性を確定
        </button>
        <button className="button secondary small" disabled={busy} onClick={onCopy}>
          テーブルをコピー
        </button>
      </div>
      <div className="section-heading">
        <ModelerGridExport
          projectId={projectId}
          document={document}
          kind="fields"
          label="項目一覧"
          index={document.tables.indexOf(table)}
        >
          <h3>項目とキー</h3>
        </ModelerGridExport>
        <button
          className="button secondary small"
          disabled={busy}
          onClick={() => {
            if (documentKind === 'design') {
              try {
                onDocumentChange(addTableField(document, table.id));
                setFieldError('');
              } catch (e) {
                setFieldError(String(e));
              }
              return;
            }
            let i = table.fields.length + 1;
            while (table.fields.some((field) => field.id === 'FIELD_' + i)) i++;
            onChange({
              ...table,
              fields: [...table.fields, newField('FIELD_' + i, '新しい項目')],
            });
          }}
        >
          <Icon name="plus" />
          項目を追加
        </button>
      </div>
      {documentKind === 'design' && (
        <ModelerFieldCopy
          key={table.id}
          document={document}
          table={table}
          busy={busy}
          onChange={onDocumentChange}
        />
      )}
      {fieldError && <p role="alert">{fieldError}</p>}
      {table.fields.map((field) => {
        const deleteBlock =
          documentKind === 'design'
            ? fieldDependencies(document, table, field).join('、') || undefined
            : fieldDeleteBlock(table, field.id);
        const invalidUserSize =
          documentKind === 'runtime' &&
          document.attributes.UserTable === table.id &&
          field.id === 'IDUSER' &&
          invalidRetainedNativeSize(field);
        return (
          <details
            ref={fieldTarget?.field === field.id ? fieldDetails : undefined}
            className="field-definition"
            key={fieldIdentity(field)}
          >
            <summary>
              <span className={keys.includes(field.id) ? 'key-badge' : 'field-badge'}>
                {keys.includes(field.id) ? 'PK' : field.virtual ? '算' : '項'}
              </span>
              <strong>{field.name || field.id}</strong>
              <code>{field.type}</code>
              <span className="field-order">
                {(['up', 'down'] as const).map((direction) => (
                  <button
                    type="button"
                    key={direction}
                    className="order-button"
                    aria-label={field.id + (direction === 'up' ? ' を上へ移動' : ' を下へ移動')}
                    title={direction === 'up' ? '1つ上へ移動' : '1つ下へ移動'}
                    disabled={busy || !canMoveTableField(table, field.id, direction)}
                    onClick={(event) => {
                      // summaryの開閉を起こさず、文書種別から決めた形式の順序属性だけを
                      // 保ちながら、共通のonChange経由でモデル変換を適用する。
                      event.preventDefault();
                      event.stopPropagation();
                      onChange(
                        moveTableField(
                          table,
                          field.id,
                          direction,
                          nativeFieldOrderAttributeFor(documentKind),
                        ),
                      );
                    }}
                  >
                    <Icon name={direction} size={12} />
                  </button>
                ))}
              </span>
            </summary>
            <fieldset
              disabled={busy}
              className="field-definition-body"
              style={{ border: 0, minWidth: 0 }}
            >
              <code>{field.id}</code>
              {documentKind === 'design' && (
                <ModelerFieldUses
                  document={document}
                  tableId={table.id}
                  fieldId={field.id}
                  navigateFunction={onNavigateFunction}
                />
              )}
              {documentKind === 'design' && (
                <ModelerFieldProperties
                  document={document}
                  table={table}
                  field={field}
                  busy={!!busy}
                  onChange={onDocumentChange}
                />
              )}
              <label>
                項目名
                <input
                  value={field.name}
                  data-modeler-search-key={
                    JSON.stringify({
                      kind: 'field',
                      tableId: table.id,
                      id: field.id,
                    }) + ':name'
                  }
                  aria-label={field.id + ' の項目名'}
                  onChange={(event) =>
                    onChange({
                      ...table,
                      fields: table.fields.map((item) =>
                        item.id === field.id ? { ...field, name: event.target.value } : item,
                      ),
                    })
                  }
                />
              </label>
              <FieldDomainSelector
                document={document}
                tableId={table.id}
                fieldId={field.id}
                busy={!!busy}
                onChange={onDocumentChange}
                onCreate={onCreateDomain}
              />
              <label>
                型
                <select
                  aria-label={field.id + ' の型'}
                  disabled={busy || !!field.domainId}
                  value={field.type}
                  onChange={(event) =>
                    onChange({
                      ...table,
                      fields: table.fields.map((item) =>
                        item.id === field.id ? { ...field, type: event.target.value } : item,
                      ),
                    })
                  }
                >
                  {[
                    ...new Set([
                      field.type,
                      'VARCHAR',
                      'CHAR',
                      'INTEGER',
                      'BIGINT',
                      'DECIMAL',
                      'DATE',
                      'TIME',
                      'TIMESTAMP',
                      'BOOLEAN',
                      ...(documentKind === 'runtime'
                        ? ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB']
                        : []),
                    ]),
                  ].map((type) => (
                    <option key={type}>{type}</option>
                  ))}
                </select>
              </label>
              {documentKind === 'runtime' &&
                (field.type === 'BYTEA' || field.attributes.ByteaTypeField !== undefined) && (
                  <label>
                    BYTEAの型項目ID（同じテーブル）
                    <input
                      aria-label={field.id + ' のBYTEA型項目'}
                      value={field.attributes.ByteaTypeField ?? ''}
                      onChange={(event) =>
                        onChange({
                          ...table,
                          fields: table.fields.map((item) =>
                            item.id === field.id
                              ? {
                                  ...item,
                                  attributes: {
                                    ...item.attributes,
                                    ByteaTypeField: event.target.value,
                                  },
                                }
                              : item,
                          ),
                        })
                      }
                    />
                    <small>BYTEA以外では参照されません。</small>
                  </label>
                )}
              {documentKind === 'runtime' &&
                ['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'].includes(field.type) && (
                  <p className="muted">
                    ネイティブバイナリはファイル選択で入出力できます。JDBC互換は未検証で、外部編集の自動反映は未対応です。
                  </p>
                )}
              <div className="two-inputs">
                <div>
                  <label>
                    長さ
                    <input
                      type="number"
                      min="0"
                      max="1000000"
                      aria-label={field.id + ' の長さ'}
                      value={field.size}
                      disabled={busy || !!field.domainId}
                      onChange={(event) =>
                        onChange({
                          ...table,
                          fields: table.fields.map((item) =>
                            item.id === field.id
                              ? {
                                  ...field,
                                  size: Number(event.target.value),
                                  ...(documentKind === 'runtime'
                                    ? {
                                        attributes: {
                                          ...field.attributes,
                                          Size: event.target.value,
                                        },
                                      }
                                    : {}),
                                }
                              : item,
                          ),
                        })
                      }
                    />
                    {invalidUserSize && (
                      <small>
                        元定義の長さが不正です。正しい長さを入力するか、現在値を確認して確定してください。
                      </small>
                    )}
                  </label>
                  {invalidUserSize && (
                    <button
                      type="button"
                      className="text-button"
                      disabled={
                        busy ||
                        !!field.domainId ||
                        !Number.isSafeInteger(field.size) ||
                        field.size < 1
                      }
                      onClick={() =>
                        onChange({
                          ...table,
                          fields: table.fields.map((item) =>
                            item.id === field.id
                              ? {
                                  ...item,
                                  attributes: { ...item.attributes, Size: String(item.size) },
                                }
                              : item,
                          ),
                        })
                      }
                    >
                      現在の長さを確定
                    </button>
                  )}
                </div>
                <label>
                  小数桁
                  <input
                    type="number"
                    min="0"
                    max="100"
                    aria-label={field.id + ' の小数桁'}
                    value={field.scale}
                    disabled={busy || !!field.domainId}
                    onChange={(event) =>
                      onChange({
                        ...table,
                        fields: table.fields.map((item) =>
                          item.id === field.id
                            ? { ...field, scale: Number(event.target.value) }
                            : item,
                        ),
                      })
                    }
                  />
                </label>
              </div>
              <label>
                自動採番のID
                <input
                  aria-label={field.id + ' の採番ID'}
                  value={autoNumberId(field) ?? ''}
                  placeholder="空欄なら手入力"
                  onChange={(event) =>
                    onChange({
                      ...table,
                      fields: table.fields.map((item) =>
                        item.id === field.id
                          ? {
                              ...item,
                              attributes: {
                                ...item.attributes,
                                TypeOptions: [
                                  ...optionTokens(item.attributes.TypeOptions ?? '').filter(
                                    (option) => !option.startsWith('AUTO_NUMBER('),
                                  ),
                                  ...(event.target.value
                                    ? ['AUTO_NUMBER(' + event.target.value + ')']
                                    : []),
                                ].join(','),
                              },
                            }
                          : item,
                      ),
                    })
                  }
                />
              </label>
              {[
                ['KUBUN', '区分ID'],
                ['VALUES', '固定候補（;区切り）'],
                ['BOOLEAN', '真偽値（真;偽）'],
              ].map(([keyword, label]) => (
                <label key={keyword}>
                  {label}
                  <input
                    aria-label={field.id + ' の' + label}
                    value={
                      optionTokens(field.attributes.TypeOptions ?? '')
                        .find((option) => option.startsWith(keyword + '('))
                        ?.slice(keyword!.length + 1, -1) ?? ''
                    }
                    onChange={(event) =>
                      onChange({
                        ...table,
                        fields: table.fields.map((item) =>
                          item.id === field.id
                            ? {
                                ...item,
                                attributes: {
                                  ...item.attributes,
                                  TypeOptions: [
                                    ...optionTokens(item.attributes.TypeOptions ?? '').filter(
                                      (option) => !option.startsWith(keyword + '('),
                                    ),
                                    ...(event.target.value
                                      ? [keyword + '(' + event.target.value + ')']
                                      : []),
                                  ].join(','),
                                },
                              }
                            : item,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={keys.includes(field.id)}
                  disabled={busy || !!pkBlock}
                  title={pkBlock}
                  onChange={(event) =>
                    onChange({
                      // PKのメタデータ（キーID・一覧順・構成属性）を保ったまま構成だけ
                      // 入れ替える。関係使用中のPKはそもそも操作できない（モデル側でも拒否）。
                      ...setPrimaryKeyFields(
                        relationships,
                        table,
                        event.target.checked
                          ? [...keys, field.id]
                          : keys.filter((id) => id !== field.id),
                      ),
                      // Attribute NotNull is independent of PK membership in Modeler.
                      fields: table.fields,
                    })
                  }
                />
                主キー
              </label>
              <label className="check-label">
                <input
                  type="checkbox"
                  checked={!field.nullable}
                  onChange={(event) =>
                    onChange({
                      ...table,
                      fields: table.fields.map((item) =>
                        item.id === field.id ? { ...field, nullable: !event.target.checked } : item,
                      ),
                    })
                  }
                />
                必須
              </label>
              <button
                className="text-button danger"
                disabled={busy || !!deleteBlock}
                title={deleteBlock}
                onClick={() => {
                  // 原典の項目削除と同じく、キーに含まれる項目は削除できない（S3858）。
                  // キー構成の変更は、キー側の追加・除去だけが担う。
                  if (deleteBlock) return;
                  if (documentKind === 'design') {
                    try {
                      onDocumentChange(deleteTableField(document, table.id, fieldIdentity(field)));
                      setFieldError('');
                    } catch (e) {
                      setFieldError(String(e));
                    }
                    return;
                  }
                  onChange({
                    ...table,
                    fields: table.fields.filter((item) => item.id !== field.id),
                  });
                }}
              >
                項目を削除
              </button>
            </fieldset>
          </details>
        );
      })}
      <ModelerGridExport
        projectId={projectId}
        document={document}
        kind="keys"
        label="キー一覧"
        index={document.tables.indexOf(table)}
      >
        <KeyEditor table={table} relationships={relationships} busy={busy} onChange={onChange} />
      </ModelerGridExport>
      <ReferenceEditor
        key={JSON.stringify([externalRevision, document.id, table.id])}
        document={document}
        table={table}
        busy={busy}
        onChange={onChange}
      />
      <h3>テーブルのルール</h3>
      <ScriptEditor
        scripts={table.scripts}
        document={document}
        scope={table}
        syntax={{
          disabled: busy,
          contextKey: JSON.stringify([externalRevision, document.id, table.id]),
        }}
        searchOwner={
          documentKind === 'runtime' ? { parent: 'table', parentId: table.id } : undefined
        }
        onChange={(scripts) => onChange({ ...table, scripts })}
      />
      <button className="text-button danger" onClick={onDelete}>
        テーブル定義を削除
      </button>
    </div>
  );
}

const NEW_KEY_TYPES = ['SK', 'FK', 'XK'] as const;
/**
 * キーの編集パネル。原典（Modeler 1.4.50 TableKey.HTMLとModeler.java）の規則だけを
 * 反映する。キー一覧は一覧順（TableKey@SortKey）の昇順・安定で、先頭は常にPK（"*TOP"）。
 * KEYタイプは追加後は変更できず、一覧順はPK以外だけが編集できる。構成の追加・除去は
 * テーブル関連で使用中のキーではできず、昇順/降順の切替は既存のA/D値を持つ構成要素
 * だけが対象（原典の切替処理に種別条件はない。新規追加の既定AはXKのみ）。
 * 保存応答の待機中（busy）は新しい操作を受け付けない。
 */
function KeyEditor({
  table,
  relationships,
  busy,
  onChange,
}: {
  table: ModelTable;
  relationships: ModelDocument['relationships'];
  busy?: boolean;
  onChange: (table: ModelTable) => void;
}) {
  const [newKeyType, setNewKeyType] = useState<string>('SK');
  return (
    <div className="key-editor">
      <div className="section-heading">
        <h3>キー</h3>
        <span className="key-add">
          <select
            aria-label="追加するキーの種類"
            value={newKeyType}
            disabled={busy}
            onChange={(event) => setNewKeyType(event.target.value)}
          >
            {NEW_KEY_TYPES.map((type) => (
              <option key={type} value={type}>
                {KEY_TYPE_LABELS[type] ?? type}
              </option>
            ))}
          </select>
          <button
            className="button secondary small"
            disabled={busy}
            onClick={() => onChange(addTableKey(table, newKeyType))}
          >
            <Icon name="plus" />
            キーを追加
          </button>
        </span>
      </div>
      <p className="muted">
        キー一覧の先頭は常に一次識別子(PK)。追加後にKEYタイプは変更できません。昇順(A)/降順(D)の切替は、既存の値を持つ構成要素が対象です（追加時の既定Aが付くのはインデックスキー(XK)のみ）。
      </p>
      {nativeKeyListOrder(table).map((key) => {
        const block = keyCompositionBlock(relationships, table.id, key);
        const components: ModelKeyComponent[] =
          key.components ?? key.fields.map((field) => ({ field }));
        const candidates = table.fields.filter(
          (field) =>
            !key.fields.includes(field.id) &&
            table.fields.filter((item) => item.id === field.id).length === 1,
        );
        const deleteBlock = keyDeleteBlock(relationships, table.id, key);
        const reorderable =
          new Set(key.fields).size === key.fields.length &&
          key.fields.every((id) => table.fields.filter((field) => field.id === id).length === 1) &&
          components.length === key.fields.length &&
          components.every((c, i) => c.field === key.fields[i]);
        return (
          <details className="key-definition" key={table.keys.indexOf(key)} open>
            <summary>
              <span className="key-badge">{KEY_TYPE_LABELS[key.type] ?? key.type}</span>
              <strong>
                {key.fields.length
                  ? components
                      .map(
                        (component) =>
                          table.fields.find((field) => field.id === component.field)?.name ??
                          component.field,
                      )
                      .join(key.type === 'XK' ? ' > ' : ' + ')
                  : '*none'}
              </strong>
              {key.id !== undefined && <code>#{key.id}</code>}
            </summary>
            <div className="key-definition-body">
              <label className="key-list-order">
                一覧順
                <input
                  aria-label={(KEY_TYPE_LABELS[key.type] ?? key.type) + ' の一覧順'}
                  value={key.sortKey ?? ''}
                  placeholder={isTopKey(key) ? '*TOP' : ''}
                  disabled={busy || isTopKey(key)}
                  title={
                    isTopKey(key)
                      ? '一覧の先頭は常に一次識別子(PK)のため、一覧順は指定できません。'
                      : undefined
                  }
                  onChange={(event) =>
                    onChange({
                      ...table,
                      keys: table.keys.map((item) =>
                        item === key ? { ...item, sortKey: event.target.value } : item,
                      ),
                    })
                  }
                />
              </label>
              <button
                type="button"
                className="text-button danger"
                aria-label={(KEY_TYPE_LABELS[key.type] ?? key.type) + ' を削除'}
                disabled={busy || !!deleteBlock}
                title={deleteBlock ?? 'キー定義を削除します。'}
                onClick={() => onChange(removeTableKey(relationships, table, key))}
              >
                キーを削除
              </button>
              {block && <p className="key-warning">{block}</p>}
              <ol className="key-components">
                {components.map((component, index) => {
                  const field = table.fields.find((item) => item.id === component.field);
                  // 原典の昇降切替は種別を問わず既存A/Dに効くため、切替可否は値だけで決める。
                  const toggleable = component.ascDesc === 'A' || component.ascDesc === 'D';
                  // 原典はXK以外のA/D列を"-"表示にするが、Webは種別を問わず既存値を切替
                  // 対象にするため、欠落("-")・既知値・未知値を区別して表示する。
                  const directionLabel =
                    component.ascDesc === 'D'
                      ? '降順(D)'
                      : component.ascDesc === 'A'
                        ? '昇順(A)'
                        : component.ascDesc !== undefined && component.ascDesc !== ''
                          ? '未知値(' + component.ascDesc + ')'
                          : '-';
                  return (
                    <li key={component.field + ':' + index}>
                      <span className="key-component-no">{index + 1}</span>
                      <span className="key-component-name">
                        {field?.name ?? component.field}
                        <code>{field?.type ?? ''}</code>
                      </span>
                      <span className="key-component-direction">{directionLabel}</span>
                      {([-1, 1] as const).map((delta) => (
                        <button
                          key={delta}
                          type="button"
                          className="order-button"
                          aria-label={
                            component.field + (delta < 0 ? ' をキー内で上へ' : ' をキー内で下へ')
                          }
                          disabled={
                            busy ||
                            !reorderable ||
                            index + delta < 0 ||
                            index + delta >= key.fields.length
                          }
                          title="同じ構成項目の順序だけを変更します。構成順は10刻みで再採番します。"
                          onClick={() =>
                            onChange(moveKeyComponent(table, key, index, index + delta))
                          }
                        >
                          {delta < 0 ? '↑' : '↓'}
                        </button>
                      ))}
                      <button
                        type="button"
                        className="order-button"
                        aria-label={component.field + ' の昇順/降順を切り替え'}
                        disabled={busy || !toggleable}
                        title={
                          toggleable
                            ? '昇順(A)と降順(D)を切り替えます。'
                            : '切替は既存のA/Dだけが対象です。値が無い・未知の構成要素は原典と同じく変化しません。'
                        }
                        onClick={() =>
                          onChange(toggleKeyComponentDirection(table, key, component.field))
                        }
                      >
                        A/D
                      </button>
                      <button
                        type="button"
                        className="order-button"
                        aria-label={component.field + ' をキーから外す'}
                        disabled={busy || !!block}
                        title={block ?? 'キーから外します。'}
                        onClick={() =>
                          onChange(removeKeyComponent(relationships, table, key, component.field))
                        }
                      >
                        <Icon name="close" size={12} />
                      </button>
                    </li>
                  );
                })}
                {!key.fields.length && <li className="muted">*none（構成項目がありません）</li>}
              </ol>
              <div className="key-component-add">
                <select
                  aria-label={(KEY_TYPE_LABELS[key.type] ?? key.type) + ' に加える項目'}
                  disabled={busy || !!block || !candidates.length}
                  onChange={(event) => {
                    if (event.target.value)
                      onChange(addKeyComponent(relationships, table, key, event.target.value));
                  }}
                  value=""
                >
                  <option value="">構成に加える項目…</option>
                  {candidates.map((field) => (
                    <option key={field.id} value={field.id}>
                      {field.name || field.id}（{field.id}）
                    </option>
                  ))}
                </select>
                {key.type === 'XK' && (
                  <span className="muted">昇順(A)で追加。追加後にA/Dで切り替えられます。</span>
                )}
              </div>
            </div>
          </details>
        );
      })}
    </div>
  );
}
