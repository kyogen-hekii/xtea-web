import { useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  type Connection,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  autoNumberId,
  optionTokens,
  canMoveTableField,
  moveTableField,
  nativeFieldOrderAttributeFor,
  newField,
  newTable,
  primaryKey,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { Icon, Modal } from './components';
import { ScriptEditor } from './ScriptEditor';

type TableNode = Node<{ table: ModelTable }>;
function RelationTable({ data, selected }: NodeProps<TableNode>) {
  const table = data.table;
  const keys = primaryKey(table);
  return (
    <div className={'model-table-node' + (selected ? ' selected' : '')}>
      <Handle type="target" position={Position.Left} id="table" />
      <div className="model-table-name">
        <strong>{table.name || table.id}</strong>
        <code>{table.code || table.id}</code>
      </div>
      <div className="model-table-fields">
        {table.fields.length ? (
          table.fields.map((field) => (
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
    </div>
  );
}
const nodeTypes = { table: RelationTable };
export function Modeler({
  document,
  onChange,
  busy = false,
}: {
  document: ModelDocument;
  onChange: (document: ModelDocument) => void;
  /** 保存（PUT）の応答待機中。応答がdraftを置き換えるため、待機中の新たな並替は受け付けない。 */
  busy?: boolean;
}) {
  const [selected, setSelected] = useState<string>();
  const [search, setSearch] = useState('');
  const [group, setGroup] = useState(document.diagrams[0]?.id ?? document.groups[0]?.id ?? '');
  const diagram = document.diagrams.find((item) => item.id === group);
  const [connecting, setConnecting] = useState<Connection>();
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
    position: diagram?.nodes.find((node) => node.table === table.id) ?? table.position,
    selected: selected === table.id,
    data: { table },
  }));
  const edges = useMemo(
    () =>
      (document.kind === 'design'
        ? document.relationships.map((relation) => ({
            id: relation.id,
            source: relation.from,
            target: relation.to,
            label: relation.type,
            data: { kind: 'relationship' },
          }))
        : document.tables.flatMap((table) =>
            table.references.map((reference) => ({
              id: table.id + ':' + reference.id,
              source: reference.target,
              target: table.id,
              label: reference.enforce ? '参照・削除制約' : '参照',
              data: { kind: 'reference' },
            })),
          )
      )
        .filter(
          (edge) =>
            tables.some((table) => table.id === edge.source) &&
            tables.some((table) => table.id === edge.target),
        )
        .map((edge) => ({
          ...edge,
          type: 'smoothstep',
          style: { stroke: '#398d86', strokeWidth: 1.5 },
        })),
    [document, tables],
  );
  function replace(table: ModelTable) {
    onChange({
      ...document,
      tables: document.tables.map((item) => (item.id === table.id ? table : item)),
    });
  }
  function add() {
    let index = document.tables.length + 1;
    while (document.tables.some((table) => table.id === 'TABLE_' + index)) index++;
    const table = newTable('TABLE_' + index, '新しいテーブル', document.tables.length);
    table.fields = [{ ...newField('ID', '識別子'), nullable: false }];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    table.group = group;
    onChange({
      ...document,
      tables: [...document.tables, table],
      diagrams: document.diagrams.map((item) =>
        item.id === group
          ? {
              ...item,
              nodes: [
                ...item.nodes,
                { table: table.id, ...table.position, visible: true, instance: '', attributes: {} },
              ],
            }
          : item,
      ),
    });
    setSelected(table.id);
  }
  function connect() {
    if (!connecting) return;
    const parent = document.tables.find((table) => table.id === connecting.source)!;
    const child = document.tables.find((table) => table.id === connecting.target)!;
    const id = crypto.randomUUID();
    const keys = primaryKey(parent);
    const fields = keys.map((key) => parent.fields.find((field) => field.id === key)!);
    const localIds = fields.map((field) => parent.id + '_' + field.id);
    const next = {
      ...child,
      fields: [
        ...child.fields,
        ...fields
          .map((field, index) => ({
            ...field,
            id: localIds[index]!,
            name: parent.name + '・' + field.name,
            nullable: true,
            attributes: {},
          }))
          .filter((field) => !child.fields.some((item) => item.id === field.id)),
      ],
      references: [
        ...child.references,
        {
          id,
          target: parent.id,
          alias: '',
          fields: localIds,
          targetFields: keys,
          displayFields: [],
          enforce: true,
          attributes: {},
        },
      ],
    };
    onChange({
      ...document,
      tables: document.tables.map((table) => (table.id === child.id ? next : table)),
      relationships: [
        ...document.relationships,
        { id, from: parent.id, to: child.id, type: 'FAMILY', attributes: {} },
      ],
    });
    setConnecting(undefined);
    setSelected(child.id);
  }
  return (
    <section className="modeler-workspace">
      <div className="studio-toolbar">
        <div>
          <p className="eyebrow">MODELER</p>
          <h2>データモデル</h2>
          <p className="muted">
            テーブルを選んで項目を編集。キーの接続点から関連先へ線を引けます。
          </p>
        </div>
        <button className="button primary" onClick={add}>
          <Icon name="plus" />
          テーブルを追加
        </button>
      </div>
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
          onClick={() =>
            onChange({
              ...document,
              tables: diagram
                ? document.tables
                : document.tables.map((table, index) => ({
                    ...table,
                    position: { x: (index % 3) * 660, y: Math.floor(index / 3) * 150 },
                  })),
              diagrams: document.diagrams.map((item) =>
                item.id === diagram?.id
                  ? {
                      ...item,
                      nodes: item.nodes.map((node, index) => ({
                        ...node,
                        x: (index % 2) * 1100,
                        y: Math.floor(index / 2) * 180,
                      })),
                    }
                  : item,
              ),
            })
          }
        >
          整列する
        </button>
        <span className="muted">{tables.length} テーブル</span>
      </div>
      <div className="modeler-panels">
        <div className="modeler-canvas" aria-label="ER図">
          <ReactFlow
            key={document.id + group}
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            fitView
            minZoom={0.12}
            maxZoom={1.7}
            onNodeClick={(_, node) => setSelected(node.id)}
            onNodesChange={(changes) => {
              const moved = changes.flatMap((change) =>
                change.type === 'position' && change.position
                  ? [[change.id, change.position] as const]
                  : [],
              );
              if (!moved.length) return;
              const positions = new Map(moved);
              if (diagram)
                onChange({
                  ...document,
                  diagrams: document.diagrams.map((item) =>
                    item.id === diagram.id
                      ? {
                          ...item,
                          nodes: item.nodes.map((node) =>
                            positions.has(node.table)
                              ? { ...node, ...positions.get(node.table)! }
                              : node,
                          ),
                        }
                      : item,
                  ),
                });
              else
                onChange({
                  ...document,
                  tables: document.tables.map((table) =>
                    positions.has(table.id)
                      ? { ...table, position: positions.get(table.id)! }
                      : table,
                  ),
                });
            }}
            onConnect={(connection) => {
              if (
                connection.source !== connection.target &&
                primaryKey(document.tables.find((table) => table.id === connection.source)!).length
              )
                setConnecting(connection);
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
          {selected && document.tables.some((table) => table.id === selected) ? (
            <TableEditor
              key={selected}
              table={document.tables.find((table) => table.id === selected)!}
              documentKind={document.kind}
              busy={busy}
              onChange={replace}
              onDelete={() => {
                if (
                  window.confirm(
                    'このテーブル定義を削除しますか？ 既存データはこの操作では削除されません。',
                  )
                ) {
                  onChange({
                    ...document,
                    tables: document.tables.filter((table) => table.id !== selected),
                    relationships: document.relationships.filter(
                      (relation) => relation.from !== selected && relation.to !== selected,
                    ),
                  });
                  setSelected(undefined);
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
                  <button key={table.id} onClick={() => setSelected(table.id)}>
                    <strong>{table.name}</strong>
                    <code>{table.code || table.id}</code>
                  </button>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
      {connecting && (
        <Modal title="テーブルの関連を追加" onClose={() => setConnecting(undefined)}>
          <p>
            参照元の主キーに対応する項目を関連先へ追加します。項目名・必須条件は追加後に編集できます。
          </p>
          <p>
            <strong>{document.tables.find((table) => table.id === connecting.source)?.name}</strong>{' '}
            →{' '}
            <strong>{document.tables.find((table) => table.id === connecting.target)?.name}</strong>
          </p>
          <div className="form-actions">
            <button className="button secondary" onClick={() => setConnecting(undefined)}>
              キャンセル
            </button>
            <button className="button primary" onClick={connect}>
              関連と項目を追加
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}
function TableEditor({
  table,
  documentKind,
  busy,
  onChange,
  onDelete,
}: {
  table: ModelTable;
  documentKind: ModelDocument['kind'];
  busy?: boolean;
  onChange: (table: ModelTable) => void;
  onDelete: () => void;
}) {
  const keys = primaryKey(table);
  return (
    <div className="table-editor">
      <p className="eyebrow">TABLE</p>
      <label>
        テーブル名
        <input
          aria-label="テーブル名"
          value={table.name}
          onChange={(event) => onChange({ ...table, name: event.target.value })}
        />
      </label>
      <p className="muted">
        <code>{table.id}</code>
      </p>
      <label>
        説明
        <textarea
          value={table.description}
          onChange={(event) => onChange({ ...table, description: event.target.value })}
        />
      </label>
      <div className="section-heading">
        <h3>項目とキー</h3>
        <button
          className="button secondary small"
          onClick={() => {
            let i = table.fields.length + 1;
            while (table.fields.some((field) => field.id === 'FIELD_' + i)) i++;
            onChange({ ...table, fields: [...table.fields, newField('FIELD_' + i, '新しい項目')] });
          }}
        >
          <Icon name="plus" />
          項目を追加
        </button>
      </div>
      {table.fields.map((field) => (
        <details className="field-definition" key={field.id}>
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
          <div className="field-definition-body">
            <code>{field.id}</code>
            <label>
              項目名
              <input
                value={field.name}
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
            <label>
              型
              <select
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
                  ]),
                ].map((type) => (
                  <option key={type}>{type}</option>
                ))}
              </select>
            </label>
            <div className="two-inputs">
              <label>
                長さ
                <input
                  type="number"
                  min="0"
                  max="1000000"
                  value={field.size}
                  onChange={(event) =>
                    onChange({
                      ...table,
                      fields: table.fields.map((item) =>
                        item.id === field.id
                          ? { ...field, size: Number(event.target.value) }
                          : item,
                      ),
                    })
                  }
                />
              </label>
              <label>
                小数桁
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={field.scale}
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
                onChange={(event) =>
                  onChange({
                    ...table,
                    keys: [
                      ...table.keys.filter((key) => key.type !== 'PK'),
                      {
                        type: 'PK',
                        fields: event.target.checked
                          ? [...keys, field.id]
                          : keys.filter((id) => id !== field.id),
                      },
                    ],
                    fields: table.fields.map((item) =>
                      item.id === field.id && event.target.checked
                        ? { ...item, nullable: false }
                        : item,
                    ),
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
              onClick={() =>
                onChange({
                  ...table,
                  fields: table.fields.filter((item) => item.id !== field.id),
                  keys: table.keys.map((key) => ({
                    ...key,
                    fields: key.fields.filter((id) => id !== field.id),
                  })),
                })
              }
            >
              項目を削除
            </button>
          </div>
        </details>
      ))}
      <h3>参照関係</h3>
      {table.references.length ? (
        table.references.map((ref) => (
          <div className="reference-definition" key={ref.id}>
            <strong>{ref.target}</strong>
            <p>
              <code>{ref.fields.join(', ')}</code> →{' '}
              <code>{ref.targetFields.join(', ') || '主キー'}</code>
            </p>
            <label className="check-label">
              <input
                type="checkbox"
                checked={ref.enforce}
                onChange={(event) =>
                  onChange({
                    ...table,
                    references: table.references.map((item) =>
                      item.id === ref.id ? { ...ref, enforce: event.target.checked } : item,
                    ),
                  })
                }
              />
              参照中の削除を禁止
            </label>
          </div>
        ))
      ) : (
        <p className="muted">図でキーから関連先へ線を引いて追加します。</p>
      )}
      <h3>テーブルのルール</h3>
      <ScriptEditor
        scripts={table.scripts}
        onChange={(scripts) => onChange({ ...table, scripts })}
      />
      <button className="text-button danger" onClick={onDelete}>
        テーブル定義を削除
      </button>
    </div>
  );
}
