import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newDocument, newTable, newField, newFunction, type ModelFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { openDatabase } from './sqlite';
import { RuleExecution } from './application-rule-execution';
import { HeaderInvocation } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { randomUUID } from 'node:crypto';
import type { AppAggregate, AggregateWrite } from '@xtea/model';

function fixture(prefix: string) {
  const document = newDocument('runtime', prefix, '項目値');
  const table = newTable(prefix + '_Row', '行');
  table.fields = [
    { ...newField('ID', 'キー'), nullable: false },
    { ...newField('COUNT', '件数'), type: 'BIGINT', size: 20 },
    { ...newField('EXACT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    newField('LABEL', '名前'),
    { ...newField('DAY', '日付'), type: 'DATE' },
    { ...newField('CLOCK', '時刻'), type: 'TIME' },
    { ...newField('STAMP', '日時'), type: 'TIMESTAMP' },
    { ...newField('FIXED', '固定文字'), type: 'CHAR', size: 12 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-values-')));
  const id = store.create({ name: prefix }).id;
  const fn = (type: 'XF100' | 'XF110' | 'XF200' | 'XF300' | 'XF310') => {
    const result = newFunction(prefix + '_' + type, table, type);
    document.functions.push(result);
    return result;
  };
  const functions = ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'].map((type) =>
    fn(type as 'XF100'),
  );
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  return { document, table, functions, db, store, id };
}

function evaluate(
  rules: RuleExecution,
  f: Pick<ReturnType<typeof fixture>, 'document' | 'table' | 'functions' | 'db'>,
  fn: ModelFunction,
  scope: Record<string, string | null>,
  previous?: Record<string, string | null>,
  text = '',
) {
  fn.scripts = [{ id: 'probe', name: 'probe', event: 'AR', phase: '', text, attributes: {} }];
  const values = Object.fromEntries(
    f.table.fields.map((field) => [field.id, scope[f.table.id + '.' + field.id] ?? null]),
  );
  rules.initialize(f.table, values, scope, previous);
  return rules.evaluate(f.table, fn, values, 'AR', '', previous, scope);
}

test('XF110 sublist columns use basic-type setters and retain source-specific old NULL values', () => {
  const f = fixture('SublistTypes');
  const fn = f.functions.find((item) => item.type === 'XF110')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const t = f.table.id;
  const scope = { [t + '.ID']: 'A', [t + '.COUNT']: null, [t + '.LABEL']: null };
  rules.setBatchEditing(true);
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      undefined,
      `
      const n=${t}_COUNT, text=${t}_LABEL;
      if(n.getValue()!=='0' || n.getOldValue()!=='0' || n.valueChanged || text.value!=='' || text.oldValue!=='') throw Error('physical read');
      n.setValue(0);
      if(n.value!==0 || n.oldValue!=='0' || !n.valueChanged) throw Error('read sentinel versus assigned Long');
      n.setValue(null);n.setOldValue(null);
      if(n.value!=='' || n.oldValue!=='' || n.valueChanged) throw Error('explicit numeric NULL');
      n.setValue('1,234.0');n.setOldValue('1234');
      if(n.value!==1234 || n.oldValue!==1234 || n.valueChanged) throw Error('formatted Long');
      for(const [input,value] of [['1E3',1000],['1e3',13],['badE',0],['bade','']]) {
        n.setValue(input);n.setOldValue(input);
        if(n.value!==value || n.oldValue!==value || n.valueChanged) throw Error('exponent branch');
      }
      try {n.setOldValue('1e-2');throw Error('invalid old accepted');}
      catch(error) {if(!String(error).includes('数値形式')) throw error;}
      text.setValue(null);text.setOldValue(null);
      if(text.value!==null || text.oldValue!==null) throw Error('literal old NULL');
      text.setValue(' A ');text.setOldValue('A');
      if(text.value!=='A' || text.valueChanged) throw Error('literal trim');
      const date=${t}_DAY,time=${t}_CLOCK;
      date.setValue(null);date.setOldValue(null);time.setValue(null);time.setOldValue(null);
      if(date.value!=='' || date.oldValue!=='' || time.value!==null || time.oldValue!==null) throw Error('temporal NULL');
      n.setValue(null);
      if(n.value!=='') throw Error('numeric setter sentinel');
    `,
    );
    expect(rules.states(scope)[t + '_COUNT']!.value).toBeNull();
  } finally {
    rules.close();
    f.db.close();
  }
});

test('XF110 batch fields retain current as old and ignore old setters for every scalar type', () => {
  const f = fixture('BatchFieldValues');
  const fn = f.functions.find((item) => item.type === 'XF110')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const t = f.table.id;
  const scope = { [t + '.ID']: 'A', [t + '.COUNT']: '42', [t + '.EXACT']: '1.50' };
  rules.setBatchFieldScope(scope);
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      undefined,
      `
      for(const field of [${t}_COUNT,${t}_EXACT,${t}_LABEL,${t}_DAY,${t}_CLOCK,${t}_STAMP,${t}_FIXED]) {
        field.setOldValue('ignored');
        if(field.oldValue!==field.value || field.valueChanged) throw Error('batch old setter');
        field.setValue(null);
        if(field.oldValue!==field.value || field.valueChanged) throw Error('batch NULL old');
      }
    `,
    );
  } finally {
    rules.close();
    f.db.close();
  }
});

