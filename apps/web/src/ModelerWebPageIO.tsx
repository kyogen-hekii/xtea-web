import { useEffect, useState } from 'react';
import {
  copyWebPage,
  deleteWebField,
  deleteWebPage,
  moveWebField,
  saveWebField,
  saveWebPage,
  webFields,
  webFieldTypes,
  webPages,
  type ModelDocument,
  type WebFieldValues,
  type WebPageValues,
} from '@xtea/model';
import { importProjectContent, previewProjectHtml, type ContentPreview } from './project-content';
import { ModelerHtmlPrint } from './ModelerHtmlPrint';
import './modeler-webpage-io.css';

const blankPage = (): WebPageValues => ({
  ID: '',
  Name: '',
  SortKey: '',
  Descriptions: '',
  FileName: '',
});
const blankField = (): WebFieldValues => ({
  Name: '',
  Label: '',
  IOType: 'INPUT',
  Descriptions: '',
  SortKey: '',
});
export function ModelerWebPageIO({
  document,
  index,
  projectId,
  busy,
  onChange,
}: {
  document: ModelDocument;
  index: number;
  projectId: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [selected, select] = useState('');
  const [draft, setDraft] = useState<WebPageValues>();
  const [fieldId, setFieldId] = useState('');
  const [field, setField] = useState<WebFieldValues>();
  const [copyId, setCopyId] = useState('');
  const [assetPath, setAssetPath] = useState('');
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<ContentPreview>();
  const [revision, reload] = useState(0);
  const [error, setError] = useState('');
  const pages = webPages(document, index);
  const fields = selected ? webFields(document, selected) : [];
  useEffect(() => {
    let active = true;
    setPreview(undefined);
    if (draft?.FileName)
      previewProjectHtml(projectId, draft.FileName)
        .then((result) => {
          if (active) setPreview(result);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [projectId, draft?.FileName, revision]);
  const run = (fn: () => ModelDocument): boolean => {
    if (busy) return false;
    try {
      onChange(fn());
      setError('');
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const choose = (id: string) => {
    select(id);
    const item = pages.find((p) => p.id === id);
    setDraft(
      item
        ? {
            ID: item.attributes.ID ?? '',
            Name: item.attributes.Name ?? '',
            SortKey: item.attributes.SortKey ?? '',
            Descriptions: item.attributes.Descriptions ?? '',
            FileName: item.attributes.FileName ?? '',
          }
        : undefined,
    );
    setField(undefined);
    setFieldId('');
    setError('');
    reload((n) => n + 1);
  };
  const chooseField = (id: string) => {
    setFieldId(id);
    const item = fields.find((f) => f.id === id);
    setField(
      item
        ? {
            Name: item.attributes.Name ?? '',
            Label: item.attributes.Label ?? '',
            IOType: item.attributes.IOType ?? '',
            Descriptions: item.attributes.Descriptions ?? '',
            SortKey: item.attributes.SortKey ?? '',
          }
        : blankField(),
    );
  };
  return (
    <section className="system-editor webpage-editor" aria-label="Webページ入出力">
      <h3>Webページ入出力</h3>
      <label>
        ページ
        <select
          aria-label="Webページを選択"
          value={selected}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">ページを選択</option>
          {pages.map((p) => (
            <option key={p.id} value={p.id}>
              {p.attributes.ID || 'IDなし'} — {p.attributes.Name}
            </option>
          ))}
        </select>
      </label>
      <button
        className="button secondary"
        disabled={busy}
        onClick={() => {
          select('');
          setDraft(blankPage());
          setField(undefined);
        }}
      >
        Webページを追加
      </button>
      {draft && (
        <div className="system-editor">
          {(
            [
              ['ID', 'Webページ ID'],
              ['Name', 'Webページ名'],
              ['SortKey', 'Webページ一覧順'],
              ['FileName', 'Webページ ファイル名'],
            ] as const
          ).map(([key, label]) => (
            <label key={key}>
              {label}
              <input
                aria-label={label}
                value={draft[key]}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
              />
            </label>
          ))}
          <label>
            説明
            <textarea
              aria-label="Webページの説明"
              value={draft.Descriptions}
              disabled={busy}
              onChange={(e) => setDraft({ ...draft, Descriptions: e.target.value })}
            />
          </label>
          <button
            className="button primary"
            disabled={busy}
            onClick={() => {
              if (run(() => saveWebPage(document, index, draft, selected || undefined))) {
                if (!selected) setDraft(undefined);
                reload((n) => n + 1);
              }
            }}
          >
            Webページを保存
          </button>
          {selected && (
            <>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  if (run(() => deleteWebPage(document, index, selected))) choose('');
                }}
              >
                Webページを削除
              </button>
              <label>
                コピー先ID
                <input
                  aria-label="Webページのコピー先ID"
                  value={copyId}
                  onChange={(e) => setCopyId(e.target.value)}
                />
              </label>
              <button
                className="button secondary"
                disabled={busy || !copyId}
                onClick={() => {
                  if (run(() => copyWebPage(document, index, selected, copyId))) setCopyId('');
                }}
              >
                Webページをコピー
              </button>
            </>
          )}
          <h4>プロジェクトのコンテンツ</h4>
          <p className="muted">
            HTMLと関連画像/CSSを明示的に関連付けます。パスは定義ファイルからの相対パスです。
          </p>
          <label>
            相対パス
            <input
              aria-label="コンテンツ相対パス"
              value={assetPath}
              onChange={(e) => setAssetPath(e.target.value)}
              placeholder="pages/example.html"
            />
          </label>
          <label>
            ファイル
            <input
              aria-label="コンテンツファイル"
              type="file"
              accept=".html,.htm,.css,.png,.jpg,.jpeg,.gif,.webp"
              onChange={(e) => setFile(e.target.files?.[0])}
            />
          </label>
          <button
            className="button secondary"
            disabled={busy || !file || !assetPath}
            onClick={async () => {
              try {
                await importProjectContent(projectId, assetPath, file!);
                setError('');
                reload((n) => n + 1);
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            コンテンツを関連付け
          </button>
          <button className="button secondary" onClick={() => reload((n) => n + 1)}>
            プレビューを再読込
          </button>
          {draft.FileName && <ModelerHtmlPrint preview={preview} file={draft.FileName} />}
          {preview?.errors.map((message, i) => (
            <small role="status" key={i}>
              {message}
            </small>
          ))}
          {preview?.reference.status === 'asset' && preview.html && (
            <iframe
              title="Webページ読取専用プレビュー"
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={preview.html}
              style={{ width: '100%', minHeight: 260, border: '1px solid #999' }}
            />
          )}
          {preview?.reference.status === 'external' && (
            <iframe
              key={`${preview.reference.url}:${revision}`}
              title="外部Webページ読取専用プレビュー"
              sandbox=""
              referrerPolicy="no-referrer"
              src={preview.reference.url}
              style={{ width: '100%', minHeight: 260, border: '1px solid #999' }}
            />
          )}
          {selected && (
            <>
              <h4>項目一覧</h4>
              <ul aria-label="Webページ項目一覧">
                {fields.map((f, i) => (
                  <li key={f.id}>
                    <button className="button secondary small" onClick={() => chooseField(f.id)}>
                      {f.attributes.SortKey || '(順なし)'} {f.attributes.Label} {f.attributes.Name}{' '}
                      {f.attributes.IOType &&
                      !webFieldTypes.includes(f.attributes.IOType as (typeof webFieldTypes)[number])
                        ? `不明: ${f.attributes.IOType}`
                        : f.attributes.IOType}
                    </button>
                    <button
                      aria-label={`Web項目 ${i + 1} を上へ`}
                      disabled={busy || !i}
                      onClick={() => run(() => moveWebField(document, index, selected, f.id, -1))}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={`Web項目 ${i + 1} を下へ`}
                      disabled={busy || i === fields.length - 1}
                      onClick={() => run(() => moveWebField(document, index, selected, f.id, 1))}
                    >
                      ↓
                    </button>
                    <button
                      aria-label={`Web項目 ${i + 1} を削除`}
                      disabled={busy}
                      onClick={() => {
                        if (run(() => deleteWebField(document, index, selected, f.id))) {
                          setField(undefined);
                          setFieldId('');
                        }
                      }}
                    >
                      削除
                    </button>
                  </li>
                ))}
              </ul>
              <button
                className="button secondary"
                onClick={() => {
                  setFieldId('');
                  setField(blankField());
                }}
              >
                Web項目を追加
              </button>
              {field && (
                <div className="system-editor">
                  {(
                    [
                      ['Name', 'Web項目名'],
                      ['Label', 'Web項目ラベル'],
                      ['SortKey', 'Web項目一覧順'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key}>
                      {label}
                      <input
                        aria-label={label}
                        value={field[key]}
                        onChange={(e) => setField({ ...field, [key]: e.target.value })}
                      />
                    </label>
                  ))}
                  <label>
                    項目タイプ
                    <select
                      aria-label="Web項目タイプ"
                      value={field.IOType}
                      onChange={(e) => setField({ ...field, IOType: e.target.value })}
                    >
                      {field.IOType &&
                        !webFieldTypes.includes(field.IOType as (typeof webFieldTypes)[number]) && (
                          <option value={field.IOType}>不明: {field.IOType}</option>
                        )}
                      {webFieldTypes.map((type) => (
                        <option key={type} value={type}>
                          {type}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    説明
                    <textarea
                      aria-label="Web項目の説明"
                      value={field.Descriptions}
                      onChange={(e) => setField({ ...field, Descriptions: e.target.value })}
                    />
                  </label>
                  <button
                    className="button primary"
                    disabled={busy}
                    onClick={() => {
                      if (
                        run(() =>
                          saveWebField(document, index, selected, field, fieldId || undefined),
                        )
                      ) {
                        setField(undefined);
                        setFieldId('');
                      }
                    }}
                  >
                    Web項目を保存
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
