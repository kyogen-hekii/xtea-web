import { useState } from 'react';
import { addTableFromSQL, type ModelDocument } from '@xtea/model';
import { api, errorMessage, readResponse } from './api';

type Database = { document: string; id: string; label: string; readOnly: boolean };
type Result = {
  columns: string[];
  rows: (string | number | null | { base64: string })[][];
  truncated: boolean;
  rowLimit: number;
  byteLimit: number;
  updateCount: string | null;
};
export function SQLTools({
  project,
  document,
  disabled,
  onChange,
}: {
  project: string;
  document: ModelDocument;
  disabled: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [opened, setOpened] = useState(false);
  const [databases, setDatabases] = useState<Database[]>([]);
  const [selection, setSelection] = useState(0);
  const [sql, setSQL] = useState('SELECT 1 AS value');
  const [ddl, setDDL] = useState('CREATE TABLE NEW_TABLE (ID INTEGER PRIMARY KEY)');
  const [subsystem, setSubsystem] = useState(document.groups[0]?.id ?? '');
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [result, setResult] = useState<Result>();
  const [modules, setModules] =
    useState<{ physical: string; name: string; rows: string; archive: boolean }[]>();
  const route = api.api.projects[':id'].sql;
  const param = { id: project };
  async function load() {
    setOpened(true);
    setPending(true);
    setError('');
    try {
      setDatabases(await readResponse(await route.databases.$get({ param })));
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }
  async function execute(list: boolean) {
    const selected = databases[selection];
    if (!selected || pending) return;
    setPending(true);
    setError('');
    setResult(undefined);
    setModules(undefined);
    const target = { document: selected.document, id: selected.id };
    try {
      if (list) setModules(await readResponse(await route.modules.$post({ param, json: target })));
      else
        setResult(
          await readResponse(
            await route.execute.$post({ param, json: { ...target, sql, confirmed } }),
          ),
        );
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
      setConfirmed(false);
    }
  }
  return (
    <section aria-label="SQLツール">
      <button
        className="button secondary"
        disabled={disabled || pending}
        onClick={() => (opened ? setOpened(false) : void load())}
      >
        SQLツール{opened ? 'を閉じる' : 'を開く'}
      </button>
      {opened && (
        <fieldset disabled={disabled || pending}>
          <legend>SQLコンソール・テーブル定義作成</legend>
          <p>
            所有者専用。主DBの業務表は未定義でも更新できます。管理表・仮想表・復旧用アーカイブの更新とスキーマSQLは拒否します。型・ルール・履歴記録を迂回する直接更新です。構造変更は定義の保存・差分確認・適用を使ってください。SQLが制限時間内に終了しない場合は未確定の変更を取り消して停止します。
          </p>
          <label>
            SQL対象DB
            <select
              aria-label="SQL対象DB"
              value={selection}
              onChange={(event) => {
                setSelection(Number(event.target.value));
                setConfirmed(false);
                setResult(undefined);
                setModules(undefined);
              }}
            >
              {databases.map((db, i) => (
                <option key={JSON.stringify([db.document, db.id])} value={i}>
                  {db.label}
                  {db.readOnly ? '（読取専用）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label>
            実行SQL
            <textarea
              aria-label="実行SQL"
              rows={5}
              style={{ width: '100%', fontFamily: 'monospace' }}
              value={sql}
              onChange={(event) => {
                setSQL(event.target.value);
                setConfirmed(false);
              }}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={databases[selection]?.readOnly}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            更新を確認して実行
          </label>
          <button
            className="button secondary"
            disabled={!databases.length}
            onClick={() => void execute(false)}
          >
            SQLを実行
          </button>
          <button
            className="button secondary"
            disabled={!databases.length}
            onClick={() => void execute(true)}
          >
            モジュールの一覧
          </button>
          {result && (
            <div role="status">
              {result.updateCount !== null && <p>更新件数: {result.updateCount}</p>}
              <p>
                表示 {result.rows.length} 行 / 上限 {result.rowLimit} 行・{result.byteLimit} bytes
                {result.truncated ? '（結果を切り詰めました）' : ''}
              </p>
              <div style={{ overflowX: 'auto' }}>
                <table aria-label="SQL結果">
                  <thead>
                    <tr>
                      {result.columns.map((name, i) => (
                        <th key={i}>{name}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row, i) => (
                      <tr key={i}>
                        {row.map((value, j) => (
                          <td key={j}>
                            {value === null
                              ? 'NULL'
                              : typeof value === 'object'
                                ? 'Base64: ' + value.base64
                                : String(value)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {modules && (
            <table aria-label="SQLモジュール一覧">
              <thead>
                <tr>
                  <th>物理テーブル</th>
                  <th>Editor名称</th>
                  <th>レコード件数</th>
                  <th>保護</th>
                </tr>
              </thead>
              <tbody>
                {modules.map((module) => (
                  <tr key={module.physical}>
                    <td>{module.physical}</td>
                    <td>{module.name}</td>
                    <td>{module.rows}</td>
                    <td>{module.archive ? 'アーカイブ（復旧用・更新不可）' : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <hr />
          <label>
            SQL作成先サブシステム
            <select
              aria-label="SQL作成先サブシステム"
              value={subsystem}
              onChange={(event) => setSubsystem(event.target.value)}
            >
              <option value="">選択してください</option>
              {document.groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name || group.id}
                </option>
              ))}
            </select>
          </label>
          <label>
            定義用CREATE TABLE
            <textarea
              aria-label="定義用CREATE TABLE"
              rows={5}
              style={{ width: '100%', fontFamily: 'monospace' }}
              value={ddl}
              onChange={(event) => setDDL(event.target.value)}
            />
          </label>
          <button
            className="button secondary"
            onClick={() => {
              setError('');
              setNotice('');
              try {
                const added = addTableFromSQL(document, subsystem, ddl);
                onChange(added.document);
                setNotice(
                  'テーブルを下書きに追加しました。DBは変更していません。' +
                    added.notices.join(' '),
                );
              } catch (error) {
                setError(errorMessage(error));
              }
            }}
          >
            SQLから表定義を追加
          </button>
          {notice && <p role="status">{notice}</p>}
          {error && <p role="alert">{error}</p>}
        </fieldset>
      )}
    </section>
  );
}
