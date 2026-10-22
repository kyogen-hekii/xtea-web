import { useEffect, useState } from 'react';
import { relatedDesigns, type ApplicationDefinition, type ModelDocument } from '@xtea/model';
import {
  loadPreferences,
  parsePreferences,
  importPropertyPreferences,
  preferenceDefaults,
  preferenceError,
  preferenceStorageKey,
  type EditorPreferences,
} from './editor-preferences';
import './editor-launch.css';

export function EditorPreferencesPanel() {
  const [settings, setSettings] = useState<EditorPreferences>({ ...preferenceDefaults });
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    try {
      setSettings(loadPreferences(localStorage));
    } catch {
      setError('保存設定を読み込めません。保存し直すまで既存値は置換しません。');
    }
  }, []);
  const apply = (value: EditorPreferences) => {
    for (const [key, text] of Object.entries(preferenceDefaults))
      document.documentElement.style.setProperty('--editor-' + key, value[key] || text);
  };
  useEffect(() => {
    try {
      apply(loadPreferences(localStorage));
    } catch {
      /* reported by the load above */
    }
  }, []);
  return (
    <details className="field-definition">
      <summary>Editor表示設定</summary>
      <p>
        このブラウザに保存します（プロジェクトの定義・実行版とは別）。フォントは端末にあるものを使います。
      </p>
      {Object.entries(preferenceDefaults).map(([key]) => (
        <label key={key}>
          {key}
          <input
            aria-label={key}
            value={settings[key] ?? ''}
            onChange={(event) => {
              setSettings({ ...settings, [key]: event.target.value });
              setMessage('');
            }}
          />
        </label>
      ))}
      <p>
        BackupFolder:
        任意の端末フォルダへの書込は未対応。適用前バックアップはプロジェクト内に作成します。設定を取り込んだ場合もパスは実行しません。
      </p>
      <p>
        旧Java
        VM・外部プロセス起動・認証引数はWeb未対応。メニューのプリロードはWeb定義の事前準備に対応し、業務処理は実行しません。システム属性の値はEditorで保持・編集できますが、保存だけでは実行されません。
      </p>
      {!!Object.keys(settings).filter((key) => !Object.hasOwn(preferenceDefaults, key)).length && (
        <p>
          保持中の未対応表示設定:{' '}
          {Object.keys(settings)
            .filter((key) => !Object.hasOwn(preferenceDefaults, key))
            .join(', ')}
        </p>
      )}
      <label className="text-button file-label">
        表示設定をインポート（JSON / properties）
        <input
          type="file"
          accept=".properties,.json,application/json"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file && file.size > 200_000) {
              setError('表示設定は200KB以内で選んでください。');
              return;
            }
            if (file)
              void (
                file.name.toLowerCase().endsWith('.properties')
                  ? file
                      .arrayBuffer()
                      .then((buffer) =>
                        Array.from(new Uint8Array(buffer), (byte) =>
                          String.fromCharCode(byte),
                        ).join(''),
                      )
                  : file.text()
              )
                .then((text) => {
                  setSettings(
                    file.name.toLowerCase().endsWith('.properties')
                      ? importPropertyPreferences(text)
                      : parsePreferences(text),
                  );
                  setMessage('読み込みました。保存して反映してください。');
                })
                .catch((error) => setError(String(error)));
            event.target.value = '';
          }}
        />
      </label>
      <button
        className="button secondary"
        onClick={() => {
          const problem = preferenceError(settings);
          if (problem) {
            setError(problem);
            return;
          }
          try {
            localStorage.setItem(preferenceStorageKey, JSON.stringify(settings));
            apply(settings);
            setError('');
            setMessage('表示設定を保存しました。');
          } catch {
            setError('表示設定を保存できません。ブラウザの保存領域を確認してください。');
          }
        }}
      >
        表示設定を保存
      </button>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
    </details>
  );
}