test.each(['TEXT', 'LONG VARCHAR', 'LONGVARCHAR', 'CLOB'])(
  '%s screen NULL uses component text without conflating CLOB basic/null semantics',
  (type) => {
    const f = fixture('TextSentinel');
    const fn = f.functions.find((item) => item.type === 'XF200')!;
    f.table.fields.find((field) => field.id === 'LABEL')!.type = type;
    const rules = new RuleExecution(f.db, f.document, fn.id);
    const scope = { [f.table.id + '.ID']: 'A', [f.table.id + '.LABEL']: null };
    try {
      evaluate(
        rules,
        f,
        fn,
        scope,
        undefined,
        `
      const text=${f.table.id}_LABEL;
      if(text.getBasicType()!==${JSON.stringify(type === 'CLOB' ? 'CLOB' : 'STRING')} || text.value!=='' || text.oldValue!=='' || text.isNull()!==${type !== 'CLOB'} || text.valueChanged) throw Error('component/basic-type sentinel');
    `,
      );
      expect(scope[f.table.id + '.LABEL']).toBeNull();
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

test.each(['BINARY', 'VARBINARY', 'BLOB'])(
  '%s is the BINARY basic type and isNull has no BINARY branch across field owners',
  (type) => {
    for (const owner of ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'] as const) {
      const f = fixture('BinaryKind');
      const fn = f.functions.find((item) => item.type === owner)!;
      // Exercise the shared guest adapter without pretending that physical native
      // binary persistence or file controls have been implemented.
      const field = f.table.fields.find((item) => item.id === 'LABEL')!;
      field.type = type;
      field.virtual = true;
      if (owner === 'XF310') {
        const header = newTable('OtherHeader', 'Header');
        f.document.tables.push(header);
        fn.table = header.id;
      }
      const rules = new RuleExecution(f.db, f.document, fn.id);
      if (owner === 'XF110') rules.setBatchEditing(true);
      const source = f.table.id + '.LABEL';
      const scope = { [f.table.id + '.ID']: 'A', [source]: null };
      try {
        evaluate(
          rules,
          f,
          fn,
          scope,
          undefined,
          `
          const item=${f.table.id}_LABEL;
          if(item.getBasicType()!=='BINARY' || item.isNull()) throw Error('BINARY NULL');
          item.setValue('any');
          if(item.getBasicType()!=='BINARY' || item.isNull()) throw Error('BINARY assignment');
          `,
        );
      } finally {
        rules.close();
        f.db.close();
      }
    }
  },
);

test('imported and Web definitions share column old/current semantics', () => {
  const xml = `<System Name="Imported"><Table ID="ImportedRow" Name="Row"><Field ID="ID" Name="ID" Type="CHAR" Size="8" Nullable="F"/><Key Type="PK" Fields="ID"/></Table><Function ID="ImportedList" Name="List" Type="XF100" PrimaryTable="ImportedRow"><Column DataSource="ImportedRow.ID"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'imported',
    files: [{ name: 'values.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const document = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-import-')));
  const id = store.create({ name: 'imported' }).id;
  store.saveApplication(id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const fn = document.functions.find((item) => item.type === 'XF100')!;
  const table = document.tables.find((item) => item.id === fn.table)!;
  const rules = new RuleExecution(db, document, fn.id);
  const scope = { [table.id + '.ID']: 'A' };
  try {
    evaluate(
      rules,
      { document, table, functions: [fn], db },
      fn,
      scope,
      undefined,
      `
      ${table.id}_ID.setOldValue('old');
      if(${table.id}_ID.oldValue!=='A' || ${table.id}_ID.isValueChanged()) throw Error('imported old value');
    `,
    );
  } finally {
    rules.close();
    db.close();
  }
});

test('XF300 header numeric getter and old internal text retain their source type mismatch', () => {
  const f = fixture('HeaderValues');
  const fn = f.functions.find((item) => item.type === 'XF300')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const scope = { [f.table.id + '.ID']: 'A', [f.table.id + '.COUNT']: '42' };
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      undefined,
      `
      ${f.table.id}_COUNT.setOldValue('else');
      if(${f.table.id}_COUNT.value!==42 || ${f.table.id}_COUNT.oldValue!=='42' || !${f.table.id}_COUNT.isValueChanged()) throw Error('header numeric mismatch');
    `,
    );
  } finally {
    rules.close();
    f.db.close();
  }
});

// XFUtility.java:179–210,1005–1138: Java Number.toString uses upper-case E;
// literal lower-case exponent strings must keep their separate filtering behavior.
test.each(
  (['DECIMAL', 'FLOAT'] as const).flatMap((type) =>
    (
      [
        'column100',
        'column110',
        'detail110',
        'batch',
        'screen200',
        'header300',
        'screen310',
        'detail310',
      ] as const
    ).map((kind) => ({ type, kind })),
  ),
)(
  'RV-06/RV-08: $type $kind distinguishes numeric arguments and source-rounded exponents',
  ({ type, kind }) => {
    const f = fixture('NumericArgument' + kind);
    const fnType =
      kind === 'column100'
        ? 'XF100'
        : ['column110', 'detail110', 'batch'].includes(kind)
          ? 'XF110'
          : kind === 'screen200'
            ? 'XF200'
            : kind === 'header300'
              ? 'XF300'
              : 'XF310';
    const fn = f.functions.find((item) => item.type === fnType)!;
    // FLOAT is a script basic-type alias, not an additional physical-data schema type.
    f.table.fields.find((field) => field.id === 'EXACT')!.type = type;
    if (kind === 'detail310') {
      const parent = newTable('NumericArgumentParent', 'Parent');
      parent.fields = [newField('ID', 'ID')];
      f.document.tables.push(parent);
      fn.table = parent.id;
    }
    const rules = new RuleExecution(f.db, f.document, fn.id);
    const t = f.table.id;
    const scope = {
      [t + '.ID']: 'A',
      [t + '.COUNT']: '1',
      [t + '.EXACT']: '0.' + '0'.repeat(30) + '1',
    };
    if (kind === 'detail110') rules.setBatchEditing(true);
    if (kind === 'batch') rules.setBatchFieldScope(scope);
    const noOldSetter = ['column100', 'column110', 'batch', 'header300'].includes(kind);
    try {
      evaluate(
        rules,
        f,
        fn,
        scope,
        undefined,
        `
      const amount=${t}_EXACT, integer=${t}_COUNT;
      if(amount.value!==1e-31 || Number(amount.oldValue)!==1e-31 || amount.valueChanged!==${kind === 'header300'}) throw Error('physical numeric read must bypass setter rounding');
      for(const [input,expected] of [[1e21,1e21],[1e-7,1e-7],[-1e21,-1e21],[-1e-7,-1e-7],[1.25e-7,1.25e-7],['1e21',121],['1E21',1e21],['1E-7',1e-7]]) {
        amount.setValue(input);amount.setOldValue(input);
        if(amount.getValue()!==expected || Number(amount.getOldValue())!==expected) throw Error('numeric argument value '+input);
        if(amount.valueChanged!==${kind === 'header300'}) throw Error('numeric argument changed '+input);
      }
      // Double.parseDouble's full decimal suffix and hexadecimal grammar is
      // reachable only when XFUtility's case-sensitive uppercase-E gate opens.
      for(const [input,expected] of [['1E3D',1000],['1E3d',1000],['1E3F',1000],['1E3f',1000],[' +1E3D ',1000],['0x1Ep2',120],['-0XEP-1D',-7],['0x1ep2',12],['1E3DD',0],['1E3 D',0],['1E3\\u00a0',0]]) {
        for(const field of [amount,integer]) {
          field.setValue(input);field.setOldValue(input);
          if(field.value!==expected || Number(field.oldValue)!==expected) throw Error('Java Double input grammar '+input);
        }
      }
      for(const field of [amount,integer]) {
        for(const invalid of ['1E309','-1E309','-Infinity','--12','1.2.3']) {
          const before=field.value;
          try {field.setValue(invalid);throw Error('invalid numeric input accepted');}
          catch(error) {if(!String(error).includes('数値')) throw error;}
          if(field.value!==before) throw Error('failed grammar assignment mutated current');
          ${noOldSetter ? '' : "const old=field.oldValue;try {field.setOldValue(invalid);throw Error('invalid old numeric input accepted');} catch(error) {if(!String(error).includes('数値')) throw error;} if(field.oldValue!==old) throw Error('failed grammar assignment mutated old');"}
        }
        const before=field.value;
        try {field.setValue('1e-7');throw Error('literal negative exponent accepted');}
        catch(error) {if(!String(error).includes('数値形式')) throw error;}
        if(field.value!==before) throw Error('failed assignment modified current');
        ${noOldSetter ? '' : "const old=field.oldValue;try {field.setOldValue('1e-7');throw Error('literal old exponent accepted');} catch(error) {if(!String(error).includes('数値形式')) throw error;} if(field.oldValue!==old) throw Error('failed assignment modified old');"}
      }
      for(const input of [1e21,-1e21]) {
        try {integer.setValue(input);throw Error('numeric Long overflow accepted');}
        catch(error) {if(!String(error).includes('数値範囲')) throw error;}
        ${noOldSetter ? '' : "try {integer.setOldValue(input);throw Error('numeric old Long overflow accepted');} catch(error) {if(!String(error).includes('数値範囲')) throw error;}"}
      }
      // Source INTEGER conversion literally removes ".0", even at the start
      // of a fractional expansion: 0.0000001 -> 0000001 -> Long 1.
      for(const [input,expected] of [[1e-7,1],[-1e-7,-1]]) {
        integer.setValue(input);integer.setOldValue(input);
        if(integer.value!==expected || Number(integer.oldValue)!==expected) throw Error('numeric Long .0 removal');
      }
      // XFUtility:190 limits DecimalFormat to 30 fractional digits BEFORE .0
      // removal. Reads and non-E literal strings do not pass through this formatter.
      for(const input of [1e-40,-1e-40,'1E-40','-1E-40',5e-324,-5e-324,'1E-320','-1E-320','1E-400','-1E-400']) {
        integer.setValue(0);integer.setOldValue(0);integer.setValue(input);
        if(integer.value!==0 || Number(integer.oldValue)!==0 || !integer.isNull() || integer.valueChanged!==${kind === 'header300'}) throw Error('RV-08 rounded Long current '+input);
        integer.setValue(1);integer.setOldValue(input);
        if(Number(integer.oldValue)!==${noOldSetter ? '1' : '0'} || integer.valueChanged!==${!['column100', 'column110', 'batch'].includes(kind)}) throw Error('RV-08 rounded Long old '+input);
      }
      for(const [input,expected] of [['5.1E-31',1],['1.51E-30',2],['9.99E-30',1],['-9.99E-30',-1],['1.2345678901234567E-25',123457]]) {
        integer.setValue(input);integer.setOldValue(input);
        if(integer.value!==expected || Number(integer.oldValue)!==expected) throw Error('RV-08 rounded Long boundary/carry '+input);
      }
      for(const [input,expected] of [[1e-40,0],[-1e-40,-0],['1E-40',0],['-1E-40',-0],[5e-324,0],[-5e-324,-0],['1E-320',0],['-1E-320',-0],['1E-400',0],['-1E-400',-0],['4.9E-31',0],['5.1E-31',1e-30],['1.49E-30',1e-30],['1.51E-30',2e-30],['-1.51E-30',-2e-30],['9.99E-30',1e-29],['1E-30',1e-30],['1.2345678901234567E-25',1.23457e-25]]) {
        amount.setValue(0);amount.setOldValue(0);amount.setValue(input);
        const changed=${kind === 'header300' ? 'true' : noOldSetter ? 'false' : '!Object.is(expected,0)'};
        if(!Object.is(amount.value,expected) || amount.valueChanged!==changed || amount.isNull()!==Object.is(expected,0)) throw Error('RV-08 rounded Double current '+input);
        amount.setOldValue(input);
        if(!Object.is(Number(amount.oldValue),expected) || amount.valueChanged!==${kind === 'header300'}) throw Error('RV-08 rounded Double old '+input);
      }
      // HALF_EVEN operates on the parsed IEEE Double, not an exact decimal tie:
      // 5e-31's stored binary value is just above the decimal halfway boundary.
      for(const [input,expected] of [['5E-31',1e-30],['-5E-31',-1e-30]]) {
        amount.setValue(input);amount.setOldValue(input);
        if(amount.value!==expected || Number(amount.oldValue)!==expected) throw Error('RV-08 binary halfway rounding');
      }
      amount.setValue(-0);amount.setOldValue(-0);
      if(!Object.is(amount.value,-0) || !Object.is(Number(amount.oldValue),-0) || amount.isNull() || amount.valueChanged!==${kind === 'header300'}) throw Error('RV-08 explicit negative zero');
      const nonExponent='0.'+'0'.repeat(39)+'1';
      amount.setValue(nonExponent);amount.setOldValue(nonExponent);
      if(amount.value!==1e-40 || Number(amount.oldValue)!==1e-40) throw Error('non-E literal must not be rounded');
    `,
      );
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

// XF110_SubList.java:6501–6502 / XF310.java:7646–7647 call
// XFUtility.java:374–380: numeric NULL uses exactly "", "0", "0.0" sentinels.
test.each(
  (['XF110', 'XF310'] as const).flatMap((type) => [null, '0', ''].map((raw) => ({ type, raw }))),
)(
  'RV-07: $type numeric NULL/zero/empty read and setter transitions retain getter and old types ($raw)',
  ({ type, raw }) => {
    const f = fixture('NullTransitions' + type);
    const fn = f.functions.find((item) => item.type === type)!;
    if (type === 'XF310') {
      const parent = newTable('NullTransitionsParent', 'Parent');
      parent.fields = [newField('ID', 'ID')];
      f.document.tables.push(parent);
      fn.table = parent.id;
    }
    const rules = new RuleExecution(f.db, f.document, fn.id);
    if (type === 'XF110') rules.setBatchEditing(true);
    const t = f.table.id;
    const scope = { [t + '.ID']: 'A', [t + '.COUNT']: raw, [t + '.EXACT']: raw };
    try {
      evaluate(
        rules,
        f,
        fn,
        scope,
        undefined,
        `
      for(const [field,read] of [[${t}_COUNT,${raw === '0' ? '0' : "'0'"}],[${t}_EXACT,${raw === '0' ? '0' : "'0.0'"}]]) {
        if(field.value!==read || field.oldValue!==read || !field.isNull() || field.valueChanged) throw Error('physical sentinel');
        field.setValue(0);
        if(field.value!==0 || field.oldValue!==read || !field.isNull() || field.valueChanged!==(typeof read==='string')) throw Error('assigned zero versus read origin');
        field.setOldValue(0);
        if(field.oldValue!==0 || field.valueChanged) throw Error('assigned old zero');
        field.setValue('');
        if(field.value!=='' || field.oldValue!==0 || !field.isNull() || !field.valueChanged) throw Error('empty transition');
        field.setValue(null);
        if(field.value!=='' || field.raw!==null || !field.isNull() || !field.valueChanged) throw Error('explicit NULL transition');
        field.setOldValue(null);
        if(field.oldValue!=='' || field.valueChanged) throw Error('explicit old NULL');
        field.setValue(2);
        if(field.value!==2 || field.oldValue!=='' || field.isNull() || !field.valueChanged) throw Error('nonzero transition');
        field.setOldValue(2);
        if(field.oldValue!==2 || field.valueChanged) throw Error('nonzero old');
        field.setValue('0.0');
        if(field.value!==0 || field.oldValue!==2 || !field.isNull() || !field.valueChanged) throw Error('formatted zero transition');
      }
    `,
      );
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

test('screen NULL, empty, invalid numeric and date/time types retain raw values independently of script sentinels', () => {
  const f = fixture('Types');
  const fn = f.functions.find((item) => item.type === 'XF200')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const prefix = f.table.id;
  const scope = {
    [prefix + '.ID']: 'A',
    [prefix + '.COUNT']: null,
    [prefix + '.EXACT']: '',
    [prefix + '.LABEL']: null,
    [prefix + '.DAY']: null,
    [prefix + '.CLOCK']: '',
    [prefix + '.STAMP']: null,
    [prefix + '.FIXED']: null,
  };
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      undefined,
      `
      if(${prefix}_COUNT.value!==0 || ${prefix}_EXACT.value!==0 || !${prefix}_COUNT.isNull()) throw Error('numeric sentinel');
      for(const field of [${prefix}_LABEL,${prefix}_DAY,${prefix}_CLOCK,${prefix}_STAMP,${prefix}_FIXED])
        if(field.value!=='' || field.oldValue!=='' || field.isValueChanged()) throw Error('text/date sentinel');
      ${prefix}_COUNT.setValue('not a number');
      if(${prefix}_COUNT.getValue()!==0 || ${prefix}_COUNT.isValueChanged()) throw Error('invalid current must read as zero');
      ${prefix}_COUNT.setOldValue('not a number');
      try { ${prefix}_COUNT.getOldValue(); throw Error('invalid old accepted'); }
      catch(error) { if(!String(error).includes('旧値の数値形式')) throw error; }
      try { ${prefix}_COUNT.setOldValue('9223372036854775808'); throw Error('overflow old accepted'); }
      catch(error) { if(!String(error).includes('数値範囲')) throw error; }
      try { ${prefix}_COUNT.setValue('9223372036854775808'); throw Error('overflow current accepted'); }
      catch(error) { if(!String(error).includes('数値範囲')) throw error; }
      ${prefix}_COUNT.setOldValue(0);
      ${prefix}_COUNT.setValue(null);
      if(${prefix}_COUNT.isValueChanged()) throw Error('null transition');
    `,
    );
    expect(rules.states(scope)[prefix + '_COUNT']!.value).toBeNull();
    expect(rules.states(scope)[prefix + '_EXACT']!.value).toBe('');
    expect(rules.states(scope)[prefix + '_LABEL']!.value).toBeNull();
  } finally {
    rules.close();
    f.db.close();
  }
});

test('screen fractional arithmetic and old/current equality do not round the stored decimal', () => {
  const f = fixture('Fraction');
  const fn = f.functions.find((item) => item.type === 'XF200')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const scope = { [f.table.id + '.ID']: 'A', [f.table.id + '.EXACT']: '1.50' };
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      { EXACT: '1.50' },
      `
      const decimal=${f.table.id}_EXACT;
      if(decimal.getValue()+1!==2.5 || decimal.getOldValue()!==1.5 || decimal.isValueChanged()) throw Error('fractional getter');
      decimal.setValue(1.5);
      if(decimal.isValueChanged()) throw Error('same numeric value changed');
      decimal.setValue('1.75');
      if(decimal.getValue()+1!==2.75 || !decimal.valueChanged) throw Error('fractional transition');
    `,
    );
    expect(rules.states(scope)[f.table.id + '_EXACT']!.value).toBe('1.75');
  } finally {
    rules.close();
    f.db.close();
  }
});

test('unsafe script numbers calculate as numbers while unmodified raw decimals remain exact', () => {
  const f = fixture('WideNumeric');
  const fn = f.functions.find((item) => item.type === 'XF200')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const id = f.table.id;
  const scope = {
    [id + '.ID']: 'A',
    [id + '.COUNT']: '10000000000000000',
    [id + '.EXACT']: '10000000000000000.25',
  };
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      { COUNT: '10000000000000000', EXACT: '10000000000000000.25' },
      `
      for(const field of [${id}_COUNT,${id}_EXACT]) {
        if(typeof field.getValue()!=='number' || typeof field.getOldValue()!=='number') throw Error('numeric API type');
        if(field.getValue()+1!==10000000000000000 || field.isValueChanged()) throw Error('numeric calculation');
        if(field===${id}_COUNT) {
          field.setValue(field.getValue());
          if(field.isValueChanged()) throw Error('same numeric assignment');
        }
      }
    `,
    );
    expect(rules.states(scope)[id + '_EXACT']!.value).toBe('10000000000000000.25');
    // The untouched DB-facing value is not replaced by a rounded script getter.
    expect(scope[id + '.EXACT']).toBe('10000000000000000.25');
    evaluate(
      rules,
      f,
      fn,
      scope,
      { EXACT: '10000000000000000.25' },
      `
      ${id}_EXACT.setValue(${id}_EXACT.getValue());
      if(${id}_EXACT.isValueChanged()) throw Error('wide same numeric assignment');
    `,
    );
  } finally {
    rules.close();
    f.db.close();
  }
});

test.each(['XF200', 'XF310-detail', 'XF310-header'] as const)(
  '%s compares adjacent Long values exactly without changing numeric getter types',
  (type) => {
    const f = fixture('Adjacent' + type.replace('-', ''));
    const fn = f.functions.find((item) => item.type === (type === 'XF200' ? 'XF200' : 'XF310'))!;
    if (type === 'XF310-detail') {
      const parent = newTable('AdjacentParent', 'Parent');
      parent.fields = [newField('ID', 'ID')];
      f.document.tables.push(parent);
      fn.table = parent.id;
    }
    const rules = new RuleExecution(f.db, f.document, fn.id),
      id = f.table.id;
    const scope = { [id + '.ID']: 'A', [id + '.COUNT']: '9007199254740992' };
    try {
      evaluate(
        rules,
        f,
        fn,
        scope,
        { COUNT: '9007199254740992' },
        `
        const cell=${id}_COUNT;
        if(cell.isValueChanged()) throw Error('baseline changed');
        cell.setValue('9007199254740993');
        if(typeof cell.getValue()!=='number' || cell.getValue()!==9007199254740992 || !cell.isValueChanged()) throw Error('adjacent Long was missed');
        cell.setOldValue('9007199254740993');
        if(cell.isValueChanged()) throw Error('same Long changed');
        cell.setOldValue('9007199254740992');
        cell.setValue(cell.getValue());
        if(cell.isValueChanged()) throw Error('rounded explicit reassignment');
        cell.setValue('9007199254740993');
        if(!cell.isValueChanged()) throw Error('rule change guard missed adjacent Long');
        if(cell.kind==='detail310') {
          cell.setOldValue('9,007,199,254,740,992.0');
          if(cell.getOldValue()!==9007199254740992 || !cell.isValueChanged()) throw Error('formatted exact Long');
          cell.setOldValue('9007199254740992');
        }
      `,
      );
      expect(rules.states(scope)[id + '_COUNT']!.value).toBe('9007199254740993');
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

test('XF200 update rule fires for adjacent stored Long values without rounding persistence', () => {
  const f = fixture('StoredAdjacent');
  const fn = f.functions.find((item) => item.type === 'XF200')!,
    id = f.table.id;
  fn.scripts.push({
    id: 'change-rule',
    name: 'change-rule',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `
    if(${id}_COUNT.getValue()!==${id}_COUNT.getOldValue()) throw Error('numeric getters should round alike');
    if(${id}_COUNT.isValueChanged()) ${id}_LABEL.setValue('observed');
  `,
  });
  f.db.close();
  f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
  f.store.applyApplication(f.id, 2, f.document.id);
  const created = f.store.writeApplicationRecord(f.id, fn.id, 'create', {
    definitionRevision: 2,
    values: { ID: 'A', COUNT: '9007199254740992', LABEL: 'before' },
  });
  f.store.writeApplicationRecord(f.id, fn.id, 'update', {
    definitionRevision: 2,
    key: created!.key,
    revision: created!.revision,
    values: { COUNT: '9007199254740993' },
  });
  const after = f.store.applicationRecord(f.id, fn.id, { ID: 'A' });
  expect(after.values[id + '.COUNT']).toBe('9007199254740993');
  expect(after.values[id + '.LABEL']).toBe('observed');
});

test.each(['XF100', 'XF110', 'XF300'] as const)(
  '%s read-only fields keep current value as old value even after setOldValue',
  (type) => {
    const f = fixture('Static' + type);
    const fn = f.functions.find((item) => item.type === type)!;
    const rules = new RuleExecution(f.db, f.document, fn.id);
    const prefix = f.table.id;
    const scope = { [prefix + '.ID']: 'A', [prefix + '.LABEL']: 'one', [prefix + '.COUNT']: null };
    try {
      evaluate(
        rules,
        f,
        fn,
        scope,
        undefined,
        `
        const cell=${prefix}_LABEL; cell.setOldValue('other');
        if(cell.getOldValue()!=='one' || cell.isValueChanged()) throw Error('old value must be current');
        cell.setValue('two');
        if(cell.oldValue!=='two' || cell.valueChanged) throw Error('column old must follow current');
      `,
      );
      expect(rules.states(scope)[prefix + '_LABEL']!.oldValue).toBe('two');
    } finally {
      rules.close();
      f.db.close();
    }
  },
);

test('held XF300 header numeric object survives detail reads, tab changes and reload', async () => {
  const prefix = 'RetainedHeader';
  const definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const header = document.tables[0]!,
    task = document.tables[1]!;
  const fn = document.functions.find((item) => item.type === 'XF300')!;
  fn.scripts.push({
    id: 'hold',
    name: 'hold',
    event: 'AR',
    phase: '',
    attributes: {},
    text: `
    if(!instance.getVariant('headerField')) instance.setVariant('headerField',${header.id}_TENANT);
    if(instance.getVariant('headerField')!==${header.id}_TENANT) throw Error('header reread replaced held field');
    if(${header.id}_TENANT.value!==2026 || ${header.id}_TENANT.oldValue!=='2026' || !${header.id}_TENANT.valueChanged) throw Error('header old numeric');
  `,
  });
  for (const detail of fn.details)
    detail.scripts.push({
      id: 'detail',
      name: 'detail',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `
    var parent=instance.getVariant('headerField');
    if(${header.id}_TENANT!==parent || ${header.id}_TENANT.value!==2026 || ${header.id}_TENANT.oldValue!=='2026' || !parent.isValueChanged()) throw Error('header changed identity or type');
  `,
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-values-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task', COST: '1.50' },
  });
  const first = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  expect(first.status, first.error).toBe('waiting');
  expect(first.pending?.dialog.kind).toBe('header');
  if (first.pending?.dialog.kind !== 'header') throw Error('header dialog missing');
  expect(first.pending.dialog.page?.records[0]?.values[task.id + '.COST']).toBe('1.50');
  const tab = await store.replyExecution(
    id,
    first.id,
    {
      stepId: first.pending!.stepId,
      cancel: false,
      action: 'headerTab',
      source: 'notes',
      values: {},
    },
    'owner',
  );
  expect(tab.status, tab.error).toBe('waiting');
  const queried = await store.replyExecution(
    id,
    first.id,
    {
      stepId: tab.pending!.stepId,
      cancel: false,
      action: 'headerQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      values: {},
    },
    'owner',
  );
  expect(queried.status, queried.error).toBe('waiting');
  const restored = store.executionState(id, first.id, 'owner');
  expect(restored.status).toBe('waiting');
  const back = await store.replyExecution(
    id,
    first.id,
    {
      stepId: restored.pending!.stepId,
      cancel: false,
      action: 'headerTab',
      source: 'tasks',
      values: {},
    },
    'owner',
  );
  expect(back.status, back.error).toBe('waiting');
  if (back.pending?.dialog.kind !== 'header') throw Error('header tab missing');
  expect(back.pending.dialog.page?.records[0]?.values[task.id + '.COST']).toBe('1.50');
  await store.cancelExecution(id, first.id, 'owner');
});

function aggregateInput(snapshot: AppAggregate): AggregateWrite {
  return {
    definitionRevision: snapshot.definitionRevision,
    key: snapshot.header.key,
    revision: snapshot.revision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

test('XF300 child-triggered reread updates a held header field without replacing it', async () => {
  const prefix = 'ChildHeader';
  const definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const header = document.tables[0]!,
    fn = document.functions.find((item) => item.type === 'XF300')!;
  fn.scripts.push({
    id: 'hold',
    name: 'hold',
    event: 'AR',
    phase: '',
    attributes: {},
    text: `
    var held=instance.getVariant('headerField');
    if(!held) instance.setVariant('headerField',${header.id}_TITLE);
    else if(held!==${header.id}_TITLE || held.getValue()!=='after' || held.getOldValue()!=='after') throw Error('stale header after child');
  `,
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-child-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const created = store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const invocation = new HeaderInvocation(db, fn.id, { TENANT: '2026', CODE: 'A' });
  try {
    await invocation.rules.enableAsync(async () => ({}));
    await invocation.open();
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'update', {
      definitionRevision: 1,
      key: created!.key,
      revision: created!.revision,
      values: { TITLE: 'after' },
    });
    await invocation.afterChild('HEADER', { RETURN_CODE: '20' });
    expect(invocation.dialog().header.values[header.id + '.TITLE']).toBe('after');
  } finally {
    invocation.rules.close();
    db.close();
  }
});

test('XF310 detail numeric NULL/empty/zero current and old assignments use detail column conversion', () => {
  const f = fixture('DetailNull');
  const fn = f.functions.find((item) => item.type === 'XF310')!;
  const rules = new RuleExecution(f.db, f.document, fn.id);
  const scope = {
    [f.table.id + '.ID']: 'A',
    [f.table.id + '.EXACT']: '0',
    [f.table.id + '.LABEL']: ' A ',
    [f.table.id + '.DAY']: null,
  };
  try {
    // The function header is a different table: the fixture's table is a detail here.
    const parent = newTable('ParentForDetail', 'Parent');
    parent.fields = [newField('ID', 'ID')];
    f.document.tables.push(parent);
    fn.table = parent.id;
    evaluate(
      rules,
      f,
      fn,
      scope,
      { EXACT: '0', LABEL: ' A ' },
      `
      var cell=${f.table.id}_EXACT;
      if(cell.getValue()!==0 || cell.getOldValue()!==0 || cell.isValueChanged()) throw Error('zero baseline');
      cell.setValue(null); cell.setOldValue(null);
      if(cell.getValue()!=='' || cell.getOldValue()!=='' || cell.isValueChanged()) throw Error('null assignment');
      cell.setValue(0);
      if(cell.getValue()!==0 || !cell.isValueChanged()) throw Error('zero transition');
      cell.setValue(''); cell.setOldValue('');
      if(cell.getValue()!=='' || cell.getOldValue()!=='' || cell.isValueChanged()) throw Error('empty assignment');
      cell.setValue(' 1,234.50 '); cell.setOldValue('1234.5');
      if(cell.getValue()!==1234.5 || cell.getOldValue()!==1234.5 || cell.isValueChanged()) throw Error('formatted float assignment');
      // XFUtility.getStringNumber: only upper-case E takes the DecimalFormat branch.
      for (const [text,number] of [['1E21',1e21],['2.5E-21',2.5e-21],['1e21',121],['2.5e21',2.521],['1e+2',12],['1E+2',100],['badE',0],['1Ebad',0],['1E+',0],['bade',''],['1ebad',1],['1e+',1]]) {
        cell.setValue(text); cell.setOldValue(text);
        if(cell.getValue()!==number || cell.getOldValue()!==number || cell.isValueChanged()) throw Error('case-sensitive number assignment '+text);
      }
      // A lower-case negative exponent leaves an embedded minus; upper-case overflow
      // cannot be represented as a Long/Double value by the source conversion.
      for (const bad of ['2.5e-21','1e-2','1E309']) {
        try { cell.setValue(bad); throw Error('malformed lowercase current accepted '+bad); }
        catch(error) { if(!String(error).includes(bad==='1E309'?'数値範囲':'数値形式')) throw error; }
        try { cell.setOldValue(bad); throw Error('malformed lowercase old accepted '+bad); }
        catch(error) { if(!String(error).includes(bad==='1E309'?'数値範囲':'数値形式')) throw error; }
      }
      cell.setValue('not a number');
      if(cell.getValue()!=='') throw Error('non-numeric assignment');
      try { cell.setOldValue('12..3'); throw Error('malformed old accepted'); }
      catch(error) { if(!String(error).includes('数値形式')) throw error; }
      const text=${f.table.id}_LABEL;
      if(text.getValue()!=='A' || text.getOldValue()!=='A' || text.isValueChanged()) throw Error('literal read trim');
      text.setOldValue(' B '); text.setValue(' B ');
      if(text.getValue()!=='B' || text.getOldValue()!=='B' || text.isValueChanged()) throw Error('literal assignment trim');
      text.setValue(null); text.setOldValue(null);
      if(text.getValue()!==null || text.getOldValue()!=='' || !text.isValueChanged()) throw Error('literal explicit null');
      text.setValue('');
      if(text.getValue()!=='' || text.isValueChanged()) throw Error('literal empty');
      text.setValue('　 A 　');
      if(text.getValue()!=='　 A 　') throw Error('Java trim must preserve Unicode space');
      const date=${f.table.id}_DAY;
      date.setValue(null); date.setOldValue(null);
      if(date.getValue()!=='' || date.getOldValue()!=='' || date.isValueChanged()) throw Error('DATE null');
      const time=${f.table.id}_CLOCK;
      time.setValue(null); time.setOldValue(null);
      if(time.getValue()!==null || time.getOldValue()!=='' || !time.isValueChanged()) throw Error('TIME null');
    `,
    );
  } finally {
    rules.close();
    f.db.close();
  }
});

test('XF310 integer setters use upper-case E only and reject malformed lower-case leftovers', () => {
  const f = fixture('CaseInteger'),
    fn = f.functions.find((item) => item.type === 'XF310')!;
  const parent = newTable('CaseIntegerParent', 'Parent');
  parent.fields = [newField('ID', 'ID')];
  f.document.tables.push(parent);
  fn.table = parent.id;
  const rules = new RuleExecution(f.db, f.document, fn.id),
    id = f.table.id;
  const scope = { [id + '.ID']: 'A', [id + '.COUNT']: '1' };
  try {
    evaluate(
      rules,
      f,
      fn,
      scope,
      { COUNT: '1' },
      `
      const field=${id}_COUNT;
      for (const [text,number] of [['1E3',1000],['1e3',13],['1Ebad',0],['1ebad',1],['bade','']]) {
        field.setValue(text);field.setOldValue(text);
        if(field.getValue()!==number || field.getOldValue()!==number || field.isValueChanged()) throw Error('integer exponent branch '+text);
      }
      for (const bad of ['1e-2','1e+2.3']) {
        try {field.setValue(bad);throw Error('invalid integer current accepted '+bad);}
        catch(error) {if(!String(error).includes('数値形式')) throw error;}
        try {field.setOldValue(bad);throw Error('invalid integer old accepted '+bad);}
        catch(error) {if(!String(error).includes('数値形式')) throw error;}
      }
    `,
    );
  } finally {
    rules.close();
    f.db.close();
  }
});

test('XF310 aggregate update rules observe exact Long transitions and detail literal normalization', () => {
  const prefix = 'DetailConversions',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const detail = document.tables[1]!,
    fn = document.functions.find((item) => item.type === 'XF310')!;
  detail.fields.push({ ...newField('WIDE', 'Wide'), type: 'BIGINT', size: 20 });
  detail.fields.push({ ...newField('MEMO', 'Memo'), type: 'VARCHAR', size: 100 });
  for (const field of detail.fields.slice(-2)) {
    const source = detail.id + '.' + field.id;
    const column = { source, caption: field.name, options: '', visible: true };
    fn.details[0]!.columns.push(column);
    document.functions.find((item) => item.id === prefix + '_TASK_EDIT')!.fields.push(column);
  }
  fn.details[0]!.scripts.push({
    id: 'conversion',
    name: 'conversion',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `
    const wide=${detail.id}_WIDE, memo=${detail.id}_MEMO;
    // XF310 offers dispatch AR and BU together. Only the changed write exercises this guard.
    if(wide.isValueChanged()) {
    if(typeof wide.getValue()!=='number' || wide.getValue()!==9007199254740992 || wide.getOldValue()!==9007199254740992) throw Error('wide update rule guard');
    if(memo.getValue()!=='A' || memo.getOldValue()!=='A' || memo.isValueChanged()) throw Error('detail read trim');
    memo.setValue(' B '); memo.setOldValue(' B ');
    if(memo.getValue()!=='B' || memo.getOldValue()!=='B' || memo.isValueChanged()) throw Error('detail old/current trim');
    memo.setValue(null); memo.setOldValue(null);
    if(memo.getValue()!==null || memo.getOldValue()!=='' || !memo.isValueChanged()) throw Error('detail explicit null');
    memo.setValue('');
    if(memo.getValue()!=='' || memo.isValueChanged()) throw Error('detail empty');
    memo.setValue('B');
    }
  `,
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-detail-conversions-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: '1',
      LABEL: 'task',
      WIDE: '9007199254740992',
      MEMO: ' A ',
    },
  });
  const before = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
  const input = aggregateInput(before);
  input.rows[0]!.values = { WIDE: '9007199254740993' };
  store.writeApplicationAggregate(id, fn.id, input);
  const after = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
  expect(after.rows[0]!.values[detail.id + '.WIDE']).toBe('9007199254740993');
  expect(after.rows[0]!.values[detail.id + '.MEMO']).toBe('B');
});

test('XF310 retains explicit NULL and empty detail values through BR/AR/AS, then a physical reread resets origin', () => {
  const prefix = 'PhaseNull',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const detail = document.tables[1]!,
    fn = document.functions.find((item) => item.type === 'XF310')!;
  detail.fields.push({ ...newField('MEMO', 'Memo'), type: 'VARCHAR', size: 100 });
  const column = { source: detail.id + '.MEMO', caption: 'Memo', options: '', visible: true };
  fn.details[0]!.columns.push(column);
  document.functions.find((item) => item.id === prefix + '_TASK_EDIT')!.fields.push(column);
  fn.details[0]!.scripts.push(
    {
      id: 'null-br',
      name: 'null-br',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      const memo=${detail.id}_MEMO;
      if(instance.getVariant('offerRead')) {
      if(memo.getValue()!=='A' || memo.getOldValue()!=='A') throw Error('physical baseline');
      memo.setValue(null);
      if(memo.getValue()!==null || !memo.isValueChanged()) throw Error('explicit null in BR');
      instance.setVariant('nullPhase','set');
      }
    `,
    },
    {
      id: 'null-ar',
      name: 'null-ar',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      if(!instance.getVariant('offerRead')) instance.setVariant('offerRead',true);
      if(instance.getVariant('nullPhase')==='set') {
        const memo=${detail.id}_MEMO;
        if(memo.getValue()!==null || memo.getOldValue()!=='A' || !memo.isValueChanged()) throw Error('null lost in AR');
        memo.setValue('');
        instance.setVariant('nullPhase','empty');
      }
    `,
    },
    {
      id: 'null-as',
      name: 'null-as',
      event: 'BU',
      phase: 'AS()',
      attributes: {},
      text: `
      if(instance.getVariant('nullPhase')==='empty') {
        const memo=${detail.id}_MEMO;
        if(memo.getValue()!=='' || memo.getOldValue()!=='A' || !memo.isValueChanged()) throw Error('empty lost in AS');
        memo.setValue(' B ');
      }
    `,
    },
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-phase-null-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task', MEMO: 'A' },
  });
  const before = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
  store.writeApplicationAggregate(id, fn.id, aggregateInput(before));
  expect(
    store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' }).rows[0]!.values[
      detail.id + '.MEMO'
    ],
  ).toBe('B');
  // A subsequent invocation must not inherit a prior invocation's explicit-NULL origin.
  const f = fixture('PhysicalNull');
  const detailFn = f.functions.find((item) => item.type === 'XF310')!;
  const parent = newTable('PhysicalParent', 'Parent');
  parent.fields = [newField('ID', 'ID')];
  f.document.tables.push(parent);
  detailFn.table = parent.id;
  const rules = new RuleExecution(f.db, f.document, detailFn.id);
  const scope = { [f.table.id + '.ID']: 'A', [f.table.id + '.LABEL']: null };
  try {
    evaluate(
      rules,
      f,
      detailFn,
      scope,
      { LABEL: null },
      `
      if(${f.table.id}_LABEL.getValue()!=='' || ${f.table.id}_LABEL.getOldValue()!=='') throw Error('physical null read');
      ${f.table.id}_LABEL.setValue(null);
    `,
    );
    detailFn.scripts = [
      {
        id: 'probe',
        name: 'probe',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `
      if(${f.table.id}_LABEL.getValue()!==null) throw Error('rebind changed explicit null');
    `,
      },
    ];
    rules.evaluate(f.table, detailFn, { ID: 'A', LABEL: null }, 'BU', 'AR()', undefined, scope);
    rules.initialize(f.table, { ID: 'A', LABEL: null }, scope, { LABEL: null });
    expect(rules.states(scope)[f.table.id + '_LABEL']!.value).toBeNull();
    detailFn.scripts = [
      {
        id: 'probe',
        name: 'probe',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: `
      if(${f.table.id}_LABEL.getValue()!=='' || ${f.table.id}_LABEL.getOldValue()!=='') throw Error('DB reread did not reset origin');
    `,
      },
    ];
    rules.evaluate(f.table, detailFn, { ID: 'A', LABEL: null }, 'BU', 'AR()', undefined, scope);
  } finally {
    rules.close();
    f.db.close();
  }
});

test('XF310 offer reads DB NULL sentinels but explicit NULL input keeps setter semantics through phases', () => {
  const prefix = 'OfferedNull',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const detail = document.tables[1]!,
    fn = document.functions.find((item) => item.type === 'XF310')!;
  detail.fields.push({ ...newField('MEMO', 'Memo'), type: 'VARCHAR', size: 100 });
  const column = { source: detail.id + '.MEMO', caption: 'Memo', options: '', visible: true };
  fn.details[0]!.columns.push(column);
  document.functions.find((item) => item.id === prefix + '_TASK_EDIT')!.fields.push(column);
  fn.details[0]!.scripts.push(
    {
      id: 'explicit-br',
      name: 'explicit-br',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      const memo=${detail.id}_MEMO, cost=${detail.id}_COST;
      // AR,BU dispatches this BR once on the offer and again on the retained write.
      // The prior AR visit, not either field's change predicate, identifies the write.
      if(instance.getVariant('offerSeen')) {
        if(memo.getValue()!==null || memo.getOldValue()!=='' || !memo.isValueChanged()) throw Error('explicit text NULL input');
        if(cost.getValue()!=='' || cost.getOldValue()!=='0.0' || !cost.isValueChanged()) throw Error('explicit numeric NULL input');
        instance.setVariant('inputSeen',true);
      } else if(memo.getValue()!=='' || cost.getValue()!=='0.0' || memo.isValueChanged() || cost.isValueChanged()) throw Error('physical NULL offer in BR');
    `,
    },
    {
      id: 'explicit-ar',
      name: 'explicit-ar',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      const memo=${detail.id}_MEMO, cost=${detail.id}_COST;
      if(instance.getVariant('offerSeen')) {
        if(!instance.getVariant('inputSeen')) throw Error('explicit NULL write must visit BR');
        if(memo.getValue()!==null || cost.getValue()!=='' || memo.getOldValue()!=='' || cost.getOldValue()!=='0.0') throw Error('explicit NULL lost after offer');
      } else {
        if(memo.getValue()!=='' || cost.getValue()!=='0.0' || memo.isValueChanged() || cost.isValueChanged()) throw Error('physical NULL offer');
        instance.setVariant('offerSeen',true);
      }
    `,
    },
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-offered-null-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task', MEMO: null, COST: null },
  });
  const key = { TENANT: '2026', CODE: 'A' };
  const offered = store.applicationAggregate(id, fn.id, key);
  const input = aggregateInput(offered);
  input.rows[0]!.values = { MEMO: null, COST: null };
  store.writeApplicationAggregate(id, fn.id, input);
  const again = store.applicationAggregate(id, fn.id, key);
  expect(again.rows[0]!.values[detail.id + '.MEMO']).toBeNull();
  expect(again.rows[0]!.values[detail.id + '.COST']).toBeNull();
});

test('XF310 aggregate read/update/create/delete retains old values across rows and rolls back a failed after-rule', () => {
  const prefix = 'AggregateValues',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const header = document.tables[0]!,
    detail = document.tables[1]!;
  const fn = document.functions.find((item) => item.type === 'XF310')!;
  fn.scripts.push({
    id: 'header-value',
    name: 'header-value',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    if(${header.id}_TENANT.value!==2026 || ${header.id}_TENANT.oldValue!==2026 || ${header.id}_TENANT.valueChanged) throw Error('aggregate header baseline');
  `,
  });
  fn.details[0]!.scripts.push({
    id: 'detail-value',
    name: 'detail-value',
    event: 'BU;BC;BD',
    phase: 'BR()',
    attributes: {},
    text: `
    var cost=${detail.id}_COST;
    if(${header.id}_TENANT.value!==2026) throw Error('aggregate header type in detail');
    if(${detail.id}_SEQ.value===1 && cost.oldValue!==1000000000000000000) throw Error('update baseline');
    if(${detail.id}_SEQ.value===2 && (cost.getValue()!=='0.0' || cost.getOldValue()!=='0.0' || cost.isValueChanged())) throw Error('read null baseline');
    if(${detail.id}_SEQ.value===3 && cost.oldValue==='') {
      if(cost.oldValue!=='') throw Error('create baseline');
      cost.setValue(null); cost.setOldValue(null);
      if(cost.getValue()!=='' || cost.getOldValue()!=='' || cost.isValueChanged()) throw Error('detail null assignment');
      cost.setValue(0);
      if(cost.getValue()!==0 || !cost.isValueChanged()) throw Error('detail zero assignment');
      cost.setValue('1.25');
    }
  `,
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-values-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  for (const [seq, cost] of [
    ['1', '999999999999999999.12'],
    ['2', null],
  ])
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq!, LABEL: 'row' + seq, COST: cost! },
    });
  const key = { TENANT: '2026', CODE: 'A' };
  const before = store.applicationAggregate(id, fn.id, key);
  const failed = aggregateInput(before);
  failed.header = { TITLE: 'failed' };
  failed.rows[0]!.values = { LABEL: 'failed' };
  fn.scripts.push({
    id: 'late',
    name: 'late',
    event: 'AU',
    phase: '',
    attributes: {},
    text: "throw Error('after rollback');",
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, document.id);
  const current = store.applicationAggregate(id, fn.id, key);
  Object.assign(failed, { definitionRevision: 2, revision: current.revision });
  failed.rows = current.rows.map((row, index) => ({
    operation: 'update',
    key: row.key,
    revision: row.revision,
    values: index === 0 ? ({ LABEL: 'failed' } as Record<string, string | null>) : {},
  }));
  expect(() => store.writeApplicationAggregate(id, fn.id, failed)).toThrow('after rollback');
  expect(store.applicationAggregate(id, fn.id, key).rows[0]!.values[detail.id + '.LABEL']).toBe(
    'row1',
  );
  fn.scripts.pop();
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, document.id);
  const retry = store.applicationAggregate(id, fn.id, key),
    input = aggregateInput(retry);
  input.header = { TITLE: 'after' };
  input.rows[0]!.values = { LABEL: 'updated' };
  input.rows[1]!.operation = 'delete';
  input.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new', COST: '1.25' } });
  store.writeApplicationAggregate(id, fn.id, input);
  const after = store.applicationAggregate(id, fn.id, key);
  expect(after.rows.map((row) => row.key.SEQ)).toEqual(['1', '3']);
  expect(after.rows[0]!.values[detail.id + '.COST']).toBe('999999999999999999.12');
});

