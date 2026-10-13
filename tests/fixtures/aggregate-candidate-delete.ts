import { newField, type ModelScript } from '@xtea/model';
import { rowAdditionFixture } from './detail-row-add';

/** Candidate rows belong to a query, not the XF310 detail grid, even for the same table. */
export function aggregateCandidateDeleteFixture(alternate = false, sameTable = false) {
  const f = rowAdditionFixture(alternate ? 'ROUTES' : 'ORDERS', alternate);
  const rule = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  f.edit.buttons.push({ caption: '見出しを削除', action: 'DELETE', position: 2 });
  f.detail.fields.push({ ...newField('TAG', '分類キー'), type: 'CHAR', size: 1 });
  f.detail.references.push(
    {
      id: 'tag',
      target: f.dictionary.id,
      alias: 'tag',
      fields: ['TAG'],
      targetFields: ['STATE'],
      displayFields: ['DESCRIPTION'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
    {
      id: 'parent',
      target: f.header.id,
      alias: 'parent',
      fields: f.header.keys[0]!.fields,
      targetFields: f.header.keys[0]!.fields,
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
  );
  f.document.functions
    .find((fn) => fn.id === f.detail.id + '_CRUD')!
    .fields.push({
      source: f.detail.id + '.TAG',
      caption: '分類キー',
      options: '',
      visible: true,
    });
  f.detail.scripts.push(
    rule(
      'read-value',
      'AR',
      'AR()',
      `${f.detail.id}_LABEL.value='read '+${f.detail.id}_LABEL.value;`,
    ),
  );
  const number = f.detail.id + '_' + f.version;
  const label = f.detail.id + '_LABEL';
  f.edit.scripts.push(
    rule(
      'remember-grid',
      'AR',
      'AS()',
      `instance.setVariant('gridNumber',${number});instance.setVariant('gridLabel',${label});instance.setVariant('gridAlias',tag_DESCRIPTION);instance.setVariant('gridParent',parent_TITLE);instance.setVariant('gridValues',[${number},${label},tag_DESCRIPTION,parent_TITLE].map(f=>String(f.value)+'/'+String(f.oldValue)).join('|'));`,
    ),
    rule(
      'delete-grid-binding',
      'BD',
      '',
      `if(instance.getVariant('gridNumber')!==${number} || instance.getVariant('gridLabel')!==${label} || instance.getVariant('gridAlias')!==tag_DESCRIPTION || instance.getVariant('gridParent')!==parent_TITLE || instance.getVariant('gridValues')!==[${number},${label},tag_DESCRIPTION,parent_TITLE].map(f=>String(f.value)+'/'+String(f.oldValue)).join('|')) throw Error('candidate replaced grid binding');if(typeof ${f.source.id}_CODE!=='undefined' || typeof category_DESCRIPTION!=='undefined') throw Error('candidate globals leaked');instance.returnMap.put('GRID_BD',true);`,
    ),
  );
  f.source.scripts.push(
    rule('query-observed', 'AR', 'AR()', "instance.returnMap.put('QUERY_RAN',true);"),
  );
  if (sameTable) {
    const list = f.edit.addRowList!;
    list.table = f.detail.id;
    list.columns = [
      { source: f.detail.id + '.LABEL', caption: '候補名', options: '', visible: true },
      { source: 'tag.DESCRIPTION', caption: '分類', options: '', visible: true },
    ];
    list.filters = [];
    list.mapping = [f.code, f.version, 'LABEL'].map((id) => ({
      from: f.detail.id + '.' + id,
      to: f.detail.id + '.' + id,
    }));
    list.headerMapping = f.header.keys[0]!.fields.map((id) => ({
      from: f.header.id + '.' + id,
      to: f.detail.id + '.' + id,
    }));
    list.fixedWhere = '';
  }
  const lines = [1, 2].map((index) => ({
    ...f.key,
    [f.code]: alternate ? '2026-10-01' : 'P0',
    [f.version]: alternate ? (index === 1 ? 'AM' : 'PM') : String(index),
    LABEL: 'original ' + index,
    COST: '1.25',
    TAG: 'Y',
  }));
  return { ...f, lines };
}
