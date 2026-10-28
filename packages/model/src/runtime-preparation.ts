import {
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ModelScript,
} from './application';
import { functionDefinitionProblems } from './function-definitions';
import { reportDefinition } from './report-definition';
import { headerDetailReportDefinition } from './header-detail-report';
import { batchConfiguration } from './batch-grouping';
import type { ModelMenu } from './menu';

export type PreparedFunction = {
  fn: ModelFunction;
  kind:
    | 'script'
    | 'list'
    | 'batch'
    | 'record'
    | 'report'
    | 'header'
    | 'aggregate'
    | 'header-report';
  scripts?: ModelScript[];
  report?: ReturnType<typeof reportDefinition>;
  headerReport?: ReturnType<typeof headerDetailReportDefinition>;
};
type Adapter = (document: ModelDocument, fn: ModelFunction) => PreparedFunction;
/** The Web has no reusable Swing instances. Prepare immutable definitions, never a VM,
 * record set, invocation parameters, user attributes, output bytes or execution log. */
const adapters: Record<string, Adapter> = {
  XF000: (_document, fn) => ({
    fn,
    kind: 'script',
    scripts: fn.scripts.filter(
      (script) => script.event === 'execute' && script.attributes.Hold !== 'T',
    ),
  }),
  XF100: (_document, fn) => ({ fn, kind: 'list' }),
  XF110: (_document, fn) => ({ fn, kind: 'batch' }),
  XF200: (_document, fn) => ({ fn, kind: 'record' }),
  XF290: (document, fn) => ({ fn, kind: 'report', report: reportDefinition(document, fn) }),
  XF300: (_document, fn) => ({ fn, kind: 'header' }),
  XF310: (_document, fn) => ({ fn, kind: 'aggregate' }),
  XF390: (document, fn) => {
    const headerReport = headerDetailReportDefinition(document, fn);
    return { fn, kind: 'header-report', report: headerReport.definition, headerReport };
  },
};
export type PreloadDiagnostic = {
  functionId: string;
  status: 'missing' | 'unsupported' | 'failed';
  message: string;
};
export type MenuPreparation = {
  skipped: boolean;
  requested: string[];
  prepared: { functionId: string; type: string }[];
  diagnostics: PreloadDiagnostic[];
};

/** Session.java:1220–1227 uses StringTokenizer, not a whitespace-normalizing list.
 * Empty tokens are ignored; exact references are deduplicated across selected menus. */
export function menuPreloadReferences(
  document: ModelDocument,
  menus: readonly ModelMenu[] = document.menus,
): string[] {
  return [
    ...new Set(
      menus.flatMap((menu) =>
        (menu.attributes?.FunctionsToBeLoaded ?? '').split(';').filter(Boolean),
      ),
    ),
  ];
}

/** Owned by one immutable, applied document version. Draft/editor objects must never
 * be shared with this registry. Failed preparation does not enter the success map. */
export class FunctionPreparation {
  private prepared = new Map<string, PreparedFunction>();
  readonly summary: MenuPreparation;
  constructor(
    readonly document: ModelDocument,
    menus: readonly ModelMenu[] = document.menus,
  ) {
    const requested = menuPreloadReferences(document, menus);
    this.summary = {
      skipped: document.attributes.WebSkipPreload === 'T',
      requested,
      prepared: [],
      diagnostics: [],
    };
    if (!this.summary.skipped)
      for (const functionId of requested) {
        const result = this.prepare(functionId);
        if ('status' in result) this.summary.diagnostics.push(result);
        else this.summary.prepared.push({ functionId, type: result.fn.type });
      }
  }
  /** This is NOT an authorization decision. Callers must check the current grant
   * and delegated authority before launch or child calls; preparation is only a
   * read-only performance/configuration operation. */
  prepare(functionId: string): PreparedFunction | PreloadDiagnostic {
    const cached = this.prepared.get(functionId);
    if (cached) return cached;
    const matches = this.document.functions.filter((fn) => fn.id === functionId);
    if (!matches.length)
      return { functionId, status: 'missing', message: '機能定義なし: ' + functionId };
    if (matches.length !== 1)
      return { functionId, status: 'failed', message: '機能IDが重複しています: ' + functionId };
    const fn = matches[0]!;
    const adapter = Object.hasOwn(adapters, fn.type) ? adapters[fn.type] : undefined;
    if (!adapter)
      return { functionId, status: 'unsupported', message: '未対応の機能タイプ: ' + fn.type };
    try {
      const problems = functionDefinitionProblems(this.document, fn);
      if (problems.length) throw new Error(problems.map((problem) => problem.message).join('\n'));
      if (fn.type !== 'XF000') {
        const table = this.document.tables.find((table) => table.id === fn.table);
        if (!table) throw new Error('使用するテーブルが見つかりません: ' + fn.table);
        // XF310's imported root Columns are compatibility twins of Detail.columns,
        // not header fields (XF310.java:823–839). Match ordinary runtime ownership;
        // the canonical detail columns are validated against their own table below.
        const columns = ['XF310', 'XF390'].includes(fn.type) ? [] : fn.columns;
        for (const field of [...fn.fields, ...columns, ...fn.filters])
          if (!sourceField(this.document, table, field.source))
            throw new Error('項目の参照先がありません: ' + field.source);
        // BatchFields use BatchTable and its references, never PrimaryTable
        // (XF110_SubList.java:546–584). Share canonical/native fallback validation.
        if (fn.type === 'XF110') batchConfiguration(this.document, fn);
        for (const detail of fn.details) {
          const target = this.document.tables.find((table) => table.id === detail.table);
          if (!target) throw new Error('明細テーブルが見つかりません: ' + detail.table);
          for (const field of [...detail.columns, ...detail.filters])
            if (!sourceField(this.document, target, field.source))
              throw new Error('明細項目の参照先がありません: ' + field.source);
        }
      }
      const result = adapter(this.document, fn);
      this.prepared.set(functionId, result);
      return result;
    } catch (error) {
      return {
        functionId,
        status: 'failed',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
  /** Failed preload is advisory. Ordinary dispatch keeps its existing validation and
   * errors, rather than poisoning the session or rejecting an otherwise runnable call. */
  resolve(functionId: string): ModelFunction | undefined {
    const result = this.prepare(functionId);
    return 'status' in result
      ? this.document.functions.find((fn) => fn.id === functionId)
      : result.fn;
  }
}
