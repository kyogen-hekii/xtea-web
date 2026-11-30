import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { legacyDataExportSchema, LEGACY_DATA_FILE_LIMIT } from '@xtea/model';

// The source must be an offline snapshot. Hash it before/after; Derby only boots a fresh copy.
function snapshotHash(directory: string): string {
  const entries: [string, string][] = [];
  function visit(path: string, prefix = '') {
    for (const name of readdirSync(path).sort()) {
      const full = join(path, name);
      const entry = lstatSync(full);
      if (entry.isSymbolicLink()) throw new Error('DBコピー内のリンクには対応していません。');
      if ((name === 'db.lck' || name === 'dbex.lck') && !process.argv.includes('--archived-locks'))
        throw new Error(
          'ロックファイルがあります。停止済みDBを使ってください。原本ZIPに残った古いロックに限り --archived-locks で取り出せます。',
        );
      if (entry.isDirectory()) visit(full, prefix + name + '/');
      else
        entries.push([
          prefix + name,
          createHash('sha256').update(readFileSync(full)).digest('hex'),
        ]);
    }
  }
  visit(directory);
  return createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
const [databaseArg, definitionArg, outputArg, ...options] = process.argv.slice(2);
const assetOption = options.find((option) => option.startsWith('--assets='));
if (options.some((option) => option !== '--archived-locks' && option !== assetOption))
  throw new Error('Use --assets=<asset-array.json> for explicitly selected project attachments.');
if (!databaseArg || !definitionArg || !outputArg)
  throw new Error('Usage: npm run legacy:export -- <offline-db> <runtime.xeaf> <output.json>');
const database = resolve(databaseArg),
  definition = resolve(definitionArg),
  output = resolve(outputArg);
const outputRelative = relative(database, output);
if (outputRelative === '' || (!outputRelative.startsWith('..') && !isAbsolute(outputRelative)))
  throw new Error('出力先は元のDBフォルダの外に指定してください。');
const javaHome = process.env.XTEA_JAVA_HOME,
  derbyJar = process.env.XTEA_DERBY_JAR;
if (!javaHome || !derbyJar)
  throw new Error('XTEA_JAVA_HOME と XTEA_DERBY_JAR を指定してください。');
if (!existsSync(join(database, 'service.properties')))
  throw new Error('Derby DBのフォルダを指定してください。');
if (existsSync(output)) throw new Error('出力先が存在します。別のファイル名を指定してください。');
const hash = snapshotHash(database);
const definitionHash = createHash('sha256').update(readFileSync(definition)).digest('hex');
const work = mkdtempSync(join(tmpdir(), 'xtea-derby-export-'));
cpSync(database, join(work, 'db'), { recursive: true, errorOnExist: true });
if (snapshotHash(join(work, 'db')) !== hash) throw new Error('DBコピーの照合に失敗しました。');
function run(command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd: work, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('Javaの取り出し処理に失敗しました。');
}
const extension = process.platform === 'win32' ? '.exe' : '';
run(join(javaHome, 'bin', 'javac' + extension), [
  '-encoding',
  'UTF-8',
  '-d',
  work,
  fileURLToPath(new URL('./legacy-export/ExportXteaData.java', import.meta.url)),
]);
run(join(javaHome, 'bin', 'java' + extension), [
  '-cp',
  work + (process.platform === 'win32' ? ';' : ':') + resolve(derbyJar),
  'ExportXteaData',
  join(work, 'db'),
  definition,
  join(work, 'export.json'),
  hash,
]);
if (snapshotHash(database) !== hash)
  throw new Error('元のDBが処理中に変更されました。出力を中止しました。');
let bytes = readFileSync(join(work, 'export.json'));
if (bytes.length > LEGACY_DATA_FILE_LIMIT)
  throw new Error('現在の取り込み上限10MBを超えています。出力を中止しました。');
const json = JSON.parse(bytes.toString('utf8'));
if (assetOption) {
  const manifest = readFileSync(resolve(assetOption.slice('--assets='.length)));
  if (manifest.length > LEGACY_DATA_FILE_LIMIT) throw new Error('添付一覧が10MBを超えています。');
  json.assets = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifest));
}
const data = legacyDataExportSchema.parse(json);
if (assetOption) bytes = Buffer.from(JSON.stringify(data) + '\n');
if (bytes.length > LEGACY_DATA_FILE_LIMIT)
  throw new Error('添付を含む取り込み上限10MBを超えています。出力を中止しました。');
if (
  data.source.definitionSha256 !== definitionHash ||
  createHash('sha256').update(readFileSync(definition)).digest('hex') !== definitionHash
)
  throw new Error('実行仕様が処理中に変更されました。出力を中止しました。');
mkdirSync(dirname(output), { recursive: true });
writeFileSync(output, bytes, { flag: 'wx' });
console.log(
  JSON.stringify(
    {
      output,
      snapshotSha256: hash,
      workCopy: work,
      tables: data.tables.map((table) => ({ name: table.name, rows: table.rows.length })),
    },
    null,
    2,
  ),
);
