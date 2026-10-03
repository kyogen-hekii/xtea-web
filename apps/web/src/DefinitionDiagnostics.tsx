import { definitionInspection, type DiagnosticLocation, type ModelDocument } from '@xtea/model';
import { useState } from 'react';

export function DefinitionDiagnostics({
  document,
  onNavigate,
}: {
  document: ModelDocument;
  onNavigate: (location: DiagnosticLocation, path: string) => void;
}) {
  const [selection, setSelection] = useState('');
  const { diagnostics, usages } = definitionInspection(document);
  const findings = diagnostics.filter((item) => item.kind !== 'limited');
  const targets = [
    ...document.functions.map((f) => ({ kind: 'function', id: f.id })),
    ...document.tables.flatMap((t) => [
      { kind: 'table', id: t.id },
      ...t.fields.map((f) => ({ kind: 'field', id: `${t.id}.${f.id}` })),
    ]),
  ];
  const current = targets.some((t) => `${t.kind}:${t.id}` === selection) ? selection : '';
  const related = usages.filter((u) => `${u.target}:${u.id}` === current);
  const navigate = (location: DiagnosticLocation, path: string) => {
    const exists =
      location.kind === 'document'
        ? document.id === location.id
        : location.kind === 'menu'
          ? document.menus.some((m) => m.id === location.id)
          : location.kind === 'function'
            ? document.functions.some((f) => f.id === location.id)
            : document.tables.some((t) => t.id === location.id);
    if (exists) onNavigate(location, path);
  };
  const link = (location: DiagnosticLocation, path: string) => (
    <button type="button" className="text-button" onClick={() => navigate(location, path)}>
      定義へ移動
    </button>
  );
  return (
    <section className="definition-diagnostics" aria-label="機能の参照を検査">
      <h3>機能の参照を検査</h3>
      <p className="muted">
        編集中の定義を読み取り専用で検査します。保存・実行への適用はしません。
      </p>
      {findings.length === 0 ? (
        <p>宣言された参照に確認事項はありません。</p>
      ) : (
        <ul>
          {findings.map((item, index) => (
            <li key={`${item.location.kind}:${item.location.id}:${item.path}:${index}`}>
              <span>
                {item.kind === 'advisory'
                  ? '参考'
                  : item.kind === 'missing'
                    ? '不明な呼び出し先'
                    : '形式の確認'}
              </span>{' '}
              <code>
                {item.location.kind}:{item.location.id} / {item.path}
              </code>{' '}
              {item.message} {link(item.location, item.path)}
            </li>
          ))}
        </ul>
      )}
      <p className="muted">{diagnostics.find((item) => item.path === 'scope')?.message}</p>
      {diagnostics
        .filter((item) => item.kind === 'limited' && item.path !== 'scope')
        .map((item, index) => (
          <p key={index} className="muted">
            <code>
              {item.location.id} / {item.path}
            </code>{' '}
            {item.message} {link(item.location, item.path)}
          </p>
        ))}
      <div className="field-definition-body">
        <label>
          使途要素（機能・テーブル・フィールド）
          <select
            aria-label="使途要素"
            value={current}
            onChange={(e) => setSelection(e.target.value)}
          >
            <option value="">参照先を選択</option>
            {targets.map((t) => (
              <option key={`${t.kind}:${t.id}`} value={`${t.kind}:${t.id}`}>
                {t.kind}: {t.id}
              </option>
            ))}
          </select>
        </label>
        {current &&
          (related.length ? (
            <ul>
              {related.map((u, index) => (
                <li key={`${u.location.kind}:${u.location.id}:${u.path}:${index}`}>
                  <code>
                    {u.location.kind}:{u.location.id} / {u.path}
                  </code>{' '}
                  {link(u.location, u.path)}
                </li>
              ))}
            </ul>
          ) : (
            <p>確定した明示的な参照はありません（削除可能という意味ではありません）。</p>
          ))}
      </div>
    </section>
  );
}
