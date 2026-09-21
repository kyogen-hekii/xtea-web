import type { ModelDetail, ModelDocument } from '@xtea/model';

/**
 * 編集モデル for the XF300 detail row call attributes (明細選択時).
 *
 * Original scope (Function300.HTML 明細タブ, XF300.java L945-955/L3467-3580,
 * XeadEditor Editor.java L24490-24542):
 * - DetailFunction: 起動する機能ID / ''(起動元に返す) / NONE(行選択を無効化)。
 *   The original editor writes NONE when the typed ID is empty or *NONE.
 * - ParmType: KEYS(既定・空も含む) / COLUMNS。他の値は未対応指定として保持する。
 * - ParmAdditional: 追加の固定パラメータ。name:value を ; で区切る。*NONE は空扱い。
 * The stored attribute values are authoritative; unknown values must survive
 * editing without being silently rewritten.
 */
export type DetailCallMode = 'call' | 'return' | 'none';
export type DetailCallParmType = 'keys' | 'columns' | 'other';

export type DetailCallEdit = {
  mode: DetailCallMode;
  /** Raw DetailFunction target while 機能を起動. May be an ID missing from the document. */
  functionId: string;
  parmType: DetailCallParmType;
  /** Stored ParmType when it is not KEYS/KEYS既定/COLUMNS; preserved verbatim. */
  parmTypeRaw: string;
  /** Stored ParmAdditional text, shown as typed. */
  additional: string;
};

/** Original write rule (Editor.java L24491-24494, L24542-24546): an empty or *NONE
 * value is stored as NONE/empty, compared without trimming like jTextField text. */
export function isNoneToken(value: string): boolean {
  return value === '' || value.toUpperCase() === '*NONE';
}

export function detailCallEdit(detail: ModelDetail): DetailCallEdit {
  const target = String(detail.attributes.DetailFunction ?? '');
  const parmType = String(detail.attributes.ParmType ?? '');
  const mode: DetailCallMode = target === '' ? 'return' : target === 'NONE' ? 'none' : 'call';
  return {
    mode,
    functionId: mode === 'call' ? target : '',
    parmType:
      parmType === 'COLUMNS'
        ? 'columns'
        : parmType === 'KEYS' || parmType === ''
          ? 'keys'
          : 'other',
    parmTypeRaw: parmType,
    additional: String(detail.attributes.ParmAdditional ?? ''),
  };
}

/** Rebuild the 明細選択時 attributes; every other stored attribute is kept untouched. */
export function detailCallAttributes(
  detail: ModelDetail,
  edit: DetailCallEdit,
): ModelDetail['attributes'] {
  const attributes = { ...detail.attributes };
  if (edit.mode === 'call')
    attributes.DetailFunction = isNoneToken(edit.functionId) ? 'NONE' : edit.functionId;
  else if (edit.mode === 'return') attributes.DetailFunction = '';
  else attributes.DetailFunction = 'NONE';
  // 未対応の交換値は保持する。KEYS既定の空も、書換が不要ならそのまま残す。
  const storedParmType = String(detail.attributes.ParmType ?? '');
  if (edit.parmType === 'other') attributes.ParmType = edit.parmTypeRaw;
  else if (edit.parmType === 'columns') attributes.ParmType = 'COLUMNS';
  else if (storedParmType !== '') attributes.ParmType = 'KEYS';
  attributes.ParmAdditional = isNoneToken(edit.additional) ? '' : edit.additional;
  return attributes;
}

/** Non-blocking editor warnings, mirroring the original check dialog and runtime errors.
 * Takes the EDIT state (which during editing is the component's transient state, not
 * necessarily what is persisted) so warnings follow what the user sees. */
export function detailCallWarnings(
  document: ModelDocument,
  detail: ModelDetail,
  edit: DetailCallEdit,
): string[] {
  const warnings: string[] = [];
  if (edit.mode === 'call') {
    const target = edit.functionId;
    if (isNoneToken(target)) {
      warnings.push('機能IDが空のまま保存すると、明細の選択禁止（NONE）になります。');
    } else {
      // 存在確認は実行（headerRowCall）と同じ有効ターゲット（最初のID）で行う。
      const effective = target.split(',')[0] ?? '';
      if (!document.functions.some((fn) => fn.id === effective))
        warnings.push('機能 ' + effective + ' の定義がありません。実行時にエラーになります。');
    }
    if (target.includes(','))
      warnings.push(
        '明細選択時の機能IDに「,」以降の指定が含まれています（実行では最初のIDを使います）: ' +
          target,
      );
  }
  if (edit.parmType === 'other')
    warnings.push(
      '交換値「' +
        edit.parmTypeRaw +
        '」は未対応の指定です。値を保持し、実行ではKEYSとして扱います。',
    );
  if (edit.mode !== 'return' && detail.buttons.some((button) => button.action === 'RETURN_ROWS'))
    warnings.push(
      '選択行を返すボタンは、明細選択時が「起動元に返す」のタブでのみチェックボックス選択になります。',
    );
  return warnings;
}
