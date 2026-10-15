import { useState } from "react";
import {
  addModelRelation,
  updateModelRelation,
  modelRelationIdentity,
  classifyModelRelation,
  KEY_TYPE_LABELS,
  relationLabel,
  relationshipDefinitionProblems,
  setRelationshipConditions,
  type ModelDocument,
  type ModelRelation,
} from "@xtea/model";
import { Modal } from "./components";
import { RelationshipConditionFields } from "./ModelerRelationshipConditions";

export function ModelerRelationship({
  document,
  from,
  to,
  relation,
  busy,
  onChange,
  onClose,
}: {
  document: ModelDocument;
  from: string;
  to: string;
  relation?: ModelRelation;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
}) {
  const [fromTable, setFromTable] = useState(from);
  const [toTable, setToTable] = useState(to);
  const [fromKey, setFromKey] = useState(
    relation?.attributes.TableKey1ID ?? "",
  );
  const [toKey, setToKey] = useState(relation?.attributes.TableKey2ID ?? "");
  const [error, setError] = useState("");
  const [conditions, setConditions] = useState<[string, string]>(["", ""]);
  const source = document.tables.find((table) => table.id === fromTable);
  const target = document.tables.find((table) => table.id === toTable);
  const owners = relation
    ? document.relationships.filter(
        (item) =>
          modelRelationIdentity(item) === modelRelationIdentity(relation),
      )
    : [];
  const result =
    relation && owners.length !== 1
      ? {
          type: undefined,
          pairs: [],
          diagnostics: [
            "関連の識別情報が欠落または重複しています。選択し直してください。",
          ],
        }
      : classifyModelRelation(
          relation
            ? {
                ...document,
                relationships: document.relationships.filter(
                  (item) => item !== owners[0],
                ),
              }
            : document,
          fromTable,
          fromKey,
          toTable,
          toKey,
        );
  const options = (table: typeof source) =>
    table?.keys.filter(
      (key) => key.id && ["PK", "SK", "FK"].includes(key.type),
    ) ?? [];
  return (
    <Modal
      title={relation ? "テーブルの関連を編集" : "テーブルの関連を追加"}
      onClose={onClose}
    >
      <div className="modeler-relation-form">
        <p>
          既存のキーを選び、共有データタイプIDで項目を対応付けます。項目・キーは追加されません。
          参照元PK/SK・親キーを始点として保存します（ドラッグの方向には依存しません）。
        </p>
        {relation && (
          <p>
            端点を確定すると種別・項目対応を再計算します。既存の条件・未知属性は保持します。
          </p>
        )}
        {(["from", "to"] as const).map((side) => (
          <label key={side}>
            {side === "from" ? "起点テーブル" : "関連先テーブル"}
            <select
              aria-label={side === "from" ? "起点テーブル" : "関連先テーブル"}
              value={side === "from" ? fromTable : toTable}
              disabled={busy}
              onChange={(event) => {
                if (side === "from") {
                  setFromTable(event.target.value);
                  setFromKey("");
                } else {
                  setToTable(event.target.value);
                  setToKey("");
                }
              }}
            >
              <option value="">選択してください</option>
              {document.tables.map((table, index) => (
                <option key={table.sourceNodeId ?? index} value={table.id}>
                  {table.name || table.id} ({table.id})
                </option>
              ))}
            </select>
          </label>
        ))}
        <label>
          起点キー（{source?.name ?? fromTable}）
          <select
            aria-label="起点キー"
            value={fromKey}
            disabled={busy}
            onChange={(event) => setFromKey(event.target.value)}
          >
            <option value="">選択してください</option>
            {options(source).map((key, index) => (
              <option key={index} value={key.id}>
                {KEY_TYPE_LABELS[key.type] ?? key.type} #{key.id} (
                {key.fields.join(", ")})
              </option>
            ))}
          </select>
        </label>
        <label>
          関連先キー（{target?.name ?? toTable}）
          <select
            aria-label="関連先キー"
            value={toKey}
            disabled={busy}
            onChange={(event) => setToKey(event.target.value)}
          >
            <option value="">選択してください</option>
            {options(target).map((key, index) => (
              <option key={index} value={key.id}>
                {KEY_TYPE_LABELS[key.type] ?? key.type} #{key.id} (
                {key.fields.join(", ")})
              </option>
            ))}
          </select>
        </label>
        {fromKey && toKey && (
          <p role={result.type ? "status" : "alert"}>
            {result.type
              ? `${relationLabel(result.type)} (${result.type}): ${result.endpoints?.from} → ${result.endpoints?.to}: ${result.pairs.map((pair) => `${pair.from} → ${pair.to}`).join(", ")}`
              : result.diagnostics.join(" ")}
          </p>
        )}
        {result.type && !relation && (
          <RelationshipConditionFields
            type={result.type}
            from={result.endpoints?.from ?? fromTable}
            to={result.endpoints?.to ?? toTable}
            values={conditions}
            onChange={setConditions}
            busy={busy}
          />
        )}
        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          <button className="button secondary" onClick={onClose}>
            キャンセル
          </button>
          <button
            className="button primary"
            disabled={busy || !result.type}
            onClick={() => {
              if (busy) return;
              try {
                if (relation) {
                  onChange(
                    updateModelRelation(
                      document,
                      relation,
                      fromTable,
                      fromKey,
                      toTable,
                      toKey,
                    ),
                  );
                } else {
                  const id = crypto.randomUUID();
                  const next = setRelationshipConditions(
                    addModelRelation(
                      document,
                      fromTable,
                      fromKey,
                      toTable,
                      toKey,
                      id,
                    ),
                    id,
                    ...conditions,
                  );
                  const problems = relationshipDefinitionProblems(next).filter(
                    (issue) =>
                      issue.target === id && issue.severity === "error",
                  );
                  if (problems.length)
                    throw new Error(
                      problems.map((issue) => issue.message).join(" "),
                    );
                  onChange(next);
                }
                onClose();
              } catch (cause) {
                setError(
                  cause instanceof Error ? cause.message : String(cause),
                );
              }
            }}
          >
            {relation ? "関連の端点を確定" : "関連を追加"}
          </button>
        </div>
      </div>
    </Modal>
  );
}
