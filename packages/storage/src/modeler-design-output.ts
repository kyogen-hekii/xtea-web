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
  type DesignOutputSheet,
  type DesignOutputRow,
  type IOImageKeys,
  type ModelDocument,
  type ProjectAsset,
} from '@xtea/model';
import { StorageError } from './errors';
import { validateAsset } from './project-assets';
import { excelColumn, excelWorkbook, type ExcelSheet } from './excel-workbook';
import { renderModelerCanvas } from './modeler-canvas-image';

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

function workbookImage(row: DesignOutputRow, folder: string, assets: Assets) {
  const capture = row.image && modelerIOImage(row.image, folder, assets, 'workbook');
  if (capture || !row.webpageImage || !/\.(?:png|jpe?g)$/i.test(row.webpageImage)) return capture;
  const path = assetPath(row.webpageImage);
  if (!path) return;
  const asset = assets.get(path);
  if (!asset) return;
  const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
  if (asset.kind !== 'image' || asset.mime !== mime)
    throw new StorageError('Webページ画像の形式が名前と一致しません: ' + path, 422);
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
    roleId?: string;
    index?: number;
    folder: string;
  },
  getAssets: () => Assets,
) {
  const {
    kind,
    format,
    group,
    roleId,
    index,
    folder,
    encoding = 'utf8',
    listLayout = 'extended',
  } = options;
  if (kind === 'function-design' && !assetPath('image.png', folder))
    throw new StorageError('画像フォルダーは安全なプロジェクト相対パスを指定してください。', 422);
  let sheets: DesignOutputSheet[];
  try {
    if (listLayout === 'native') {
      if (!Object.hasOwn(nativeListHeadings, kind))
        throw new Error('旧形式の列は一覧にのみ適用できます。');
      sheets = [
        {
          name: designOutputLabels[kind],
          rows: nativeListValues(document, kind as NativeListKind, group, index, roleId).map(
            (values, i) => ({
              values,
              heading: i === 0,
              image: undefined,
            }),
          ),
        },
      ];
    } else sheets = designOutputSheets(document, kind, group, index, format === 'xlsx');
  } catch (cause) {
    throw new StorageError((cause as Error).message, 422);
  }
  if (!sheets.length) throw new StorageError('対象の設計がありません。', 422);
  const name = `${designOutputLabels[kind]}.${format}`;
  const assets = sheets.some((s) => s.rows.some((r) => r.image || r.webpageImage))
    ? getAssets()
    : new Map();
  if (format === 'csv') {
    if (sheets.length !== 1)
      throw new StorageError(
        'CSVの設計書は1件を選択してください。全件はExcelで出力できます。',
        422,
      );
    const chunks: Buffer[] = encoding === 'utf8' ? [Buffer.from('\ufeff')] : [];
    let bytes = chunks[0]?.length ?? 0;
    for (const row of sheets[0]!.rows) {
      const image = workbookImage(row, folder, assets);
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
  let canvasPixels = 0;
  for (const sheet of sheets) {
    const widths = sheet.printLabel
      ? Array.from({ length: 9 }, (_, i) =>
          i === 0
            ? (1100 * 7) / 256
            : i === 1 || (i === 3 && kind === 'table-design')
              ? (4100 * 7) / 256
              : 63,
        )
      : Array.from(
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
      const selected = workbookImage(row, folder, assets);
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
        const cumulative = widths.map((_, i) =>
          widths.slice(0, i + 1).reduce((n, width) => n + width, 0),
        );
        let columns = cumulative.findIndex((width) => width >= size.width) + 1 || widths.length;
        const heightFor = (n: number) => ((cumulative[n - 1]! * size!.height) / size!.width) * 0.75;
        while (columns > 1 && heightFor(columns) > 409) columns--;
        const height = heightFor(columns);
        if (height > 409)
          throw new StorageError('入出力画像がExcelの行に収まりません: ' + asset.path, 422);
        heights[rows.length] = Math.max(1, height);
        rows.push([
          {
            value: null,
            image: { bytes, format: asset.mime === 'image/png' ? 'png' : 'jpeg', columns },
          },
        ]);
      } else if (row.styledCanvas) {
        const art = renderModelerCanvas(document, row.styledCanvas);
        let anchorWidth = 0;
        let columns = 0;
        for (const width of widths) {
          anchorWidth += width;
          columns++;
          if (anchorWidth >= art.width) break;
        }
        const outputWidth = Math.max(1, Math.floor(anchorWidth));
        const outputHeight = Math.max(
          1,
          Math.min(544, Math.round((art.height * outputWidth) / art.width)),
        );
        canvasPixels += outputWidth * outputHeight;
        if (canvasPixels > 16_000_000)
          throw new StorageError('設計キャンバスの画像容量が上限を超えています。', 422);
        let bytes: Buffer;
        try {
          bytes = await sharp(art.bytes, { limitInputPixels: 25_000_000 })
            .resize({
              width: outputWidth,
              height: outputHeight,
              fit: 'contain',
              background: '#ffffff',
            })
            .png()
            .toBuffer();
        } catch {
          throw new StorageError('設計キャンバスを画像に変換できません。', 422);
        }
        heights[rows.length] = outputHeight * 0.75;
        rows.push([{ value: null, image: { bytes, format: 'png', columns } }]);
        // Retain a searchable transcript as well as the styled drawing.
        for (const line of row.values[0]!.split('\n')) {
          merges.push(`A${rows.length + 1}:${excelColumn(widths.length - 1)}${rows.length + 1}`);
          rows.push([{ value: line }]);
        }
      } else if ((row.image || row.webpageImage) && row.values[0]) {
        // Preserve every line; a single Excel row cannot grow indefinitely.
        for (const line of row.values[0].split('\n')) {
          merges.push(`A${rows.length + 1}:${excelColumn(widths.length - 1)}${rows.length + 1}`);
          rows.push([{ value: line }]);
        }
      } else {
        for (const [start, end] of row.spans ?? [])
          merges.push(
            `${excelColumn(start)}${rows.length + 1}:${excelColumn(end)}${rows.length + 1}`,
          );
        if (row.section) heights[rows.length] = 22;
        const columns = Math.max(row.values.length, ...(row.spans ?? []).map(([, end]) => end + 1));
        rows.push(
          Array.from({ length: columns }, (_, i) => ({
            value: i === 0 && row.sequence ? Number(row.values[i]) : (row.values[i] ?? null),
            heading: row.heading || row.strong?.includes(i),
            color: row.section ? 'white' : undefined,
            fill: row.section ? 'dark' : row.heading ? 'gray' : 'none',
            points: sheet.printLabel ? (row.section ? 12 : 10) : undefined,
          })),
        );
      }
    }
    rendered.push({
      name: sheet.name,
      rows,
      widths,
      heights,
      merges,
      printLabel: sheet.printLabel,
      ...(sheet.printLabel ? { rowHeight: 15, landscape: true } : {}),
    });
  }
  return {
    name,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    bytes: excelWorkbook(rendered),
  };
}
