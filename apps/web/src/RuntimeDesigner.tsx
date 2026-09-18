import { useEffect, useState } from 'react';
import { runtimeLayoutSchema, type RuntimeLayout, type RuntimeRecord } from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Notice } from './components';
import { RuntimeTable } from './RuntimeTable';

const endpoint = api.api.projects[':id'].runtime;
export function RuntimeDesigner({ id, onSaved }: { id: string; onSaved: () => void }) {
  const [draft, setDraft] = useState<RuntimeLayout>();
  const [saved, setSaved] = useState<RuntimeLayout>();
  const [defaults, setDefaults] = useState<RuntimeLayout>();
  const [records, setRecords] = useState<RuntimeRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState('');
  const [previewError, setPreviewError] = useState('');
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [notice, setNotice] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    void endpoint.layout
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) {
          setDraft(data.layout);
          setSaved(data.layout);
          setDefaults(data.defaults);
          setError('');
        }
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id, reload]);
  useEffect(() => {
    if (!draft) return;
    let active = true;
    setPreviewBusy(true);
    const timer = setTimeout(() => {
      const parsed = runtimeLayoutSchema.safeParse(draft);
      if (!parsed.success || !draft.columns.some((column) => column.visible)) {
        setPreviewError('画面名・見出しを入力し、表示項目を1つ以上選んでください。');
        setPreviewBusy(false);
        return;
      }
      void endpoint.preview
        .$post({ param: { id }, json: parsed.data })
        .then(readResponse)
        .then((data) => {
          if (active) {
            setRecords(data.records);
            setTotal(data.total);
            setPreviewError('');
            setPreviewBusy(false);
          }
        })
        .catch((error) => {
          if (active) {
            setPreviewError(errorMessage(error));
            setPreviewBusy(false);
          }
        });
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, draft]);
  const dirty = !!draft && JSON.stringify(draft) !== JSON.stringify(saved);
  useEffect(() => {
    if (!dirty) return;
    const unload = (event: BeforeUnloadEvent) => event.preventDefault();
    const navigate = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest('a[href^="#/projects/"]');
      if (
        anchor &&
        !window.confirm('画面設定の変更はまだ保存されていません。変更を破棄して移動しますか？')
      )
        event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', navigate);
    return () => {
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', navigate);
    };
  }, [dirty]);
  function update(next: RuntimeLayout) {
    setDraft(next);
    setNotice('');
  }
  function move(source: string, delta: number) {
    if (!draft) return;
    const columns = [...draft.columns],
      index = columns.findIndex((column) => column.source === source);
    if (index + delta < 0 || index + delta >= columns.length) return;
    [columns[index], columns[index + delta]] = [columns[index + delta]!, columns[index]!];
    update({ ...draft, columns });
  }
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError('');
    try {
      const { layout } = await readResponse(
        await endpoint.layout.$put({ param: { id }, json: draft }),
      );
      setDraft(layout);
      setSaved(layout);
      setNotice('画面を保存しました。業務画面に反映されています。');
      onSaved();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (!draft || !defaults) return error ? <Notice>{error}</Notice> : <Loading />;
  const valid =
    runtimeLayoutSchema.safeParse(draft).success && draft.columns.some((column) => column.visible);
  return (
    <section className="screen-designer" aria-label="画面デザイナー">
      <div className="designer-heading">
        <div>
          <p className="eyebrow">SCREEN DESIGNER</p>
          <h2>使いやすい一覧に整える</h2>
          <p>見出しや表示順を変えて、プレビューで確かめましょう。</p>
        </div>
        <div className="designer-save">
          <span className={dirty ? 'unsaved-badge' : 'saved-badge'}>
            {dirty ? '未保存の変更' : '保存済み'}
          </span>
          <button
            className="button primary"
            disabled={busy || !dirty || !valid}
            onClick={() => {
              void save();
            }}
          >
            <Icon name="check" />
            {busy ? '保存しています…' : '画面を保存'}
          </button>
        </div>
      </div>
      {notice && (
        <div className="success-notice" role="status">
          <Icon name="check" />
          {notice}
          <a href={`#/projects/${id}`}>
            業務画面を見る
            <Icon name="arrow" size={15} />
          </a>
        </div>
      )}
      {error && (
        <Notice>
          {error}
          {error.includes('別の画面') && (
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => setReload((value) => value + 1)}
            >
              変更を破棄して最新設定を読み直す
            </button>
          )}
        </Notice>
      )}
      <div className="designer-grid">
        <fieldset disabled={busy} className="designer-controls">
          <section>
            <div className="designer-section-title">
              <span>01</span>
              <h3>画面の名前</h3>
            </div>
            <label>
              画面名
              <input
                value={draft.title}
                maxLength={80}
                onChange={(event) => update({ ...draft, title: event.target.value })}
              />
            </label>
          </section>
          <section>
            <div className="designer-section-title">
              <span>02</span>
              <h3>一覧に表示する項目</h3>
            </div>
            <p className="designer-hint">チェックで表示、矢印で順番を変更できます。</p>
            <div className="column-settings">
              {draft.columns.map((column, index) => (
                <div
                  className={'column-setting ' + (column.visible ? '' : 'hidden-column')}
                  key={column.source}
                >
                  <input
                    type="checkbox"
                    aria-label={column.source + ' を表示'}
                    checked={column.visible}
                    onChange={(event) =>
                      update({
                        ...draft,
                        columns: draft.columns.map((item) =>
                          item.source === column.source
                            ? { ...item, visible: event.target.checked }
                            : item,
                        ),
                      })
                    }
                  />
                  <div>
                    <input
                      aria-label={column.source + ' の見出し'}
                      value={column.caption}
                      maxLength={60}
                      onChange={(event) =>
                        update({
                          ...draft,
                          columns: draft.columns.map((item) =>
                            item.source === column.source
                              ? { ...item, caption: event.target.value }
                              : item,
                          ),
                        })
                      }
                    />
                    <small>
                      {defaults.columns.find((item) => item.source === column.source)?.caption}
                    </small>
                  </div>
                  <div className="column-move">
                    <button
                      type="button"
                      aria-label={column.source + ' を上へ'}
                      disabled={index === 0}
                      onClick={() => move(column.source, -1)}
                    >
                      <Icon name="up" size={13} />
                    </button>
                    <button
                      type="button"
                      aria-label={column.source + ' を下へ'}
                      disabled={index === draft.columns.length - 1}
                      onClick={() => move(column.source, 1)}
                    >
                      <Icon name="down" size={13} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
          <section>
            <div className="designer-section-title">
              <span>03</span>
              <h3>最初の並び順</h3>
            </div>
            <div className="sort-settings">
              <label>
                並べる項目
                <select
                  aria-label="並べる項目"
                  value={draft.sort.source}
                  onChange={(event) =>
                    update({ ...draft, sort: { ...draft.sort, source: event.target.value } })
                  }
                >
                  {draft.columns.map((column) => (
                    <option key={column.source} value={column.source}>
                      {column.caption || column.source}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                順序
                <select
                  aria-label="順序"
                  value={draft.sort.direction}
                  onChange={(event) =>
                    update({
                      ...draft,
                      sort: { ...draft.sort, direction: event.target.value as 'asc' | 'desc' },
                    })
                  }
                >
                  <option value="asc">昇順</option>
                  <option value="desc">降順</option>
                </select>
              </label>
            </div>
          </section>
          <div className="designer-reset">
            <button
              className="text-link"
              onClick={() => update({ ...defaults, revision: draft.revision })}
            >
              元の定義の表示に戻す
            </button>
            <span>保存すると反映されます</span>
          </div>
        </fieldset>
        <div className="designer-preview">
          <div className="preview-toolbar">
            <span>
              <span className="preview-dot" />
              ライブプレビュー
            </span>
            <div className="preview-devices">
              <button
                aria-label="PC幅でプレビュー"
                aria-pressed={!mobile}
                onClick={() => setMobile(false)}
              >
                <Icon name="monitor" size={17} />
              </button>
              <button
                aria-label="スマホ幅でプレビュー"
                aria-pressed={mobile}
                onClick={() => setMobile(true)}
              >
                <Icon name="phone" size={17} />
              </button>
            </div>
          </div>
          <div className={'preview-canvas ' + (mobile ? 'mobile-preview' : '')}>
            <div className="preview-window">
              <div className="preview-window-bar">
                <span />
                <span />
                <span />
                <small>業務を使う</small>
              </div>
              <div className="preview-content">
                <div className="preview-title">
                  <div>
                    <span className="eyebrow">ORGANIZATION</span>
                    <h3>{draft.title || '画面名'}</h3>
                  </div>
                  <span className="preview-add">
                    <Icon name="plus" size={13} />
                    部門を追加
                  </span>
                </div>
                <div className="preview-data">
                  <div className="preview-search">
                    <Icon name="search" size={14} />
                    <span>部門名で検索…</span>
                  </div>
                  {previewError ? (
                    <Notice>{previewError}</Notice>
                  ) : (
                    <RuntimeTable columns={draft.columns} records={records} sort={draft.sort} />
                  )}
                </div>
                <div className="preview-footer">
                  {previewBusy
                    ? 'プレビューを更新しています…'
                    : `実データ ${total}件のうち先頭${records.length}件を表示`}
                </div>
              </div>
            </div>
          </div>
          <div className="preview-explanation">
            <Icon name="leaf" size={18} />
            <p>
              保存すると「業務を使う」の一覧に反映されます。データの内容はそのままに、表示だけを変えられます。
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
