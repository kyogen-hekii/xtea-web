import { definitionDiagnostics, type DiagnosticLocation, type ModelDocument } from '@xtea/model';

export function DefinitionDiagnostics({
  document,
  onNavigate,
}: {
  document: ModelDocument;
  onNavigate: (location: DiagnosticLocation) => void;
}) {
  const diagnostics = definitionDiagnostics(document);
  const findings = diagnostics.filter((item) => item.kind !== 'limited');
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
              {item.message}{' '}
              {item.location.id && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onNavigate(item.location)}
                >
                  定義へ移動
                </button>
              )}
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
            {item.message}{' '}
            {item.location.id && (
              <button
                type="button"
                className="text-button"
                onClick={() => onNavigate(item.location)}
              >
                定義へ移動
              </button>
            )}
          </p>
        ))}
    </section>
  );
}
