import { describe, expect, test } from 'vitest';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import {
  detailCallAttributes,
  detailCallEdit,
  detailCallWarnings,
  isNoneToken,
  type DetailCallEdit,
} from './detail-call';

const document = headerDetailFixture('E11UT').documents[0]!;
const header = document.functions.find((fn) => fn.type === 'XF300')!;
const detail = header.details[0]!;

const edit = (overrides: Partial<DetailCallEdit>): DetailCallEdit => ({
  mode: 'call',
  functionId: 'X',
  parmType: 'keys',
  parmTypeRaw: '',
  additional: '',
  ...overrides,
});

describe('detailCallEdit', () => {
  test('reads the original attribute states: empty returns the row, NONE forbids selection', () => {
    expect(detailCallEdit({ ...detail, attributes: {} })).toEqual({
      mode: 'return',
      functionId: '',
      parmType: 'keys',
      parmTypeRaw: '',
      additional: '',
    });
    expect(detailCallEdit({ ...detail, attributes: { DetailFunction: 'NONE' } }).mode).toBe('none');
    expect(
      detailCallEdit({ ...detail, attributes: { DetailFunction: 'E11UT_TASK_EDIT' } }),
    ).toMatchObject({ mode: 'call', functionId: 'E11UT_TASK_EDIT' });
  });

  test('keeps unknown ParmType values and comma targets instead of normalizing them', () => {
    const parsed = detailCallEdit({
      ...detail,
      attributes: { DetailFunction: 'GONE,FROM:OLD', ParmType: 'FOO', ParmAdditional: 'A:1' },
    });
    expect(parsed).toMatchObject({
      mode: 'call',
      functionId: 'GONE,FROM:OLD',
      parmType: 'other',
      parmTypeRaw: 'FOO',
      additional: 'A:1',
    });
    // 空のParmTypeは原典と同じくKEYS既定として読む。
    expect(detailCallEdit({ ...detail, attributes: {} }).parmType).toBe('keys');
  });
});

describe('detailCallAttributes', () => {
  test('writes the three original row actions without touching unrelated attributes', () => {
    const stored = { ...detail.attributes, FixedWhere: 'COST > 0', InitialListing: 'F' };
    const apply = (next: DetailCallEdit) =>
      detailCallAttributes({ ...detail, attributes: { ...stored } }, next);
    expect(
      apply(
        edit({ functionId: 'X', parmType: 'columns', parmTypeRaw: 'KEYS', additional: 'I:INQ' }),
      ),
    ).toMatchObject({
      DetailFunction: 'X',
      ParmType: 'COLUMNS',
      ParmAdditional: 'I:INQ',
      FixedWhere: 'COST > 0',
      InitialListing: 'F',
    });
    expect(apply(edit({ mode: 'return', functionId: '' })).DetailFunction).toBe('');
    expect(apply(edit({ mode: 'none', functionId: '' })).DetailFunction).toBe('NONE');
  });

  test('follows the original *NONE write rules and keeps the KEYS default unwritten', () => {
    expect(
      detailCallAttributes({ ...detail, attributes: {} }, edit({ functionId: '' })).DetailFunction,
    ).toBe('NONE');
    expect(
      detailCallAttributes({ ...detail, attributes: {} }, edit({ functionId: '*none' }))
        .DetailFunction,
    ).toBe('NONE');
    expect(
      detailCallAttributes({ ...detail, attributes: {} }, edit({ additional: '*NONE' }))
        .ParmAdditional,
    ).toBe('');
    // KEYS既定の空は空のまま保持し、COLUMNSからの戻しのときだけKEYSを書く。
    expect(detailCallAttributes({ ...detail, attributes: {} }, edit({})).ParmType).toBeUndefined();
    expect(
      detailCallAttributes({ ...detail, attributes: { ParmType: 'COLUMNS' } }, edit({})).ParmType,
    ).toBe('KEYS');
  });

  test('a NONE or returning detail switching to call persists only a typed target', () => {
    // NONE→call: 入力が空のうちは保存値を変えず（NONEのまま）、値を入れた時点で呼出へ書き変わる。
    const noneDetail = { ...detail, attributes: { DetailFunction: 'NONE' } };
    expect(
      detailCallAttributes(noneDetail, edit({ mode: 'call', functionId: '' })).DetailFunction,
    ).toBe('NONE');
    expect(
      detailCallAttributes(noneDetail, edit({ mode: 'call', functionId: 'E11UT_CHILD' }))
        .DetailFunction,
    ).toBe('E11UT_CHILD');
    // return→call も同じ経路を通る。
    const returnDetail = { ...detail, attributes: { DetailFunction: '', ParmAdditional: '' } };
    expect(
      detailCallAttributes(returnDetail, edit({ mode: 'call', functionId: '' })).DetailFunction,
    ).toBe('NONE');
    expect(
      detailCallAttributes(returnDetail, edit({ mode: 'call', functionId: 'E11UT_CHILD' }))
        .DetailFunction,
    ).toBe('E11UT_CHILD');
    // 既存ターゲットのクリアは元のEditorと同じNONEの書込みになる。
    expect(
      detailCallAttributes(
        { ...detail, attributes: { DetailFunction: 'E11UT_CHILD' } },
        edit({ functionId: '' }),
      ).DetailFunction,
    ).toBe('NONE');
  });

  test('unknown stored values survive an unrelated edit', () => {
    const kept = detailCallAttributes(
      {
        ...detail,
        attributes: { DetailFunction: 'GONE,FROM:OLD', ParmType: 'FOO', ParmAdditional: 'A:1' },
      },
      edit({
        functionId: 'GONE,FROM:OLD',
        parmType: 'other',
        parmTypeRaw: 'FOO',
        additional: 'A:1',
      }),
    );
    expect(kept).toMatchObject({
      DetailFunction: 'GONE,FROM:OLD',
      ParmType: 'FOO',
      ParmAdditional: 'A:1',
    });
  });
});