test('direct and held XF200 ADD/COPY/EDIT/DELETE retain typed old values through checkOnly, retry and close', async () => {
  const f = fixture('RecordValues');
  const fn = f.functions.find((item) => item.type === 'XF200')!,
    id = f.table.id;
  fn.scripts.push({
    id: 'create-values',
    name: 'create-values',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: `
    var amount=${id}_EXACT;
    if(!instance.parmMap.containsKey('ID') && amount.getOldValue()!==0) throw Error('new old');
    if(${id}_ID.value==='A' && ${id}_COUNT.value!==42) throw Error('typed copied input');
  `,
  });
  fn.scripts.push({
    id: 'update-values',
    name: 'update-values',
    event: 'BU;BD',
    phase: 'BR()',
    attributes: {},
    text: `
    var n=${id}_COUNT;
    if(n.oldValue!==42 && n.oldValue!==43) throw Error('update/delete old numeric');
    if(n.value!==n.oldValue && !n.isValueChanged()) throw Error('changed numeric');
  `,
  });
  f.db.close();
  f.store.saveApplication(f.id, 1, { formatVersion: 2, documents: [f.document], mappings: [] });
  f.store.applyApplication(f.id, 2, f.document.id);
  f.store.writeApplicationRecord(f.id, fn.id, 'create', {
    definitionRevision: 2,
    values: { ID: 'A', COUNT: '42', EXACT: '1.50', LABEL: 'before' },
  });
  const start = (parameters: Record<string, string | number> = {}) =>
    f.store.startExecution(
      f.id,
      fn.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters },
      'owner',
    );
  const reply = (
    state: Awaited<ReturnType<typeof start>>,
    action: 'copy' | 'edit' | 'check' | 'save' | 'delete',
    values: Record<string, string | null> = {},
  ) =>
    f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, action, values },
      'owner',
    );
  let state = await start();
  expect(state.status, state.error).toBe('waiting');
  state = await reply(state, 'check', {
    [id + '.ID']: 'B',
    [id + '.COUNT']: '42',
    [id + '.EXACT']: '1.50',
  });
  expect(state.status, state.error).toBe('waiting');
  state = await reply(state, 'save');
  expect(state.status, state.error).toBe('completed');
  state = await start({ ID: 'A' });
  state = await reply(state, 'copy');
  expect(state.status, state.error).toBe('waiting');
  state = await reply(state, 'save', { [id + '.ID']: 'C' });
  expect(state.status, state.error).toBe('completed');
  state = await start({ ID: 'A' });
  state = await reply(state, 'edit');
  state = await reply(state, 'check', { [id + '.COUNT']: '43' });
  expect(state.status, state.error).toBe('waiting');
  state = await reply(state, 'save');
  expect(state.status, state.error).toBe('completed');
  state = await start({ ID: 'A' });
  state = await reply(state, 'delete');
  expect(state.pending?.dialog.kind).toBe('option');
  state = await f.store.replyExecution(
    f.id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, choice: 0, values: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  expect(
    f.store
      .applicationList(f.id, f.functions.find((item) => item.type === 'XF100')!.id, {})
      .records.map((row) => row.key.ID),
  ).toEqual(['B', 'C']);
});

