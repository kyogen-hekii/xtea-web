import { createContext, useEffect, useRef, useState } from 'react';
import { hc } from 'hono/client';
import {
  SQL_LOCALE_PROFILES,
  sqlLocaleProfileTerritory,
  formatSqlLocaleTemporal,
  sqlLocaleCase,
  type SqlCompatibilityContext as Context,
} from '@xtea/model';
import type { sqlCompatibilityContextRoutes } from '../../server/src/sql-compatibility-context';
import { trackedFetch } from './activity';
import { readResponse, errorMessage } from './api';
import { Notice } from './components';
const route = hc<ReturnType<typeof sqlCompatibilityContextRoutes>>('/', { fetch: trackedFetch }).api
  .projects[':id']['sql-context'];
const blank = (): Context => ({
  version: 1,
  connectionUser: '',
  currentSchema: '',
  sqlAuthorization: false,
  currentRole: null,
  territory: null,
  formatProfile: null,
});
export const SqlContext = createContext<Context | null>(null);
export function SqlCompatibilityContext({
  id,
  onChanged,
}: {
  id: string;
  onChanged?: (context: Context | null) => void;
}) {
  const [state, setState] = useState<{
    revision: number;
    context: Context | null;
    candidates: {
      document: string;
      connectionUser?: string;
      urlUser?: string;
      protocol?: string;
      territory?: string;
      sqlAuthorization?: boolean;
    }[];
    portableCandidate: Context | null;
  }>();
  const [fields, setFields] = useState<Context>(blank);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  async function load() {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const value = await route.$get({ param: { id } }).then(readResponse);
      if (!alive.current) return;
      setState(value);
      onChanged?.(value.context);
      setFields(value.context ?? blank());
      setConfirmed(false);
    } catch (error) {
      if (alive.current) setError(errorMessage(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function save(clear = false) {
    if (!state || !confirmed) return;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const value = await route
        .$put({
          param: { id },
          json: { revision: state.revision, context: clear ? null : fields, confirmed: true },
        })
        .then(readResponse);
      if (!alive.current) return;
      setState({ ...state, ...value });
      setFields(value.context ?? blank());
      setConfirmed(false);
      setSaved(true);
      onChanged?.(value.context);
    } catch (error) {
      if (alive.current) setError(errorMessage(error));
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <details
      className="sql-context-panel"
      onToggle={(event) => {
        if (event.currentTarget.open && !state && !busy) void load();
      }}
    >
      <summary>SQL互換context（所有者のみ）</summary>
      <p>
        Webログインとは別の、プロジェクトのSQL接続情報です。USER・CURRENT_USER・SESSION_USERは接続ユーザー、CURRENT
        SCHEMA・CURRENT SQLIDは現在のスキーマを返します。
      </p>
      <p>
        変更は以後の評価に使われ、保存済みデータを書き換えません。未設定ではD15として拒否します。SQL
        authorizationが無効ならCURRENT_ROLEは拒否し、有効でroleが空ならNULL、設定したroleはSQLの引用識別子を返します。
      </p>
      <p>
        日時・case profileはJava8
        JREのLONG書式、Gregorianの1582年cutover、固定UTCです。旧DBのtimezoneを復元した値ではありません。UTC/GMTと数値offset以外のnamed
        zone、formatterのzoneを変更する形式は拒否します。選んだprofileも下の確認・保存・未設定に戻す操作の対象です。
      </p>
      {error && <Notice>{error}</Notice>}
      <fieldset disabled={busy || !state} style={{ display: 'grid', gap: 12, maxWidth: 640 }}>
        <legend>SQL接続identity</legend>
        {state?.context === null && <p>SQL接続identityは未設定です。</p>}
        {state?.candidates.map((candidate) => (
          <div key={candidate.document}>
            <p>
              取込候補（未認証）: {candidate.document} / user:{' '}
              {candidate.connectionUser ?? '未指定'} / URL user: {candidate.urlUser ?? '未指定'} /
              JDBC: {candidate.protocol ?? '不明'} / territory: {candidate.territory ?? '未指定'}
            </p>
            <button
              type="button"
              onClick={() => {
                setFields({
                  ...blank(),
                  connectionUser: candidate.connectionUser ?? candidate.urlUser ?? '',
                  currentSchema: candidate.connectionUser ?? candidate.urlUser ?? '',
                  sqlAuthorization: candidate.sqlAuthorization ?? false,
                });
                setConfirmed(false);
              }}
            >
              取込候補をSQL接続identityへ入力
            </button>
          </div>
        ))}
        {state?.portableCandidate && (
          <div>
            <p>
              可搬パッケージの候補（未確認）: {state.portableCandidate.connectionUser} /{' '}
              {state.portableCandidate.currentSchema} /{' '}
              {state.portableCandidate.formatProfile ?? '日時・case profile未設定'}
            </p>
            <button
              type="button"
              onClick={() => {
                setFields(state.portableCandidate!);
                setConfirmed(false);
              }}
            >
              可搬候補をSQL接続identityへ入力
            </button>
          </div>
        )}
        <label>
          SQL接続ユーザー
          <input
            value={fields.connectionUser}
            maxLength={128}
            onChange={(event) => {
              const connectionUser = event.target.value;
              setFields({
                ...fields,
                connectionUser,
                currentSchema:
                  !fields.currentSchema || fields.currentSchema === fields.connectionUser
                    ? connectionUser
                    : fields.currentSchema,
              });
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          SQL現在のスキーマ
          <input
            value={fields.currentSchema}
            maxLength={128}
            onChange={(event) => {
              setFields({ ...fields, currentSchema: event.target.value });
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={fields.sqlAuthorization}
            onChange={(event) => {
              setFields({ ...fields, sqlAuthorization: event.target.checked, currentRole: null });
              setConfirmed(false);
            }}
          />
          SQL authorizationを有効にする
        </label>
        <label>
          SQL現在のrole（空はNULL）
          <input
            disabled={!fields.sqlAuthorization}
            value={fields.currentRole ?? ''}
            maxLength={128}
            onChange={(event) => {
              setFields({ ...fields, currentRole: event.target.value || null });
              setConfirmed(false);
            }}
          />
        </label>
        <label>
          SQL日時・case互換profile
          <select
            value={fields.formatProfile ?? ''}
            onChange={(event) => {
              const selected = SQL_LOCALE_PROFILES.find(
                (profile) => profile === event.target.value,
              );
              if (event.target.value && !selected) {
                setError('未対応のSQL互換profileです。');
                return;
              }
              const profile = selected ?? null;
              setFields({
                ...fields,
                formatProfile: profile,
                territory: profile ? sqlLocaleProfileTerritory(profile) : null,
              });
              setConfirmed(false);
              setSaved(false);
            }}
          >
            <option value="">未設定（地域依存の日時・case変換はD15で拒否）</option>
            <option value="java8-en-US-long-utc-v1">Java8 en_US / LONG / Gregorian / UTC</option>
            <option value="java8-ja-JP-long-utc-v1">Java8 ja_JP / LONG / Gregorian / UTC</option>
          </select>
        </label>
        {fields.formatProfile ? (
          <p aria-label="SQL profileの書式例">
            territory: {fields.territory} / 日時:{' '}
            {formatSqlLocaleTemporal('TIMESTAMP', '2000-02-29 13:02:03', fields.formatProfile)} /
            LOWER例: {sqlLocaleCase('ΟΣ İ', false, fields.formatProfile)}
          </p>
        ) : (
          <p>
            日時・case
            profileは未設定です。地域依存のDATE/TIME/TIMESTAMPとUPPER/LOWERはD15として拒否します。
          </p>
        )}
        <p>
          en_USのLONG日付は「February 29,
          2000」、ja_JPは「2000/02/29」。LONG時刻には秒とzoneが必要です。以後のDEFAULT・固定条件・参照・Evaluator条件で同じprofileを使い、既存データは書き換えません。
        </p>
        <label>
          <input
            type="checkbox"
            checked={confirmed}
            onChange={(event) => setConfirmed(event.target.checked)}
          />
          SQL接続identityの値と以後の評価への影響を確認した
        </label>
        <button
          type="button"
          disabled={!confirmed || !fields.connectionUser || !fields.currentSchema}
          onClick={() => void save()}
        >
          SQL接続identityを保存
        </button>
        <button
          type="button"
          disabled={!confirmed || !state?.context}
          onClick={() => void save(true)}
        >
          SQL接続identityを未設定に戻す
        </button>
      </fieldset>
      <button type="button" disabled={busy} onClick={() => void load()}>
        SQL互換contextを再読込
      </button>
      {saved && (
        <p role="status">SQL接続identityを保存しました。実行画面の読取を更新してください。</p>
      )}
    </details>
  );
}
