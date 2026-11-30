import {
  modelerMatrix,
  modelerMatrixKinds,
  type ModelDocument,
  type ModelerMatrixKind,
} from '@xtea/model';
import { StorageError } from './errors';
import { excelWorkbookSheets, type ExcelSheet } from './excel-workbook';

export function exportModelerMatrix(
  document: ModelDocument,
  selection: ModelerMatrixKind | readonly ModelerMatrixKind[],
): Buffer {
  const kinds = typeof selection === 'string' ? [selection] : selection;
  if (!kinds.length || new Set(kinds).size !== kinds.length)
    throw new StorageError('異なるマトリックスを1つ以上選択してください。', 422);
  const sheets = modelerMatrixKinds
    .filter((kind) => kinds.includes(kind))
    .map((kind): ExcelSheet => {
      let matrix: ReturnType<typeof modelerMatrix>;
      try {
        matrix = modelerMatrix(document, kind);
      } catch (error) {
        throw new StorageError(error instanceof Error ? error.message : String(error), 422);
      }
      if (matrix.diagnostics.length)
        throw new StorageError(
          `${matrix.title} を出力できません: ${matrix.diagnostics.join(' / ')}`,
          422,
        );
      // Native POI widths use 1/256 character units and heights use twips.
      const fixed =
        kind === 'flow-task'
          ? [1100, 6000, 6000, 8000]
          : kind === 'task-table'
            ? [1100, 6000, 8000, 4500]
            : [1100, 6000, 12000, 6000];
      const axis = kind === 'task-table' || kind === 'table-function' ? 1400 : 1000;
      const body = { points: 10 } as const;
      return {
        name: matrix.title,
        rowHeight: 15,
        heights: { 0: 125 },
        landscape: true,
        repeatHeader: true,
        widths: matrix.headers.map((_, index) => ((fixed[index] ?? axis) * 7) / 256),
        rows: [
          matrix.headers.map((value, index) => ({
            ...body,
            value,
            align: index === 0 ? 'right' : index < 4 ? 'left' : 'center',
            vertical: index < 4 ? 'center' : 'top',
            rotate: index < 4 ? undefined : 180,
            wrap: false,
          })),
          ...matrix.rows.map((row) =>
            row.map((value, index) => ({
              ...body,
              value: index === 0 ? Number(value) : value,
              align:
                index === 0
                  ? ('right' as const)
                  : index < 4
                    ? ('left' as const)
                    : ('center' as const),
              vertical: index < 4 ? ('top' as const) : ('center' as const),
              wrap: index > 0 && index < 4,
            })),
          ),
        ],
      };
    });
  return excelWorkbookSheets(sheets);
}
