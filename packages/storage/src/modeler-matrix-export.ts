import { modelerMatrix, type ModelDocument, type ModelerMatrixKind } from '@xtea/model';
import { StorageError } from './errors';
import { excelWorkbook } from './excel-workbook';

export function exportModelerMatrix(document: ModelDocument, kind: ModelerMatrixKind): Buffer {
  let matrix: ReturnType<typeof modelerMatrix>;
  try {
    matrix = modelerMatrix(document, kind);
  } catch (error) {
    throw new StorageError(error instanceof Error ? error.message : String(error), 422);
  }
  if (matrix.diagnostics.length)
    throw new StorageError('マトリックスを出力できません: ' + matrix.diagnostics.join(' / '), 422);
  return excelWorkbook({
    name: matrix.title,
    widths: matrix.headers.map((_, index) => (index === 0 ? 45 : index < 4 ? 175 : 125)),
    rows: [
      matrix.headers.map((value) => ({ value, heading: true })),
      ...matrix.rows.map((row) =>
        row.map((value, index) => ({
          value,
          align: index >= 4 ? ('center' as const) : ('left' as const),
        })),
      ),
    ],
  });
}
