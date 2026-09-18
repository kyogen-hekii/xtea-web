import { useState, type FormEvent } from 'react';
import { LEGACY_FILE_LIMIT } from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Modal, Notice } from './components';

export function encodeFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('ファイルを読み取れません。選び直してください。'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });
}

export function ImportProject({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function selectFiles(list: FileList | null) {
    const next = Array.from(list ?? []);
    setError('');
    setFiles(next);
    if (!name && next[0]) setName(next[0].name.replace(/\.(xead|xeaf)$/i, ''));
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    setError('');
    if (files.length < 1 || files.length > 2) {
      setError('基本設計と実行仕様を、1つずつ最大2ファイル選んでください。');
      return;
    }
    if (files.some((file) => file.size > LEGACY_FILE_LIMIT)) {
      setError('各ファイルは5MB以内で選んでください。');
      return;
    }
    setBusy(true);
    try {
      const encoded = await Promise.all(
        files.map(async (file) => ({ name: file.name, base64: await encodeFile(file) })),
      );
      const { project } = await readResponse(
        await api.api.imports.$post({ json: { name, files: encoded } }),
      );
      window.location.hash = '/projects/' + project.id;
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="旧X-TEAの定義を取り込む" onClose={onClose} busy={busy}>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="form-intro">
          テーブルや画面の定義を、新しいプロジェクトで確認できます。元のファイルはそのまま保持します。
        </p>
        {error && <Notice>{error}</Notice>}
        <fieldset disabled={busy} className="form-fields">
          <label className="file-picker">
            <Icon name="folder" size={26} />
            <strong>定義ファイルを選択</strong>
            <span>.xead（基本設計） / .xeaf（実行仕様）</span>
            <input
              type="file"
              accept=".xead,.xeaf"
              multiple
              aria-label="取り込む定義ファイル"
              onChange={(event) => selectFiles(event.target.files)}
            />
          </label>
          <p className="muted import-help">どちらか一方でも取り込めます。各1ファイル・5MBまで。</p>
          {files.length > 0 && (
            <ul className="selected-files">
              {files.map((file, index) => (
                <li key={index}>
                  <Icon name="code" size={16} />
                  <span>{file.name}</span>
                  <small>{(file.size / 1024).toFixed(0)} KB</small>
                </li>
              ))}
            </ul>
          )}
          <label>
            プロジェクト名 <span className="required">必須</span>
            <input
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例：受注生産の定義"
            />
          </label>
        </fieldset>
        <div className="import-explanation">
          <strong>今回できること</strong>
          <p>
            定義の閲覧・検索・関連先の確認。取り込み後、「業務データ」から部門・従業員の移行用JSONを読み込めます。
          </p>
        </div>
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button className="button primary" disabled={busy || !files.length || !name.trim()}>
            {busy ? '取り込んでいます…' : '取り込む'}
            <Icon name="arrow" />
          </button>
        </div>
      </form>
    </Modal>
  );
}
