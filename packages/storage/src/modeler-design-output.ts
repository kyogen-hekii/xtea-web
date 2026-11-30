import sharp from 'sharp';
import { encodeWindows932 } from '@xtea/legacy-import';
import {
  designOutputLabels,
  designOutputSheets,
  nativeListHeadings,
  nativeListValues,
  type NativeListKind,
  resolveIOImage,
  assetPath,
  type DesignOutputKind,
  type IOImageKeys,
  type ModelDocument,
  type ProjectAsset,
} from '@xtea/model';
import { StorageError } from './errors';
import { validateAsset } from './project-assets';
import { excelWorkbookSheets, type ExcelSheet } from './excel-workbook';

type Assets = ReadonlyMap<string, ProjectAsset>;
export function modelerIOImage(
  keys: IOImageKeys,
  folder: string,
  assets: Assets,
  target: 'preview' | 'workbook' = 'preview',
) {
  let asset: ProjectAsset | undefined;
  try {
    asset = resolveIOImage(keys, folder, assets, target);
  } catch (cause) {
    throw new StorageError((cause as Error).message, 422);
  }
  if (!asset) return;
  const suffix = asset.path.split('.').at(-1)?.toLowerCase();
  const mime = suffix === 'png' ? 'image/png' : suffix === 'gif' ? 'image/gif' : 'image/jpeg';
  if (asset.kind !== 'image' || asset.mime !== mime)
    throw new StorageError('入出力画像の形式が名前と一致しません: ' + asset.path, 422);
  return validateAsset(asset, true);
}

const csvCell = (value: string) => {
  // CSV readers can treat leading formulas (even after whitespace) as executable.
  const inert = /^(?:\s*[=+\-@]|[\t\r\n])/.test(value) ? "'" + value : value;
  return `"${inert.replaceAll('"', '""')}"`;
};

export async function modelerDesignOutput(
  document: ModelDocument,
  options: {
    kind: DesignOutputKind;
    format: 'csv' | 'xlsx';
    encoding?: 'utf8' | 'cp932';
    listLayout?: 'extended' | 'native';
    group?: string;
    index?: number;
    folder: string;
  },
  getAssets: () => Assets,
) {
  const {
    kind,
    format,
    group,
    index,
    folder,
    encoding = 'utf8',
    listLayout = 'extended',
  } = options;
  if (kind === 'function-design' && !assetPath('image.png', folder))
    throw new StorageError('画像フォルダーは安全なプロジェクト相対パスを指定してください。', 422);
  let sheets;
  try {
    if (listLayout === 'native') {
      if (!Object.hasOwn(nativeListHeadings, kind))
        throw new Error('旧形式の列は一覧にのみ適用できます。');
      sheets = [
        {
          name: designOutputLabels[kind],
          rows: nativeListValues(document, kind as NativeListKind, group).map((values, i) => ({
            values,
            heading: i === 0,
            image: undefined,
          })),
        },
      ];
    } else sheets = designOutputSheets(document, kind, group, index);
  } catch (cause) {
    throw new StorageError((cause as Error).message, 422);
  }
  if (!sheets.length) throw new StorageError('対象の設計がありません。', 422);
  const name = `${designOutputLabels[kind]}.${format}`;
  const assets = sheets.some((s) => s.rows.some((r) => r.image)) ? getAssets() : new Map();
  if (format === 'csv') {
    if (sheets.length !== 1)
      throw new StorageError(
        'CSVの設計書は1件を選択してください。全件はExcelで出力できます。',
        422,
      );
    const chunks: Buffer[] = encoding === 'utf8' ? [Buffer.from('\ufeff')] : [];
    let bytes = chunks[0]?.length ?? 0;
    for (const row of sheets[0]!.rows) {
      const image = row.image && modelerIOImage(row.image, folder, assets, 'workbook');
      const line =
        (image ? ['画像ファイル', image.asset.path] : row.values).map(csvCell).join(',') + '\r\n';
      let encoded: Buffer;
      try {
        encoded = encoding === 'cp932' ? Buffer.from(encodeWindows932(line)) : Buffer.from(line);
      } catch {
        throw new StorageError('CP932に変換できない文字があります。UTF-8を選択してください。', 422);
      }
      bytes += encoded.length;
      if (bytes > 16 * 1024 * 1024)
        throw new StorageError('CSV出力は16MiB以内にしてください。', 422);
      chunks.push(encoded);
    }
    return {
      name,
      mime: `text/csv; charset=${encoding === 'cp932' ? 'Windows-31J' : 'UTF-8'}`,
      bytes: Buffer.concat(chunks, bytes),
    };
  }
  const rendered: ExcelSheet[] = [];
  const dimensions = new Map<string, { width: number; height: number }>();
  for (const sheet of sheets) {
    const widths = Array.from(
      {
        length: Math.max(
          8,
          sheet.rows.reduce((n, r) => Math.max(n, r.values.length), 0),
        ),
      },
      () => 150,
    );
    const rows: ExcelSheet['rows'] = [],
      heights: NonNullable<ExcelSheet['heights']> = {},
      merges: string[] = [];
    for (const row of sheet.rows) {
      const selected = row.image && modelerIOImage(row.image, folder, assets, 'workbook');
      if (selected) {
        const { asset, bytes } = selected;
        let size = dimensions.get(asset.path);
        if (!size) {
          try {
            const image = sharp(bytes, { limitInputPixels: 16_000_000 });
            const { width, height } = await image.metadata();
            if (!width || !height || width * height > 16_000_000) throw new Error();
            // Header signatures alone do not establish that the image will render.
            await image.stats();
            size = { width, height };
          } catch {
            throw new StorageError('入出力画像をデコードできません: ' + asset.path, 422);
          }
          dimensions.set(asset.path, size);
        }
        let columns = Math.min(8, Math.max(1, Math.ceil(size.width / 150)));
        while (columns > 1 && ((150 * columns * size.height) / size.width) * 0.75 > 409) columns--;
        const height = ((150 * columns * size.height) / size.width) * 0.75;
        if (height > 409)
          throw new StorageError('入出力画像がExcelの行に収まりません: ' + asset.path, 422);
        heights[rows.length] = Math.max(1, height);
        rows.push([
          {
            value: null,
            image: { bytes, format: asset.mime === 'image/png' ? 'png' : 'jpeg', columns },
          },
        ]);
      } else if (row.image && row.values[0]) {
        // Preserve every line; a single Excel row cannot grow indefinitely.
        for (const line of row.values[0].split('\n')) {
          merges.push(`A${rows.length + 1}:H${rows.length + 1}`);
          rows.push([{ value: line }]);
        }
      } else rows.push(row.values.map((value) => ({ value, heading: row.heading })));
    }
    rendered.push({ name: sheet.name, rows, widths, heights, merges });
  }
  return {
    name,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes: excelWorkbookSheets(rendered),
  };
}
