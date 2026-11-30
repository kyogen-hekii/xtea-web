import { useState } from 'react';
import {
  moveReference,
  newReference,
  nativeReferenceOrder,
  referenceProblems,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';

const list = (value: string) =>
  value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

/** Keep delimiters/whitespace while typing; canonical projections still reach Studio immediately.
 * A changed external projection resets the display, but a failed save with the same projection
 * must not erase the raw input. Parent externalRevision keys reset same-value imports/loads. */
function OrderedFieldInput({
  label,
  fields,
  onChange,
}: {
  label: string;
  fields: string[];
  onChange: (fields: string[]) => void;
}) {
  const canonical = fields.join(';');
  const [draft, setDraft] = useState({ text: canonical, canonical });
  return (
    <input
      aria-label={label}
      value={draft.canonical === canonical ? draft.text : canonical}
      onChange={(event) => {
        const text = event.target.value;
        const parsed = list(text);
        setDraft({ text, canonical: parsed.join(';') });
        onChange(parsed);
      }}
      onBlur={() => setDraft({ text: canonical, canonical })}
    />
  );
}

/** Both imported and Web definitions edit canonical projections, not the source XML. */
export function ReferenceEditor({
  document,
  table,
  busy,
  keys = false,
  onChange,
}: {
  document: ModelDocument;
  table: ModelTable;
  busy?: boolean;
  keys?: boolean;
  onChange: (table: ModelTable) => void;
}) {
  const [target, setTarget] = useState(document.tables[0]?.id ?? '');
  const problems = referenceProblems(document, table);
  return (
    <fieldset disabled={busy} aria-label="キー・参照の編集">
      {document.kind === 'runtime' && (
        <section aria-label="テーブルの互換属性">
          <h3>テーブルの互換属性</h3>
          <p className="muted">
            Driver 1.3.36に合わせ、RangeKey・ActiveWhere は実行時の絞り込みや範囲結合に使いません。
            DeleteOperation は旧形式出力専用です。値がある場合は Web で実行に適用できません。
          </p>
          {(['RangeKey', 'ActiveWhere', 'DeleteOperation'] as const).map((attribute) => (
            <label key={attribute}>
              {attribute}
              <textarea
                rows={2}
                maxLength={20000}
                aria-label={`テーブルの${attribute}`}
                value={table.attributes[attribute] ?? ''}
                onChange={(event) =>
                  onChange({
                    ...table,
                    attributes: { ...table.attributes, [attribute]: event.target.value },
                  })
                }
              />
            </label>
          ))}
        </section>
      )}
      {keys && (
        <section aria-label="実行キー">
          <h3>キー</h3>
          {table.keys.map((key, index) => (
            <section key={key.id ?? index} aria-label={`キー ${index + 1}`}>
              <strong>{key.type}</strong>
              <label>
                キー項目（指定順・; 区切り）
                <OrderedFieldInput
                  label={`キー ${index + 1}の項目`}
                  fields={key.fields}
                  onChange={(fields) => {
                    onChange({
                      ...table,
                      keys: table.keys.map((item, i) =>
                        i !== index
                          ? item
                          : {
                              ...item,
                              fields,
                              ...(item.components
                                ? {
                                    components: fields.map((field, j) => ({
                                      ...(item.components!.find(
                                        (component) => component.field === field,
                                      ) ?? { field }),
                                      sortKey: String((j + 1) * 10).padStart(4, '0'),
                                    })),
                                  }
                                : {}),
                            },
                      ),
                    });
                  }}
                />
              </label>
              <button
                type="button"
                disabled={!index || key.type === 'PK' || table.keys[index - 1]?.type === 'PK'}
                onClick={() => {
                  const next = [...table.keys];
                  [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                  onChange({ ...table, keys: next });
                }}
              >
                キーを前へ
              </button>
              <button
                type="button"
                onClick={() =>
                  onChange({ ...table, keys: table.keys.filter((_, i) => i !== index) })
                }
              >
                キーを削除
              </button>
            </section>
          ))}
          {['PK', 'SK', 'XK'].map((type) => (
            <button
              type="button"
              key={type}
              disabled={type === 'PK' && table.keys.some((key) => key.type === 'PK')}
              onClick={() =>
                onChange({
                  ...table,
                  keys: [...table.keys, { id: crypto.randomUUID(), type, fields: [] }],
                })
              }
            >
              {type}キーを追加
            </button>
          ))}
        </section>
      )}
      <h3>参照関係</h3>
      <p className="muted">
        対応元・対応先を同じ順で指定します。別名省略時は参照先ID、対応先省略時は主キーを使います。Nullable（項目側）と
        Optional（存在任意）は独立です。
      </p>
      {table.references.map((ref, index) => {
        const change = (value: typeof ref) =>
          onChange({
            ...table,
            references: table.references.map((item, i) => (i === index ? value : item)),
          });
        return (
          <section className="reference-definition" key={ref.id} aria-label={`参照 ${index + 1}`}>
            <code>{ref.id}</code>
            <label>
              参照先テーブル
              <select
                aria-label="参照先テーブル"
                value={ref.target}
                onChange={(event) => change({ ...ref, target: event.target.value })}
              >
                {!document.tables.some((item) => item.id === ref.target) && (
                  <option value={ref.target}>{ref.target}（定義なし）</option>
                )}
                {document.tables.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({item.id})
                  </option>
                ))}
              </select>
            </label>
            <label>
              別名
              <input
                aria-label="参照別名"
                value={ref.alias}
                onChange={(event) => change({ ...ref, alias: event.target.value })}
              />
            </label>
            {(
              [
                ['fields', '対応元キー'],
                ['targetFields', '対応先キー'],
                ['displayFields', '取得項目'],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                {label}（; 区切り）
                <OrderedFieldInput
                  label={label}
                  fields={ref[key]}
                  onChange={(fields) => change({ ...ref, [key]: fields })}
                />
              </label>
            ))}
            <label>
              参照順 Order
              <input
                aria-label="参照順 Order"
                value={ref.attributes.Order ?? ''}
                onChange={(event) => {
                  const updated = {
                    ...ref,
                    attributes: { ...ref.attributes, Order: event.target.value },
                  };
                  onChange({
                    ...table,
                    references: nativeReferenceOrder(
                      table.references.map((item, i) => (i === index ? updated : item)),
                    ),
                  });
                }}
              />
            </label>
            {document.kind === 'runtime' && (
              <label>
                参照の OrderBy（旧形式出力専用）
                <input
                  value={ref.attributes.OrderBy ?? ''}
                  maxLength={20000}
                  onChange={(event) =>
                    change({
                      ...ref,
                      attributes: { ...ref.attributes, OrderBy: event.target.value },
                    })
                  }
                />
                <small>Webの参照順や検索条件は変更しません。</small>
              </label>
            )}
            <label className="check-label">
              <input
                type="checkbox"
                aria-label="存在任意 Optional"
                checked={ref.attributes.Optional === 'T'}
                onChange={(event) =>
                  change({
                    ...ref,
                    attributes: { ...ref.attributes, Optional: event.target.checked ? 'T' : 'F' },
                  })
                }
              />
              存在任意 Optional（未発見をエラーにしない）
            </label>
            <label className="check-label">
              <input
                type="checkbox"
                aria-label="参照中の削除を禁止"
                checked={ref.enforce}
                onChange={(event) => change({ ...ref, enforce: event.target.checked })}
              />
              参照中の削除を禁止（Web の追加制約）
            </label>
            <label className="check-label">
              <input
                type="checkbox"
                aria-label="循環禁止 Acyclic"
                checked={ref.attributes.Acyclic === 'true'}
                onChange={(event) =>
                  change({
                    ...ref,
                    attributes: {
                      ...ref.attributes,
                      Acyclic: event.target.checked ? 'true' : 'false',
                    },
                  })
                }
              />
              循環禁止（Web の自己参照制約）
            </label>
            <label>
              参照の固定条件（Web）
              <input
                aria-label="参照の固定条件"
                value={ref.attributes.FixedWhere ?? ''}
                onChange={(event) =>
                  change({
                    ...ref,
                    attributes: { ...ref.attributes, FixedWhere: event.target.value },
                  })
                }
              />
            </label>
            <p className="muted">
              条件は参照先の物理項目に適用します。外部DBは未対応として診断されます。
            </p>
            {problems
              .filter((problem) => problem.path.startsWith(`references[${ref.id}].`))
              .map((problem, i) => (
                <p role="status" key={i}>
                  {problem.message}
                </p>
              ))}
            <button
              type="button"
              disabled={!index}
              onClick={() => onChange(moveReference(table, index, -1))}
            >
              参照を前へ
            </button>
            <button
              type="button"
              disabled={index === table.references.length - 1}
              onClick={() => onChange(moveReference(table, index, 1))}
            >
              参照を後へ
            </button>
            <button
              type="button"
              onClick={() =>
                onChange({ ...table, references: table.references.filter((_, i) => i !== index) })
              }
            >
              参照を削除
            </button>
            <details>
              <summary>保持している参照設定</summary>
              <pre>{JSON.stringify(ref.attributes, null, 2)}</pre>
            </details>
          </section>
        );
      })}
      <label>
        追加する参照先
        <select
          aria-label="追加する参照先"
          value={target}
          onChange={(event) => setTarget(event.target.value)}
        >
          {document.tables.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.id})
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        disabled={!document.tables.some((item) => item.id === target)}
        onClick={() => {
          const to = document.tables.find((item) => item.id === target);
          if (to)
            onChange({
              ...table,
              references: [...table.references, newReference(crypto.randomUUID(), table, to)],
            });
        }}
      >
        参照を追加
      </button>
    </fieldset>
  );
}