export function RelatedDesignPanel({
  definition,
  runtimeDocumentId,
  busy,
  onChange,
  onOpen,
}: {
  definition: ApplicationDefinition;
  runtimeDocumentId: string;
  busy: boolean;
  onChange: (definition: ApplicationDefinition) => void;
  onOpen: (document: ModelDocument) => void;
}) {
  const [runtimeId, setRuntimeId] = useState('');
  const [designDocument, setDesignDocument] = useState('');
  const [designId, setDesignId] = useState('');
  const runtime = definition.documents.find(
    (doc) => doc.id === runtimeDocumentId && doc.kind === 'runtime',
  );
  const design = definition.documents.find(
    (doc) => doc.id === designDocument && doc.kind === 'design',
  );
  const candidates = relatedDesigns(definition, runtimeDocumentId);
  return (
    <details className="field-definition">
      <summary>関連Modeler設計</summary>
      <p>
        名前では照合しません。文書ID・テーブルIDの対応を確認してから開きます。対応の編集は下書きです。保存するまで永続化されません。
      </p>
      {!runtime && <p role="status">実行文書が下書きにありません。関連設計を特定できません。</p>}
      {!candidates.length && <p role="status">確認済みの対応がありません。</p>}
      <ul>
        {candidates.map(({ index, mapping, design, status }) => (
          <li key={index}>
            <code>
              {mapping.runtimeDocument} / {mapping.runtimeId} → {mapping.designDocument} /{' '}
              {mapping.designId}
            </code>
            {' — '}
            {design?.name ?? '文書なし'} /{' '}
            {status === 'missing'
              ? '対応先なし・不正な対応'
              : status === 'unconfirmed'
                ? '未確認候補'
                : '確認済み'}{' '}
            {status === 'unconfirmed' && (
              <button
                disabled={busy}
                onClick={() =>
                  onChange({
                    ...definition,
                    mappings: definition.mappings.map((item, i) =>
                      i === index ? { ...item, confirmed: true } : item,
                    ),
                  })
                }
              >
                この対応を確認
              </button>
            )}
            <button
              disabled={busy || status !== 'confirmed'}
              onClick={() => {
                if (status === 'confirmed' && design) onOpen(design);
              }}
            >
              この設計を開く
            </button>
          </li>
        ))}
      </ul>
      {runtime && (
        <fieldset disabled={busy}>
          <legend>ID対応を追加・確認</legend>
          <label>
            実行テーブル
            <select
              aria-label="関連する実行テーブル"
              value={runtimeId}
              onChange={(e) => setRuntimeId(e.target.value)}
            >
              <option value="">選択してください</option>
              {runtime.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.id} / {table.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            設計文書
            <select
              aria-label="関連する設計文書"
              value={designDocument}
              onChange={(e) => {
                setDesignDocument(e.target.value);
                setDesignId('');
              }}
            >
              <option value="">選択してください</option>
              {definition.documents
                .filter((doc) => doc.kind === 'design')
                .map((doc) => (
                  <option key={doc.id} value={doc.id}>
                    {doc.id} / {doc.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            設計テーブル
            <select
              aria-label="関連する設計テーブル"
              value={designId}
              onChange={(e) => setDesignId(e.target.value)}
            >
              <option value="">選択してください</option>
              {design?.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.id} / {table.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={
              !runtime.tables.some((table) => table.id === runtimeId) ||
              !design?.tables.some((table) => table.id === designId)
            }
            onClick={() => {
              if (
                !design ||
                !runtime.tables.some((table) => table.id === runtimeId) ||
                !design.tables.some((table) => table.id === designId)
              )
                return;
              onChange({
                ...definition,
                mappings: [
                  ...definition.mappings,
                  {
                    runtimeDocument: runtime.id,
                    runtimeId,
                    designDocument: design.id,
                    designId,
                    confirmed: true,
                  },
                ],
              });
            }}
          >
            選択したID対応を確認して追加
          </button>
        </fieldset>
      )}
    </details>
  );
}
