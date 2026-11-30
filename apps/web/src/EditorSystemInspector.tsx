import { useState } from 'react';
import {
  addSubsystem,
  assignSubsystem,
  credentialFields,
  definitionSearchKey,
  dateEditCodes,
  formatEditDate,
  isDateEditCode,
  editorSystemOf,
  removeSubsystem,
  removeSystemChild,
  systemEditError,
  setEditorExtensionAttribute,
  systemFields,
  type ModelDocument,
  type SystemChild,
} from '@xtea/model';
import { ScriptEditor } from './ScriptEditor';

const labels: Record<string, string> = {
  DatabaseName: 'メインDB JDBC URL',
  DatabaseUser: 'メインDB ユーザ',
  DatabasePassword: 'メインDB パスワード',
  AppServerName: 'DBメソッドURL',
  DBCP: 'メインDB DBCP',
  VariantsTable: 'システム制御：区分テーブル（VariantsTable）',
  UserTable: 'ユーザテーブル',
  UserFilterValueTable: 'ユーザフィルター値テーブル',
  NumberingTable: 'システム定義：採番制御テーブル（NumberingTable）',
  UserVariantsTable: 'ユーザ区分テーブル',
  SessionTable: 'セッションテーブル',
  SessionDetailTable: 'セッション明細テーブル',
  TaxTable: '税テーブル',
  CalendarTable: 'カレンダーテーブル',
  ExchangeRateAnnualTable: '年為替レートテーブル',
  ExchangeRateMonthlyTable: '月為替レートテーブル',
  ImageFileFolder: '画像フォルダ',
  WelcomePageURL: 'メニュー用URL',
  OutputFolder: '出力フォルダ',
  LogFileFolder: 'ログファイルフォルダ',
  LoggingSize: 'ログ最大サイズ',
  AutoConnectToEdit: 'Editor起動時にDB接続',
  SkipModuleCheck: 'Editor起動時にモジュールチェックをスキップ',
  SkipPreload: 'Driver起動時にプリロードをスキップ',
  DateFormat: '日付形式',
  SystemFont: 'Driverフォント',
  HashFormat: 'ハッシュ方式',
  EditorUser: 'Editor起動ユーザ',
  EditorUserPassword: 'Editor起動パスワード',
  DriverVMOptions: 'Driver VMオプション',
  ProxyIP: 'Proxy IP',
  ProxyPort: 'Proxy Port',
  SmtpHost: 'SMTPホスト',
  SmtpPort: 'SMTPポート',
  SmtpUser: 'SMTPユーザ',
  SmtpPassword: 'SMTPパスワード',
  SmtpAdminEmail: '管理者メールアドレス',
};
const booleans = new Set(['AutoConnectToEdit', 'SkipModuleCheck', 'SkipPreload']);
const secret = new Set<string>(credentialFields);
type ChildKind = 'subDBs' | 'printFonts';
const childFields: Record<ChildKind, { label: string; fields: string[] }> = {
  subDBs: {
    label: 'サブDB（接続の定義）',
    fields: ['ID', 'Name', 'Description', 'User', 'Password', 'DBCP'],
  },
  printFonts: { label: '印刷用フォント', fields: ['ID', 'FontName', 'PDFFontName', 'PDFEncoding'] },
};
export function EditorSystemInspector({
  document,
  busy,
  onChange,
}: {
  document: ModelDocument;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [draft, setDraft] = useState<{ base: ModelDocument; value: ModelDocument }>();
  const [subId, setSubId] = useState('');
  const [subName, setSubName] = useState('');
  const [error, setError] = useState('');
  const [revealed, setRevealed] = useState<string[]>([]);
  const [extensionName, setExtensionName] = useState('');
  const [extensionValue, setExtensionValue] = useState('');
  const value = draft?.value ?? document;
  const children = editorSystemOf(value);
  const stale = !!draft && draft.base !== document;
  const update = (change: (doc: ModelDocument) => ModelDocument) => {
    if (busy || stale) return;
    setDraft({ base: draft?.base ?? document, value: change(value) });
    setError('');
  };
  const setAttribute = (key: string, text: string) =>
    update((doc) => ({ ...doc, attributes: { ...doc.attributes, [key]: text } }));
  const setChild = (kind: ChildKind, id: string, patch: (child: SystemChild) => SystemChild) =>
    update((doc) => {
      const settings = editorSystemOf(doc);
      return {
        ...doc,
        editorSystem: {
          ...settings,
          [kind]: settings[kind].map((child) => (child.id === id ? patch(child) : child)),
        },
      };
    });
  const reserved = new Set([
    'Name',
    'Version',
    'Remarks',
    'FormatVersion',
    'CurrencyTable',
    'CurrencyDetailTable',
    'LoginScript',
    'ScriptFunctions',
    ...Object.values(systemFields).flat(),
  ]);
  const unknown = Object.keys(value.attributes).filter((key) => !reserved.has(key));
  const groups = [...value.groups].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return (
    <section
      aria-label="システム・サブシステムの定義"
      className="field-definition"
      id="editor-system-inspector"
    >
      <h3>システム・サブシステムの定義</h3>
      <p className="muted">
        設定は下書きに反映し、Studioの「設計を保存」で永続化します。PostgreSQLの接続定義には
        jdbc:postgresql:
        を指定し、接続先と認証情報はサーバー側で割り当てます。ここに新しい接続情報を入力しないでください。旧定義に含まれるパスワードは平文のまま保持されます。共有・書き出し時に注意してください。
      </p>
      <p className="muted">
        採番制御テーブルとユーザ区分テーブルは上部の「採番の設定」「区分の設定」と同じ定義値を編集します。
        旧システム制御の VariantsTable はユーザ区分テーブルとは別の設定です。
      </p>
      {value.kind === 'runtime' && (
        <details>
          <summary>ネイティブの拡張システム属性 ({unknown.length})</summary>
          <p className="muted">
            元の値は表示しません。保持済み属性を上書きするか、x-
            で始まる属性を追加できます。書き出し専用の情報で、旧Driverでの動作を保証しません。
          </p>
          <code>{unknown.join(', ')}</code>
          <fieldset disabled={busy || stale}>
            <legend>拡張属性を設定</legend>
            <label>
              拡張属性名
              <input
                value={extensionName}
                placeholder="x-note"
                onChange={(e) => setExtensionName(e.target.value)}
              />
            </label>
            <label>
              拡張属性値
              <input
                type="password"
                value={extensionValue}
                onChange={(e) => setExtensionValue(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="button secondary"
              disabled={!extensionName}
              onClick={() => {
                try {
                  update((doc) => setEditorExtensionAttribute(doc, extensionName, extensionValue));
                  setExtensionName('');
                  setExtensionValue('');
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : String(cause));
                }
              }}
            >
              拡張属性を下書きに設定
            </button>
          </fieldset>
        </details>
      )}
      <p role="status">
        {stale ? '外部から定義が変更されました。編集を破棄して再読み込みしてください。' : error}
      </p>
      <label>
        システム名
        <input
          aria-label="システム名"
          data-definition-search-key={definitionSearchKey(
            { kind: 'system', id: document.id },
            'name',
          )}
          value={value.name}
          onChange={(e) =>
            update((doc) => ({
              ...doc,
              name: e.target.value,
              attributes: { ...doc.attributes, Name: e.target.value },
            }))
          }
          disabled={busy || stale}
        />
      </label>
      <label>
        バージョン
        <input
          aria-label="システムのバージョン"
          value={value.attributes.Version ?? ''}
          onChange={(e) =>
            update((doc) => ({
              ...doc,
              attributes: { ...doc.attributes, Version: e.target.value },
              ...(doc.system ? { system: { ...doc.system, version: e.target.value } } : {}),
            }))
          }
          disabled={busy || stale}
        />
      </label>
      <label>
        システムの説明
        <textarea
          aria-label="システムの説明"
          data-definition-search-key={definitionSearchKey(
            { kind: 'system', id: document.id },
            'Remarks',
          )}
          value={(value.attributes.Remarks ?? '').replaceAll('#EOL#', '\n')}
          onChange={(e) => setAttribute('Remarks', e.target.value.replaceAll('\n', '#EOL#'))}
          disabled={busy || stale}
        />
      </label>
      {document.kind === 'runtime' && (
        <details>
          <summary>旧形式の出力属性</summary>
          <p className="muted">
            出力・再取込用です。通貨制御をWeb実行に追加しません。空欄のFormatVersionには出力時に既定値を使います。
          </p>
          {(['FormatVersion', 'CurrencyTable', 'CurrencyDetailTable'] as const).map((key) => (
            <label key={key}>
              {key}
              <input
                aria-label={key}
                data-system-attribute={key}
                value={value.attributes[key] ?? ''}
                disabled={busy || stale}
                onChange={(event) =>
                  update((doc) => {
                    const attributes = { ...doc.attributes };
                    if (event.target.value) attributes[key] = event.target.value;
                    else delete attributes[key];
                    return { ...doc, attributes };
                  })
                }
              />
            </label>
          ))}
        </details>
      )}
      {Object.entries(systemFields).map(([section, keys]) => (
        <details key={section} open={section === 'database'}>
          <summary>
            {
              (
                {
                  database: 'DB接続・プール（実行未対応）',
                  control: 'システム制御テーブル',
                  files: '画像・メニュー・出力・ログ（旧アダプター未対応）',
                  startup: '起動・日付・フォント・ハッシュ',
                  network: 'Proxy / SMTP（送信未対応）',
                } as Record<string, string>
              )[section]
            }
          </summary>
          <div className="field-definition-body">
            {keys.map((key) => (
              <label key={key}>
                {labels[key] ?? key}
                {key === 'OutputFolder' && (
                  <small className="muted">
                    xtea://project/reports のように指定すると、オーナーが完了した PDF
                    をスクリプトと共用する作業領域へ自動保存します。
                  </small>
                )}
                {key === 'DateFormat' ? (
                  <select
                    aria-label={labels[key]}
                    data-system-attribute={key}
                    value={value.attributes[key] ?? ''}
                    onChange={(e) => setAttribute(key, e.target.value)}
                    disabled={busy || stale}
                  >
                    <option value="">未設定</option>
                    {value.attributes.DateFormat &&
                      !isDateEditCode(value.attributes.DateFormat) && (
                        <option value={value.attributes.DateFormat}>
                          未検証の旧形式: {value.attributes.DateFormat}
                        </option>
                      )}
                    {dateEditCodes.map((format) => (
                      <option key={format} value={format}>
                        {format} —{' '}
                        {formatEditDate('2010-06-17', format, {
                          now: () => new Date(0),
                          offsetMinutes: 0,
                        })}
                      </option>
                    ))}
                  </select>
                ) : booleans.has(key) ? (
                  <input
                    type="checkbox"
                    aria-label={labels[key]}
                    data-system-attribute={key}
                    checked={value.attributes[key] === 'T'}
                    onChange={(e) => setAttribute(key, e.target.checked ? 'T' : 'F')}
                    disabled={busy || stale}
                  />
                ) : (
                  <span>
                    <input
                      aria-label={labels[key]}
                      data-system-attribute={key}
                      type={secret.has(key) && !revealed.includes(key) ? 'password' : 'text'}
                      autoComplete="off"
                      value={value.attributes[key] ?? ''}
                      onChange={(e) => setAttribute(key, e.target.value)}
                      disabled={busy || stale}
                    />
                    {secret.has(key) && (
                      <button
                        type="button"
                        className="button secondary small"
                        onClick={() =>
                          setRevealed((list) =>
                            list.includes(key)
                              ? list.filter((item) => item !== key)
                              : [...list, key],
                          )
                        }
                      >
                        {revealed.includes(key) ? '隠す' : '表示'}: {labels[key] ?? key}
                      </button>
                    )}
                  </span>
                )}
              </label>
            ))}
          </div>
        </details>
      ))}
      {(['subDBs', 'printFonts'] as const).map((kind) => (
        <details key={kind}>
          <summary>
            {childFields[kind].label} ({children[kind].length})
          </summary>
          <div className="field-definition-body">
            {children[kind].map((child) => (
              <fieldset key={child.id}>
                <legend>
                  {child.attributes.Name || child.attributes.FontName || child.id} (
                  {child.attributes.ID || child.id})
                </legend>
                {childFields[kind].fields.map((field) => (
                  <label key={field}>
                    {field}
                    <input
                      aria-label={`${kind} ${child.id} ${field}`}
                      type={
                        field === 'Password' && !revealed.includes(`${kind}:${child.id}`)
                          ? 'password'
                          : 'text'
                      }
                      autoComplete="off"
                      value={child.attributes[field] ?? ''}
                      readOnly={field === 'ID'}
                      onChange={(e) =>
                        setChild(kind, child.id, (entry) => ({
                          ...entry,
                          attributes: { ...entry.attributes, [field]: e.target.value },
                        }))
                      }
                      disabled={busy || stale}
                    />
                  </label>
                ))}
                {kind === 'subDBs' && (
                  <button
                    type="button"
                    aria-label={`${child.attributes.ID || child.id} のパスワードの表示`}
                    aria-pressed={revealed.includes(`${kind}:${child.id}`)}
                    onClick={() => {
                      const key = `${kind}:${child.id}`;
                      setRevealed((list) =>
                        list.includes(key) ? list.filter((item) => item !== key) : [...list, key],
                      );
                    }}
                  >
                    パスワードを{revealed.includes(`${kind}:${child.id}`) ? '隠す' : '表示'}
                  </button>
                )}
                <button
                  type="button"
                  className="button secondary small"
                  disabled={busy || stale}
                  onClick={() => {
                    const next = removeSystemChild(value, kind, child.id);
                    if (!next) {
                      setError(
                        'この設定を参照する定義または保持すべき子要素があるため削除できません。',
                      );
                      return;
                    }
                    update(() => next);
                  }}
                >
                  削除
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              className="button secondary small"
              disabled={busy || stale}
              onClick={() => {
                const id = window.prompt(`${childFields[kind].label} ID`);
                if (!id) return;
                if (
                  !/^[A-Za-z0-9_-]{1,128}$/.test(id) ||
                  children[kind].some((entry) => (entry.attributes.ID ?? entry.id) === id)
                ) {
                  setError('IDが無効または重複しています。');
                  return;
                }
                update((doc) => ({
                  ...doc,
                  editorSystem: {
                    ...editorSystemOf(doc),
                    [kind]: [...editorSystemOf(doc)[kind], { id, attributes: { ID: id } }],
                  },
                }));
              }}
            >
              追加
            </button>
          </div>
        </details>
      ))}
      <details>
        <summary>ログインスクリプト・共通スクリプト（実行APIは別途対応）</summary>
        {(['LoginScript', 'ScriptFunctions'] as const).map((id) => (
          <div key={id}>
            <h4>{id}</h4>
            <ScriptEditor
              labelPrefix={`${id} の`}
              document={value}
              scripts={[
                value.scripts.find((s) => s.id === id) ?? {
                  id,
                  name: id,
                  event: id,
                  phase: '',
                  text: '',
                  attributes: {},
                },
              ]}
              onChange={(scripts) =>
                update((doc) => ({
                  ...doc,
                  scripts: [
                    ...doc.scripts.filter((s) => s.id !== id),
                    ...scripts.filter((s) => s.id === id),
                  ],
                  attributes: {
                    ...doc.attributes,
                    [id]: (scripts.find((s) => s.id === id)?.text ?? '').replaceAll('\n', '#EOL#'),
                  },
                }))
              }
              syntax={{ disabled: busy || stale, contextKey: `${value.id}:${id}` }}
            />
          </div>
        ))}
      </details>
      <details open>
        <summary>サブシステム一覧（ID順）</summary>
        <div className="field-definition-body">
          <p className="muted">
            IDは作成後変更できません。テーブルと機能はサブシステムへ再割当できます。図面上のテーブル配置は別定義です。
          </p>
          <label>
            新しいサブシステムID
            <input
              aria-label="新しいサブシステムID"
              value={subId}
              onChange={(e) => setSubId(e.target.value)}
              disabled={busy || stale}
            />
          </label>
          <label>
            新しいサブシステム名
            <input
              aria-label="新しいサブシステム名"
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              disabled={busy || stale}
            />
          </label>
          <button
            type="button"
            disabled={busy || stale}
            onClick={() => {
              const next = addSubsystem(value, subId, subName);
              if (!next) {
                setError('サブシステムIDが無効または重複しています。');
                return;
              }
              update(() => next);
              setSubId('');
              setSubName('');
            }}
          >
            サブシステムを追加
          </button>
          {groups.map((group) => {
            const diagram = value.diagrams.find((item) => item.id === group.id);
            return (
              <fieldset key={group.id}>
                <legend>{group.id}（IDは変更不可）</legend>
                <label>
                  サブシステム名
                  <input
                    aria-label={`${group.id} サブシステム名`}
                    data-definition-search-key={definitionSearchKey(
                      { kind: 'subsystem', id: group.id },
                      'name',
                    )}
                    value={group.name}
                    disabled={busy || stale}
                    onChange={(e) =>
                      update((doc) => ({
                        ...doc,
                        groups: doc.groups.map((g) =>
                          g.id === group.id ? { ...g, name: e.target.value } : g,
                        ),
                        diagrams: doc.diagrams.map((d) =>
                          d.id === group.id
                            ? {
                                ...d,
                                name: e.target.value,
                                attributes: { ...d.attributes, Name: e.target.value },
                              }
                            : d,
                        ),
                      }))
                    }
                  />
                </label>
                <label>
                  サブシステムの説明
                  <textarea
                    aria-label={`${group.id} サブシステムの説明`}
                    data-definition-search-key={definitionSearchKey(
                      { kind: 'subsystem', id: group.id },
                      'Remarks',
                    )}
                    value={(diagram?.attributes.Remarks ?? '').replaceAll('#EOL#', '\n')}
                    disabled={busy || stale}
                    onChange={(e) =>
                      update((doc) => ({
                        ...doc,
                        diagrams: doc.diagrams.map((d) =>
                          d.id === group.id
                            ? {
                                ...d,
                                attributes: {
                                  ...d.attributes,
                                  Remarks: e.target.value.replaceAll('\n', '#EOL#'),
                                },
                              }
                            : d,
                        ),
                      }))
                    }
                  />
                </label>
                <p>
                  テーブル:{' '}
                  {value.tables
                    .filter((table) => table.group === group.id)
                    .map((table) => table.id)
                    .join(', ') || 'なし'}{' '}
                  / 機能:{' '}
                  {value.functions
                    .filter((fn) => fn.group === group.id)
                    .map((fn) => fn.id)
                    .join(', ') || 'なし'}{' '}
                  / 図面配置: {diagram?.nodes.length ?? 0} / 関係: {diagram?.relations.length ?? 0}
                </p>
                <button
                  type="button"
                  disabled={busy || stale}
                  onClick={() => {
                    const next = removeSubsystem(value, group.id);
                    if (!next) {
                      setError('参照または図面構成のあるサブシステムは削除できません。');
                      return;
                    }
                    update(() => next);
                  }}
                >
                  サブシステムを削除
                </button>
              </fieldset>
            );
          })}
          {(['table', 'function'] as const).map((kind) => (
            <div key={kind}>
              <h4>{kind === 'table' ? 'テーブル' : '機能'}の所属</h4>
              {(kind === 'table' ? value.tables : value.functions).map((item) => (
                <label key={item.id}>
                  {item.name} ({item.id})
                  <select
                    aria-label={`${kind} ${item.id} サブシステム`}
                    value={item.group}
                    disabled={busy || stale}
                    onChange={(e) => {
                      const next = assignSubsystem(value, kind, item.id, e.target.value);
                      if (next) update(() => next);
                    }}
                  >
                    <option value="">未所属</option>
                    {groups.map((group) => (
                      <option key={group.id} value={group.id}>
                        {group.id} {group.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          ))}
        </div>
      </details>
      <div className="definition-tools">
        <button
          type="button"
          className="button secondary small"
          disabled={busy || stale || !draft}
          onClick={() => {
            const issue = systemEditError(value);
            if (issue) {
              setError(issue);
              return;
            }
            onChange(value);
            setDraft(undefined);
            setError('');
          }}
        >
          設定を下書きに反映
        </button>
        <button
          type="button"
          className="button secondary small"
          disabled={busy}
          onClick={() => {
            setDraft(undefined);
            setError('');
            setRevealed([]);
          }}
        >
          変更を破棄
        </button>
      </div>
    </section>
  );
}