describe('detailCallWarnings', () => {
  test('warns about missing functions, unhandled exchange types and row-shaped buttons', () => {
    const warnings = detailCallWarnings(
      document,
      {
        ...detail,
        attributes: { DetailFunction: 'GONE,FROM:OLD', ParmType: 'FOO' },
        buttons: [{ caption: '返す', action: 'RETURN_ROWS', attributes: {} }],
      },
      edit({
        functionId: 'GONE,FROM:OLD',
        parmType: 'other',
        parmTypeRaw: 'FOO',
      }),
    );
    expect(warnings.some((text) => text.includes('GONE'))).toBe(true);
    expect(warnings.some((text) => text.includes('FOO'))).toBe(true);
    expect(warnings.some((text) => text.includes('「,」'))).toBe(true);
    expect(warnings.some((text) => text.includes('選択行を返すボタン'))).toBe(true);
  });

  test('an empty call target warns about the NONE normalization while typing', () => {
    const warnings = detailCallWarnings(document, detail, edit({ mode: 'call', functionId: '' }));
    expect(warnings.some((text) => text.includes('NONE）になります'))).toBe(true);
    expect(
      detailCallWarnings(document, detail, edit({ functionId: 'E11UT_CHILD' })).some((text) =>
        text.includes('NONE）になります'),
      ),
    ).toBe(false);
  });

  test('comma-prefixed targets are judged by the effective first ID like the runtime', () => {
    // 有効なID付きのカンマ指定: 未定義とは判定せず、カンマ以降の注意のみ。
    const valid = detailCallWarnings(
      document,
      detail,
      edit({ functionId: 'E11UT_TASK_EDIT,EXTRA:1' }),
    );
    expect(valid.some((text) => text.includes('の定義がありません'))).toBe(false);
    expect(valid.some((text) => text.includes('「,」'))).toBe(true);
    // 存在しない最初のID: 未定義の警告は有効ターゲットのIDで出す。
    const missing = detailCallWarnings(document, detail, edit({ functionId: 'GONE,EXTRA:1' }));
    expect(missing.some((text) => text.includes('GONE の定義がありません'))).toBe(true);
    expect(missing.some((text) => text.includes('「,」'))).toBe(true);
  });

  test('existing targets with KEYS or no RETURN_ROWS button stay silent', () => {
    expect(
      detailCallWarnings(
        document,
        { ...detail, attributes: { DetailFunction: 'E11UT_TASK_EDIT' } },
        detailCallEdit({ ...detail, attributes: { DetailFunction: 'E11UT_TASK_EDIT' } }),
      ),
    ).toEqual([]);
    expect(
      detailCallWarnings(
        document,
        { ...detail, attributes: { DetailFunction: 'NONE' } },
        detailCallEdit({ ...detail, attributes: { DetailFunction: 'NONE' } }),
      ),
    ).toEqual([]);
  });
});

describe('isNoneToken', () => {
  test('matches the original editor comparison without trimming', () => {
    expect(isNoneToken('')).toBe(true);
    expect(isNoneToken('*None')).toBe(true);
    expect(isNoneToken(' NONE')).toBe(false);
    expect(isNoneToken('FUNC')).toBe(false);
  });
});