test.each(['XF200', 'XF310'] as const)(
  '%s retains typed old values, exact decimals, NULL and isolated row scopes',
  (type) => {
    const f = fixture('Editable' + type);
    const fn = f.functions.find((item) => item.type === type)!;
    const rules = new RuleExecution(f.db, f.document, fn.id);
    const prefix = f.table.id;
    const first = {
      [prefix + '.ID']: 'A',
      [prefix + '.COUNT']: '42',
      [prefix + '.EXACT']: '999999999999999999.99',
      [prefix + '.LABEL']: null,
    };
    const second = {
      [prefix + '.ID']: 'B',
      [prefix + '.COUNT']: null,
      [prefix + '.EXACT']: null,
      [prefix + '.LABEL']: '',
    };
    try {
      evaluate(
        rules,
        f,
        fn,
        first,
        { COUNT: '42', EXACT: '999999999999999999.99', LABEL: null },
        `
        var held=${prefix}_COUNT;
        if(held.value!==42 || held.oldValue!==42 || held.valueChanged) throw Error('typed baseline '+JSON.stringify([held.value,held.oldValue,held.valueChanged,held.definition.type]));
        held.value=43;
        if(!held.isValueChanged() || held.oldValue!==42) throw Error('change transition');
        if(typeof ${prefix}_EXACT.value!=='number' || ${prefix}_EXACT.value!==1000000000000000000) throw Error('decimal getter');
        if(${prefix}_LABEL.value!=='' || ${prefix}_LABEL.oldValue!=='') throw Error('null text');
      `,
      );
      expect(rules.states(first)[prefix + '_EXACT']!.value).toBe('999999999999999999.99');
      evaluate(
        rules,
        f,
        fn,
        second,
        undefined,
        `
        if(${prefix}_COUNT.value!==0 || ${prefix}_COUNT.oldValue!==0) throw Error('null numeric');
        if(held.value!==43 || held.oldValue!==42 || ${prefix}_COUNT===held) throw Error('scope leak');
      `,
      );
      expect(rules.states(first)[prefix + '_COUNT']!.oldValue).toBe('42');
      expect(rules.states(second)[prefix + '_COUNT']!.value).toBeNull();
    } finally {
      rules.close();
      f.db.close();
    }
  },
);
