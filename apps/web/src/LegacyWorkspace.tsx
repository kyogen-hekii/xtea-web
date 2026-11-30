import { useEffect, useState } from 'react';
import type {
  LegacyBundle,
  LegacyDocument,
  LegacyTable,
  LegacyFunction,
  XmlNode,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Notice } from './components';
import { LegacyRecords } from './LegacyRecords';

type Section = 'tables' | 'functions' | 'menus' | 'scripts' | 'report' | 'data';
type Entity = { key: string; name: string; code: string; nodeId: string };
const titles: Record<Section, string> = {
  tables: 'テーブル',
  functions: '画面・機能',
  menus: 'メニュー',
  scripts: 'スクリプト',
  report: '取り込み結果',
  data: '業務データ',
};
const functionTypes: Record<string, string> = {
  XF100: '一覧',
  XF200: '単票の編集',
  XF300: '見出し・明細の参照',
  XF310: '見出し・明細の編集',
  XF110: '一括更新',
  XF000: '処理',
  XF290: '単票の帳票',
  XF390: '明細の帳票',
};

export function LegacyWorkspace({
  id,
  initialSection = 'tables',
  readyFunctions = [],
}: {
  id: string;
  initialSection?: 'tables' | 'data';
  readyFunctions?: string[];
}) {
  const [bundle, setBundle] = useState<LegacyBundle>();
  const [error, setError] = useState('');
  const [sourceId, setSourceId] = useState('');
  const [section, setSection] = useState<Section>(initialSection);
  const [selection, setSelection] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    let active = true;
    void api.api.projects[':id'].legacy
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) {
          setBundle(data.bundle);
          setSourceId(
            (data.bundle.documents.find((doc) => doc.kind === 'runtime') ??
              data.bundle.documents[0])!.id,
          );
        }
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id]);
  if (error) return <Notice>{error}</Notice>;
  if (!bundle) return <Loading />;
  const document = bundle.documents.find((doc) => doc.id === sourceId)!;
  const entities: Entity[] =
    section === 'scripts'
      ? document.scripts.map((script) => ({
          key: script.nodeId + ':' + script.kind,
          name: script.name,
          code: script.ownerId,
          nodeId: script.nodeId,
        }))
      : section === 'report' || section === 'data'
        ? []
        : document[section].map((item) => ({
            key: item.nodeId,
            nodeId: item.nodeId,
            name: item.name,
            code: 'code' in item ? item.code || item.id : item.id,
          }));
  const filtered = entities.filter((entity) =>
    (entity.name + ' ' + entity.code).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const selected = filtered.find((entity) => entity.key === selection) ?? filtered[0];
  function navigate(next: Section, nodeId = '') {
    setSection(next);
    setSelection(nodeId);
    setSearch('');
  }
  const tableLink = (tableId: string) => {
    const matches = document.tables.filter((table) => table.id === tableId);
    return matches.length === 1 ? (
      <button
        key={tableId}
        className="reference-link"
        onClick={() => navigate('tables', matches[0]!.nodeId)}
      >
        <Icon name="table" size={15} />
        {matches[0]!.name}
        <code>{tableId}</code>
        <Icon name="arrow" size={14} />
      </button>
    ) : (
      <span key={tableId} className="muted">
        {tableId}（参照先を特定できません）
      </span>
    );
  };
  const functionLink = (functionId: string) => {
    const matches = document.functions.filter((fn) => fn.id === functionId);
    return matches.length === 1 ? (
      <button
        key={functionId}
        className="reference-link"
        onClick={() => navigate('functions', matches[0]!.nodeId)}
      >
        <Icon name="code" size={15} />
        {matches[0]!.name}
        <code>{functionId}</code>
        <Icon name="arrow" size={14} />
      </button>
    ) : (
      <span key={functionId} className="muted">
        {functionId}（参照先を特定できません）
      </span>
    );
  };
  const table =
    section === 'tables'
      ? document.tables.find((item) => item.nodeId === selected?.nodeId)
      : undefined;
  const fn =
    section === 'functions'
      ? document.functions.find((item) => item.nodeId === selected?.nodeId)
      : undefined;
  const menu =
    section === 'menus'
      ? document.menus.find((item) => item.nodeId === selected?.nodeId)
      : undefined;
  const script =
    section === 'scripts'
      ? document.scripts.find((item) => item.nodeId + ':' + item.kind === selected?.key)
      : undefined;
  return (
    <div className="legacy-workspace">
      <div className="legacy-intro">
        <span className="pill">旧X-TEAから移行</span>
        <p>
          ここでは取り込んだ定義を確認できます。実行に対応した業務は「業務を使う」から開けます。
        </p>
      </div>
      <div className="source-switch" aria-label="取り込み元の選択">
        {bundle.documents.map((doc) => (
          <button
            key={doc.id}
            aria-pressed={sourceId === doc.id}
            onClick={() => {
              setSourceId(doc.id);
              if (section === 'data' && doc.kind !== 'runtime') setSection('tables');
              setSelection('');
              setSearch('');
            }}
          >
            <Icon name={doc.kind === 'design' ? 'grid' : 'code'} size={21} />
            <span>
              <strong>{doc.kind === 'design' ? '基本設計' : '実行仕様'}</strong>
              <small>{doc.filename}</small>
            </span>
            <span className="source-counts">
              {doc.tables.length} テーブル・{doc.functions.length} 機能
            </span>
          </button>
        ))}
      </div>
      <nav className="tabs legacy-tabs" aria-label="取り込み定義の表示">
        {(Object.keys(titles) as Section[])
          .filter((tab) => tab !== 'data' || document.kind === 'runtime')
          .map((tab) => (
            <button key={tab} aria-pressed={section === tab} onClick={() => navigate(tab)}>
              {titles[tab]}
              {tab !== 'report' && tab !== 'data' && <span>{document[tab].length}</span>}
            </button>
          ))}
      </nav>
      {section === 'data' ? (
        document.kind === 'runtime' ? (
          <LegacyRecords key={id + sourceId} id={id} document={document} />
        ) : (
          <Notice>
            業務データには実行仕様（xeaf）が必要です。対応する実行仕様を含めてプロジェクトへ取り込んでください。
          </Notice>
        )
      ) : section === 'report' ? (
        <ImportReport id={id} document={document} bundle={bundle} />
      ) : (
        <div className="definition-browser">
          <aside className="entity-panel">
            <label className="search-box">
              <Icon name="search" size={16} />
              <input
                aria-label={titles[section] + 'を検索'}
                placeholder="名前・識別子で検索"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <div className="entity-list">
              {filtered.map((entity) => (
                <button
                  key={entity.key}
                  aria-pressed={selected?.key === entity.key}
                  onClick={() => setSelection(entity.key)}
                >
                  <strong>{entity.name || '名称なし'}</strong>
                  <code>{entity.code || entity.nodeId}</code>
                </button>
              ))}
              {!filtered.length && (
                <p className="entity-empty">
                  {search ? '一致する定義がありません。' : 'この種類の定義はありません。'}
                </p>
              )}
            </div>
            <div className="entity-footer">
              {filtered.length} / {entities.length} 件
            </div>
          </aside>
          <section className="entity-detail" aria-label="選択した定義">
            {!selected ? (
              <div className="empty-state">
                <h3>表示する定義がありません</h3>
                <p>種類や取り込み元を切り替えて確認できます。</p>
              </div>
            ) : (
              <>
                <div className="entity-heading">
                  <div>
                    <p className="eyebrow">{titles[section]}</p>
                    <h2>{selected.name || '名称なし'}</h2>
                    <code>{selected.code}</code>
                  </div>
                  <span className="pill neutral">
                    {section === 'functions' || section === 'scripts'
                      ? '未実行・要移植'
                      : '閲覧のみ'}
                  </span>
                </div>
                {table && (
                  <TableDetail
                    table={table}
                    document={document}
                    tableLink={tableLink}
                    functionLink={functionLink}
                  />
                )}
                {fn && (
                  <FunctionDetail
                    fn={fn}
                    tableLink={tableLink}
                    functionLink={functionLink}
                    runHref={
                      document.kind === 'runtime' && readyFunctions.includes(fn.id)
                        ? `#/projects/${id}`
                        : undefined
                    }
                  />
                )}
                {menu && (
                  <div className="detail-block">
                    <h3>このメニューから開く機能</h3>
                    <div className="reference-list">{menu.functionIds.map(functionLink)}</div>
                  </div>
                )}
                {script && (
                  <>
                    <dl className="metadata-grid">
                      <div>
                        <dt>所属</dt>
                        <dd>{script.ownerId}</dd>
                      </div>
                      <div>
                        <dt>イベント</dt>
                        <dd>{script.event || '—'}</dd>
                      </div>
                    </dl>
                    <p className="muted detail-description">
                      内容の確認用です。Javaや旧X-TEAのAPIを呼ぶ処理は移植が必要です。
                    </p>
                    <pre className="script-view">{script.text.replaceAll('#EOL#', '\n')}</pre>
                  </>
                )}
                <RawNode
                  key={sourceId + ':' + selected.nodeId}
                  id={id}
                  sourceId={sourceId}
                  nodeId={selected.nodeId}
                />
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function TableDetail({
  table,
  document,
  tableLink,
  functionLink,
}: {
  table: LegacyTable;
  document: LegacyDocument;
  tableLink: (id: string) => React.ReactNode;
  functionLink: (id: string) => React.ReactNode;
}) {
  const usedBy = document.functions.filter((fn) => fn.tableIds.includes(table.id));
  const relationships = document.relationships.filter(
    (relation) => relation.fromTable === table.id || relation.toTable === table.id,
  );
  return (
    <>
      {table.description && <p className="detail-description">{table.description}</p>}
      <div className="detail-block">
        <h3>
          項目 <span className="count">{table.fields.length}</span>
        </h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>項目名 / 識別子</th>
                <th>型</th>
                <th>長さ / 小数桁</th>
                <th>条件</th>
              </tr>
            </thead>
            <tbody>
              {table.fields.map((field) => (
                <tr key={field.nodeId}>
                  <td>
                    <strong>{field.name}</strong>
                    <code className="field-code">{field.alias || field.id}</code>
                  </td>
                  <td>{field.dataType || '未指定'}</td>
                  <td>
                    {field.length || '—'} / {field.decimals || '—'}
                  </td>
                  <td>
                    {field.primaryKey && <span className="key-tag">PK</span>}
                    {field.nullable === false
                      ? '必須'
                      : field.nullable === true
                        ? '任意'
                        : '未指定'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {table.references.length > 0 && (
        <div className="detail-block">
          <h3>参照先</h3>
          <p className="muted">旧版の参照定義です。DBの外部キーとしては、まだ適用していません。</p>
          {table.references.map((reference) => (
            <div className="reference-row" key={reference.nodeId}>
              {tableLink(reference.targetTable)}
              <small>
                {reference.fields || 'キー未指定'} → {reference.targetFields || '参照先の主キー'}
              </small>
            </div>
          ))}
        </div>
      )}
      {relationships.length > 0 && (
        <div className="detail-block">
          <h3>設計上の関連</h3>
          {relationships.map((relation) => (
            <div className="reference-row" key={relation.nodeId}>
              {tableLink(relation.fromTable === table.id ? relation.toTable : relation.fromTable)}
              <small>{relation.type}</small>
            </div>
          ))}
        </div>
      )}
      <div className="detail-block">
        <h3>
          このテーブルを使う画面・機能 <span className="count">{usedBy.length}</span>
        </h3>
        {usedBy.length ? (
          <div className="reference-list">{usedBy.map((fn) => functionLink(fn.id))}</div>
        ) : (
          <p className="muted">明示的なテーブル参照は見つかりませんでした。</p>
        )}
        <p className="detail-footnote">スクリプトや動的な参照の解析は含みません。</p>
      </div>
    </>
  );
}

function FunctionDetail({
  fn,
  tableLink,
  functionLink,
  runHref,
}: {
  fn: LegacyFunction;
  tableLink: (id: string) => React.ReactNode;
  functionLink: (id: string) => React.ReactNode;
  runHref?: string;
}) {
  return (
    <>
      <dl className="metadata-grid">
        <div>
          <dt>機能タイプ</dt>
          <dd>
            {functionTypes[fn.type]
              ? functionTypes[fn.type] + '（' + fn.type + '）'
              : fn.type || '未指定'}
          </dd>
        </div>
        <div>
          <dt>実行状態</dt>
          <dd>
            {runHref ? (
              <a className="text-link" href={runHref}>
                部門管理で利用できます →
              </a>
            ) : (
              '定義を保存済み・実行は未対応'
            )}
          </dd>
        </div>
      </dl>
      {fn.description && <p className="detail-description">{fn.description}</p>}
      <div className="detail-block">
        <h3>使用するテーブル</h3>
        {fn.tableIds.length ? (
          <div className="reference-list">{fn.tableIds.map(tableLink)}</div>
        ) : (
          <p className="muted">明示的なテーブル参照はありません。</p>
        )}
      </div>
      {fn.fields.length > 0 && (
        <div className="detail-block">
          <h3>表示・入力する項目</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>種類</th>
                  <th>データ項目</th>
                  <th>表示設定</th>
                </tr>
              </thead>
              <tbody>
                {fn.fields.map((field) => (
                  <tr key={field.nodeId}>
                    <td>
                      {{
                        Column: '一覧列',
                        Filter: '検索条件',
                        Field: '入力項目',
                        BatchField: '一括項目',
                        AddRowListColumn: '追加候補列',
                      }[field.kind] ?? field.kind}
                    </td>
                    <td>
                      <code>{field.dataSource}</code>
                    </td>
                    <td className="options-cell">{field.options || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {fn.calledFunctionIds.length > 0 && (
        <div className="detail-block">
          <h3>関連する画面・機能</h3>
          <div className="reference-list">{fn.calledFunctionIds.map(functionLink)}</div>
        </div>
      )}
    </>
  );
}

function RawNode({ id, sourceId, nodeId }: { id: string; sourceId: string; nodeId: string }) {
  const [node, setNode] = useState<XmlNode>();
  const [error, setError] = useState('');
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!opened || node) return;
    let active = true;
    void api.api.projects[':id'].legacy[':sourceId'].nodes[':nodeId']
      .$get({ param: { id, sourceId, nodeId } })
      .then(readResponse)
      .then((data) => {
        if (active) setNode(data.node);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id, sourceId, nodeId, opened, node]);
  return (
    <details className="raw-definition" onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>元の属性・未変換の設定を確認</summary>
      {opened &&
        (error ? (
          <Notice>{error}</Notice>
        ) : !node ? (
          <Loading />
        ) : (
          <>
            <p className="detail-footnote">{node.path}</p>
            <pre>
              {JSON.stringify(
                node,
                (key, value: unknown) =>
                  /password|secret|token/i.test(key) ? '（非表示）' : value,
                2,
              )}
            </pre>
          </>
        ))}
    </details>
  );
}

function ImportReport({
  id,
  document,
  bundle,
}: {
  id: string;
  document: LegacyDocument;
  bundle: LegacyBundle;
}) {
  const candidates = bundle.mappingCandidates.filter(
    (candidate) =>
      candidate.designSourceId === document.id || candidate.runtimeSourceId === document.id,
  );
  function downloadReport() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' }),
    );
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'xtea-import-report.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section className="import-report">
      <div className="section-heading">
        <div>
          <h2>取り込み結果</h2>
          <p className="muted">原本を保持し、読み取れた内容と残っている設定を記録しました。</p>
        </div>
        <button className="button secondary" onClick={downloadReport}>
          結果をJSONで保存
        </button>
      </div>
      <div className="report-metrics">
        <div>
          <strong>{document.tables.length}</strong>
          <span>テーブル</span>
        </div>
        <div>
          <strong>{document.functions.length}</strong>
          <span>画面・機能</span>
        </div>
        <div>
          <strong>{document.scripts.length}</strong>
          <span>スクリプト（未実行）</span>
        </div>
        <div>
          <strong>{document.retained.length}</strong>
          <span>未変換の設定種類</span>
        </div>
      </div>
      <dl className="source-metadata">
        <div>
          <dt>元ファイル</dt>
          <dd>
            {document.filename}{' '}
            <a
              className="text-button"
              href={'/api/projects/' + id + '/legacy/' + document.id + '/original'}
              download
            >
              原本をダウンロード
            </a>
          </dd>
        </div>
        <div>
          <dt>システム</dt>
          <dd>
            {document.systemName || '名称なし'} / {document.systemVersion || '版未指定'}
          </dd>
        </div>
        <div>
          <dt>形式 / 文字コード</dt>
          <dd>
            {document.sourceFormatVersion || '未指定'} / {document.encoding}
          </dd>
        </div>
        <div>
          <dt>SHA-256</dt>
          <dd>
            <code>{document.sha256}</code>
          </dd>
        </div>
      </dl>
      {document.warnings.length > 0 && (
        <Notice>
          <strong>確認が必要な参照：{document.warnings.length}件</strong>
          <ul>
            {document.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </Notice>
      )}
      <div className="detail-block">
        <h3>
          基本設計と実行仕様の対応候補 <span className="count">{candidates.length}</span>
        </h3>
        <p className="muted">
          基本設計のSortKeyと実行仕様のIDが一致した候補です。対応は未確定で、定義を自動結合していません。
        </p>
        {candidates.length > 0 && (
          <details className="report-details">
            <summary>対応候補を表示</summary>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>種類</th>
                    <th>基本設計の内部ID</th>
                    <th>実行仕様のID</th>
                    <th>状態</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((candidate) => (
                    <tr key={candidate.kind + candidate.designId}>
                      <td>{candidate.kind === 'table' ? 'テーブル' : '機能'}</td>
                      <td>
                        <code>{candidate.designId}</code>
                      </td>
                      <td>
                        <code>{candidate.runtimeId}</code>
                      </td>
                      <td>未確定</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </div>
      <div className="detail-block">
        <h3>
          未変換の設定 <span className="count">{document.retained.length}</span>
        </h3>
        <p className="muted">
          文書化済みの設定（一覧には未投影）と、未確認の拡張を区別しています。値は原本と要素ツリーに保持しています。
        </p>
        <div className="table-wrap report-settings">
          <table>
            <thead>
              <tr>
                <th>設定名</th>
                <th>場所</th>
                <th>種類</th>
                <th>件数</th>
              </tr>
            </thead>
            <tbody>
              {document.retained.map((item) => (
                <tr key={`${item.kind}:${item.scope ?? item.path}:${item.name}`}>
                  <td>
                    <code>{item.name}</code>
                  </td>
                  <td>
                    <code>{item.scope ? `/${item.scope}` : item.path}</code>
                  </td>
                  <td>
                    {item.documented === true
                      ? '文書化済み'
                      : item.documented === false
                        ? '未確認の拡張'
                        : '未分類'}
                    {' / '}
                    {item.kind === 'attribute' ? '属性' : '要素'}
                  </td>
                  <td>{item.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div className="import-explanation">
        <strong>業務の実行について</strong>
        <p>
          実行に対応した部門管理は「業務を使う」から開けます。その他の業務ルール・帳票・画面遷移は定義を保存した状態です。
        </p>
      </div>
    </section>
  );
}
