import { CreateTableSyntaxError, type CreateTableTypeReader } from './sql-ddl';

// Modeler design import profile (DialogImportSQL.java:109–238), not the E18
// executable dialect. Keep distinct physical types distinct in the design.
export const modelerSqlType: CreateTableTypeReader = (tokens, start) => {
  const first = tokens[start]?.toUpperCase();
  if (!first) return;
  let at = start + 1;
  const fail = (text: string): never => {
    throw new CreateTableSyntaxError(text, at);
  };
  const take = (text: string) => tokens[at]?.toUpperCase() === text && ++at > 0;
  const integer = () => {
    if (!/^\d+$/.test(tokens[at] ?? '')) fail('型の桁数には整数が必要です。');
    return Number(tokens[at++]);
  };
  let type = first;
  let size = 0;
  let scale = 0;
  let expression: string | undefined;
  const largeObject = (at: number) =>
    tokens[at]?.toUpperCase() === 'LARGE' && tokens[at + 1]?.toUpperCase() === 'OBJECT';
  if (['BINARY', 'CHARACTER', 'CHAR', 'NCHAR'].includes(first) && largeObject(at)) {
    type = first === 'BINARY' ? 'BLOB' : first === 'NCHAR' ? 'NCLOB' : 'CLOB';
    at += 2;
  } else if (
    first === 'NATIONAL' &&
    ['CHAR', 'CHARACTER'].includes(tokens[at]?.toUpperCase() ?? '') &&
    largeObject(at + 1)
  ) {
    type = 'NCLOB';
    at += 3;
  } else if (['TIME', 'TIMESTAMP', 'DATETIME'].includes(first)) {
    if (take('(')) {
      size = integer();
      if (!take(')') || size < 1 || size > 9)
        fail('明示的な時刻の小数秒精度は1〜9です（0は未指定と区別できません）。');
    }
    if (first !== 'DATETIME' && ['WITH', 'WITHOUT'].includes(tokens[at]?.toUpperCase() ?? '')) {
      const zoned = take('WITH');
      if (!zoned) take('WITHOUT');
      if (!take('TIME') || !take('ZONE')) fail('TIME ZONE が必要です。');
      if (zoned) type = first === 'TIME' ? 'TIMETZ' : 'TIMESTAMPTZ';
    }
  } else if (first === 'LONG') {
    if (take('VARCHAR')) {
      type = 'LONG VARCHAR';
      size = 1_000_000;
    } else if (take('VARBINARY')) type = 'LONG VARBINARY';
    else fail('LONG VARCHAR または LONG VARBINARY が必要です。');
    if (type === 'LONG VARCHAR' && take('FOR')) {
      if (!take('BIT') || !take('DATA')) fail('FOR BIT DATA が必要です。');
      type = 'LONG VARCHAR FOR BIT DATA';
    }
  } else if (
    [
      'CHAR',
      'VARCHAR',
      'CHARACTER',
      'NATIONAL',
      'NCHAR',
      'NVARCHAR',
      'NVARCHAR2',
      'VARCHAR2',
      'RAW',
      'BINARY',
      'VARBINARY',
    ].includes(first)
  ) {
    if (first === 'CHARACTER') type = take('VARYING') ? 'VARCHAR' : 'CHAR';
    if (first === 'NATIONAL') {
      if (!take('CHARACTER') && !take('CHAR')) fail('NATIONAL CHAR[ACTER] が必要です。');
      type = take('VARYING') ? 'NVARCHAR' : 'NCHAR';
    } else if (first === 'NCHAR' && take('VARYING')) type = 'NVARCHAR';
    const defaultSize = type === 'VARCHAR' && first === 'VARCHAR' ? 100 : 0;
    size = ['CHAR', 'NCHAR', 'BINARY'].includes(type) ? 1 : defaultSize;
    if (take('(')) {
      size = integer();
      const unit = tokens[at]?.toUpperCase();
      if ((first === 'CHAR' || first === 'VARCHAR2') && (unit === 'CHAR' || unit === 'BYTE')) {
        at++;
        expression = `${type}(${size} ${unit})`;
      }
      if (!take(')')) fail('文字単位・バイナリ型の修飾または桁数が未対応です。');
    }
    if (size < 1 || size > 1_000_000) fail('型の長さは1〜1000000です。');
    if (['CHAR', 'VARCHAR'].includes(type) && take('FOR')) {
      if (expression) fail('文字単位と FOR BIT DATA の併用は未対応です。');
      if (!take('BIT') || !take('DATA')) fail('FOR BIT DATA が必要です。');
      type += ' FOR BIT DATA';
    }
  } else if (
    [
      'INT',
      'INT2',
      'INT4',
      'INT8',
      'TINYINT',
      'MEDIUMINT',
      'SMALLINT',
      'INTEGER',
      'BIGINT',
    ].includes(first)
  ) {
    type =
      first === 'INT2'
        ? 'SMALLINT'
        : first === 'INT8'
          ? 'BIGINT'
          : ['INT', 'INT4'].includes(first)
            ? 'INTEGER'
            : first;
    size = { TINYINT: 3, SMALLINT: 5, MEDIUMINT: 7, INTEGER: 10, BIGINT: 19 }[type]!;
    if (take('(')) {
      const width = integer();
      if (!take(')') || width < 1 || width > 255) fail('整数表示幅は1〜255です。');
      // MySQL display width is not column capacity. Don't reinterpret it as precision.
    }
  } else if (['NUMBER', 'DEC', 'FLOAT'].includes(first)) {
    type = first === 'DEC' ? 'DECIMAL' : first;
    size = type === 'FLOAT' ? 0 : 38;
    if (take('(')) {
      size = integer();
      if (type !== 'FLOAT' && take(',')) scale = integer();
      if (!take(')')) fail('未対応の型修飾または桁数です。');
      if (size < 1 || size > (type === 'FLOAT' ? 126 : 38) || scale > size)
        fail('型の桁数・小数桁が範囲外です。');
    } else if (type === 'NUMBER')
      fail('無制約の NUMBER は表現できません。精度を指定してください。');
  } else if (
    [
      'BOOLEAN',
      'BOOL',
      'BLOB',
      'CLOB',
      'BYTEA',
      'TINYBLOB',
      'MEDIUMBLOB',
      'LONGBLOB',
      'TINYTEXT',
      'MEDIUMTEXT',
      'LONGTEXT',
      'NCLOB',
      'IMAGE',
      'NTEXT',
    ].includes(first)
  ) {
    if (first === 'BOOL') type = 'BOOLEAN';
  } else if (
    ['ENUM', 'SET', 'BIT', 'SERIAL', 'BIGSERIAL', 'SMALLSERIAL', 'MONEY'].includes(first)
  ) {
    throw new CreateTableSyntaxError(
      '値域・自動採番・エンジン固有の型を表現できません: ' + first,
      start,
    );
  } else return;
  return { type, size, scale, end: at, expression };
};
