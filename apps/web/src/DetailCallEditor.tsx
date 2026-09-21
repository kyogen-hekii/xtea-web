import { useEffect, useState } from 'react';
import { detailCallAttributes, detailCallEdit, detailCallWarnings } from './detail-call';
import type { DetailCallEdit } from './detail-call';
import type { ModelDetail, ModelDocument, ModelFunction } from '@xtea/model';

/** 監視する属性のシグネチャ。この値が自分の最後の書込みと一致しないとき、
 * 同じ論理対象に対する外部変更として保存値を読み直す。論理対象そのものの置換は
 * DefinitionEditorのkey（外部世代＋文書＋機能＋明細＋テーブル）で再マウントする。 */
const attrSignature = (detail: ModelDetail, attributes?: ModelDetail['attributes']) => {
  const source = attributes ?? detail.attributes;
  return JSON.stringify([
    detail.id,
    source.DetailFunction ?? '',
    source.ParmType ?? '',
    source.ParmAdditional ?? '',
  ]);
};

/**
 * XF300 明細行の選択時の動作（原典 Function300.HTML 明細タブのスコープ）。
 * 機能を起動（機能ID＋交換値KEYS/COLUMNS＋追加パラメータ）／起動元に返す／行を選択できない(NONE)。
 * XF310の明細は実行・原典Editorともに行呼出を持たないため、既存のselectをそのまま使う。
 *
 * 編集中の値（空の機能IDなど）はこのコンポーネントのローカル状態として扱い、
 * 永続属性への書込みは detailCallAttributes の元の正規化規則（空/＊NONE→NONE）に従う。
 * 保存済み属性が自分の最後の書込みと一致しないときは外部変更として読み直す。
 */
export function DetailCallEditor({
  document,
  fn,
  detail,
  onChange,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  detail: ModelDetail;
  onChange: (detail: ModelDetail) => void;
}) {
  const [edit, setEdit] = useState<DetailCallEdit>(() => detailCallEdit(detail));
  const [echo, setEcho] = useState(() => attrSignature(detail));
  useEffect(() => {
    const current = attrSignature(detail);
    if (current !== echo) {
      setEcho(current);
      setEdit(detailCallEdit(detail));
    }
  }, [detail, echo]);
  const apply = (next: DetailCallEdit) => {
    const attributes = detailCallAttributes(detail, next);
    setEcho(attrSignature(detail, attributes));
    setEdit(next);
    onChange({ ...detail, attributes });
  };
  const warnings = detailCallWarnings(document, detail, edit);
  // 実行（headerRowCall）と同じく、カンマ付きの指定は最初のIDが呼出先になる。
  const effectiveTarget = edit.functionId.split(',')[0] ?? '';
  const known = document.functions.some((item) => item.id === effectiveTarget);
  return (
    <fieldset className="detail-call-editor" aria-label="明細行の選択時の動作">
      <legend>明細行の選択時</legend>
      <div className="detail-call-modes" role="radiogroup" aria-label="明細選択時の動作">
        <label className="check-label">
          <input
            type="radio"
            name={'detail-call-' + detail.id}
            checked={edit.mode === 'call'}
            onChange={() => apply({ ...edit, mode: 'call' })}
          />
          機能を起動
        </label>
        <label className="check-label">
          <input
            type="radio"
            name={'detail-call-' + detail.id}
            checked={edit.mode === 'return'}
            onChange={() => apply({ ...edit, mode: 'return' })}
          />
          起動元に返す
        </label>
        <label className="check-label">
          <input
            type="radio"
            name={'detail-call-' + detail.id}
            checked={edit.mode === 'none'}
            onChange={() => apply({ ...edit, mode: 'none' })}
          />
          行を選択できない（NONE）
        </label>
      </div>
      <div className="two-inputs">
        <label>
          明細から開く機能ID
          <input
            aria-label="明細から開く機能ID"
            list="detail-call-functions"
            placeholder="NONE または *NONE で選択禁止"
            value={edit.functionId}
            disabled={edit.mode !== 'call'}
            onChange={(event) => apply({ ...edit, functionId: event.target.value })}
          />
          <small className="muted">
            {edit.mode === 'call' && edit.functionId && !known
              ? '存在しない機能IDも指定できますが、実行時にエラーになります。'
              : '交換値の型に従って、行のキーまたは全カラムを引数で渡します。'}
          </small>
        </label>
        <div role="radiogroup" aria-label="交換値">
          交換値
          <label className="check-label">
            <input
              type="radio"
              name={'detail-parm-type-' + detail.id}
              checked={edit.parmType === 'keys'}
              disabled={edit.mode !== 'call'}
              onChange={() => apply({ ...edit, parmType: 'keys' })}
            />
            KEYS（主キー）
          </label>
          <label className="check-label">
            <input
              type="radio"
              name={'detail-parm-type-' + detail.id}
              checked={edit.parmType === 'columns'}
              disabled={edit.mode !== 'call'}
              onChange={() => apply({ ...edit, parmType: 'columns' })}
            />
            COLUMNS（全カラム）
          </label>
        </div>
      </div>
      <label>
        追加の固定パラメータ
        <input
          aria-label="追加の固定パラメータ"
          placeholder="INSTANCE_MODE:INQ;FROM:EDITOR"
          value={edit.additional}
          disabled={edit.mode !== 'call'}
          onChange={(event) => apply({ ...edit, additional: event.target.value })}
        />
        <small className="muted">名前:値 を ; で区切って指定します。*NONE で空に戻します。</small>
      </label>
      {edit.parmType === 'other' && (
        <p className="muted" role="note">
          保持している交換値: <code>{edit.parmTypeRaw}</code>
        </p>
      )}
      {warnings.map((warning) => (
        <p key={warning} className="muted" role="note">
          ⚠ {warning}
        </p>
      ))}
      <datalist id="detail-call-functions">
        {document.functions
          .filter((item) => item.id !== fn.id)
          .map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
      </datalist>
    </fieldset>
  );
}
