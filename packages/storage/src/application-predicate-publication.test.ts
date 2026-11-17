import { expect, test } from 'vitest';
import {
  computedBinaryExpressions,
  computedBinaryFixture,
} from '../../../tests/fixtures/sql-computed-binary';
import {
  binaryOperandRefusals,
  binaryResolvedComputedRefusals,
  binaryWildcardRefusals,
} from '../../../tests/fixtures/sql-binary-boundary';
import { incompatibleBlobCases } from '../../../tests/fixtures/sql-r11-cases';
import {
  wildcardOrderRefusals,
  wildcardOrderControls,
} from '../../../tests/fixtures/sql-wildcard-order';
import {
  multipleVolatilePredicates,
  volatileDefault,
} from '../../../tests/fixtures/sql-volatile-order';
import {
  regenerableQueryCases,
  regenerationPayloads,
} from '../../../tests/fixtures/sql-regeneration';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import type { SqlCompatibilityContext } from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';

function setup(native: boolean, empty = true, longBinary: boolean | string = false) {
  const root = mkdtempSync(join(tmpdir(), 's30-publication-'));
  const store = new ProjectStore(root),
    id = store.create({ name: 'SQL publication' }).id;
  let definition = headerDetailFixture('PredicateScopes');
  const source = definition.documents[0]!;
  if (longBinary)
    source.tables.forEach((table) =>
      table.fields.push({
        ...newField('L', 'Long bytes'),
        type: typeof longBinary === 'string' ? longBinary : 'LONG VARCHAR FOR BIT DATA',
        size: 8,
      }),
    );
  source.tables[1]!.references[0]!.enforce = false;
  if (native || longBinary) {
    source.groups = [{ id: 'scope', name: 'Scope' }];
    source.tables.forEach((table) => {
      table.group = 'scope';
    });
    source.functions.forEach((fn) => {
      fn.group = 'scope';
      fn.buttons = [];
      fn.details.forEach((detail) => {
        detail.buttons = [];
      });
    });
  }
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'NativeScopes',
      files: [
        {
          name: 'scopes.xeaf',
          base64: Buffer.from(exportLegacyDocumentXml(source)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
    );
  }
  const document = definition.documents[0]!;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  if (!empty)
    store.writeApplicationRecord(id, 'PredicateScopes_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'Preserve every value' },
    });
  const snapshot = () => {
    const db = openDatabase(join(root, id, 'data.sqlite3'));
    try {
      const schema = db
        .prepare(
          "SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name",
        )
        .all();
      const rows = Object.fromEntries(
        schema
          .filter((row) => row.type === 'table')
          .map((row) => {
            const statement = db.prepare('SELECT * FROM ' + quote(String(row.name)));
            statement.setReadBigInts(true);
            return [String(row.name), statement.all()];
          }),
      );
      return { schema, rows, backups: readdirSync(join(root, id, 'backups')).sort() };
    } finally {
      db.close();
    }
  };
  return {
    root,
    store,
    id,
    definition,
    document,
    snapshot,
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
const scopes: [string, (doc: ModelDocument, sql: string) => void][] = [
  [
    'function',
    (doc, sql) => {
      doc.functions[0]!.attributes.FixedWhere = sql;
    },
  ],
  [
    'header',
    (doc, sql) => {
      doc.functions[5]!.attributes.HeaderFixedWhere = sql;
    },
  ],
  [
    'native detail',
    (doc, sql) => {
      doc.functions[5]!.attributes.DetailFixedWhere = sql;
    },
  ],
  [
    'detail',
    (doc, sql) => {
      doc.functions[1]!.details[0]!.attributes.FixedWhere = sql;
    },
  ],
  [
    'candidate',
    (doc, sql) => {
      doc.functions[5]!.addRowList = {
        table: doc.tables[1]!.id,
        columns: [],
        filters: [],
        buttons: [],
        mapping: [],
        headerMapping: [],
        fixedWhere: sql,
        orderBy: '',
        attributes: {},
      };
    },
  ],
  [
    'reference',
    (doc, sql) => {
      doc.tables[1]!.references[0]!.attributes.FixedWhere = sql;
    },
  ],
];
test.each(
  [false, true].flatMap((native) => ['BINARY', 'BLOB'].map((family) => ({ native, family }))),
)(
  'RV12/13 $family join order/ambiguity retains editable atomic scopes imported=$native',
  ({ native, family }) => {
    const f = setup(native, false, family);
    try {
      let revision = 1;
      const from = f.document.tables[0]!.id;
      const relations: Record<string, string> = {
        F: `(SELECT L AS B,1 AS ID,2 AS K,TITLE AS A FROM ${from})`,
        G: `(SELECT 2 AS K,1 AS ID,TITLE AS Z FROM ${from})`,
        H: `(SELECT 2 AS K,TITLE AS W FROM ${from})`,
      };
      const adapt = (sql: string) =>
        sql.replace(
          /(\b(?:FROM|JOIN)\s+|,\s*)([FGH])(?:\s+([a-z]))?\b(?!\.)/g,
          (_match, prefix, name, alias) => prefix + relations[name] + ' ' + (alias ?? name),
        );
      for (const { sql: text, reason } of wildcardOrderRefusals) {
        const sql = adapt(text);
        for (const [, mutate] of scopes) mutate(f.document, sql);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition),
          issues = saved.issues.filter((issue) => issue.code === 'sql-predicate'),
          message = reason === 'binary' ? /D16\(a\).*区分1.*位置/s : /ORDER BY.*曖昧.*位置/s;
        expect(issues.length, text).toBeGreaterThanOrEqual(6);
        expect(
          issues.every((issue) => message.test(issue.message)),
          JSON.stringify(issues),
        ).toBe(true);
        const before = f.snapshot();
        expect(
          f.store.planApplication(f.id, f.document.id).blockingIssues.length,
        ).toBeGreaterThanOrEqual(6);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          reason === 'binary' ? 'D16(a)' : '曖昧',
        );
        expect(f.snapshot()).toEqual(before);
        const state = new ProjectStore(f.root).application(f.id);
        expect(state.definition).toEqual(saved.definition);
        expect(state.activeRevision).toBe(1);
        expect(exportLegacyDocumentXml(state.definition.documents[0]!)).toContain(family);
      }
      for (const text of wildcardOrderControls) {
        for (const [, mutate] of scopes) mutate(f.document, adapt(text));
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        expect(
          saved.issues.filter((issue) => issue.code === 'sql-predicate'),
          text,
        ).toEqual([]);
        expect(new ProjectStore(f.root).application(f.id).activeRevision).toBe(1);
      }
    } finally {
      f.close();
    }
  },
);

test.each(
  [false, true].flatMap((native) => ['BINARY', 'BLOB'].map((family) => ({ native, family }))),
)(
  'RV10 $family wildcard refusal keeps every publication scope editable and atomic imported=$native',
  ({ native, family }) => {
    const f = setup(native, false, family);
    try {
      let revision = 1;
      for (const { sql: text, reason } of binaryWildcardRefusals) {
        const sql = text
          .replace(/\bID=(1|2)\b/g, (_match, n) => "CODE='" + (n === '1' ? 'A' : 'B') + "'")
          .replace(/\bF\b/g, f.document.tables[0]!.id)
          .replace(/\bB\b/g, 'L')
          .replace(/\bID\b/g, 'CODE')
          .replace('ORDER BY 2', 'ORDER BY L');
        for (const [, mutate] of scopes) mutate(f.document, sql);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition),
          issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        const message =
          reason === 'binary'
            ? /D16\(a\).*区分1.*位置/s
            : /複数列の集合演算にはtuple型adapter.*位置/s;
        expect(issues.length, text).toBeGreaterThanOrEqual(6);
        expect(
          issues.every((issue) => message.test(issue.message)),
          JSON.stringify(issues),
        ).toBe(true);
        const before = f.snapshot();
        expect(
          f.store.planApplication(f.id, f.document.id).blockingIssues.length,
        ).toBeGreaterThanOrEqual(6);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          reason === 'binary' ? 'D16(a)' : 'tuple型adapter',
        );
        expect(f.snapshot()).toEqual(before);
        const state = new ProjectStore(f.root).application(f.id);
        expect(state.activeRevision).toBe(1);
        expect(state.definition).toEqual(saved.definition);
        expect(exportLegacyDocumentXml(state.definition.documents[0]!)).toContain(family);
      }
    } finally {
      f.close();
    }
  },
);

test.each(
  [false, true].flatMap((native) =>
    ['BINARY', 'VARCHAR FOR BIT DATA', 'LONG VARCHAR FOR BIT DATA', 'BLOB'].map((family) => ({
      native,
      family,
    })),
  ),
)(
  'RV07/08 $family imported=$native positioned binary refusals retain all six publication scopes',
  ({ native, family }) => {
    const f = setup(native, false, family);
    try {
      let revision = 1;
      for (const [text, category] of [
        ...binaryOperandRefusals.map((text) => [text, 1] as const),
        ...binaryResolvedComputedRefusals.map((text) => [text, 3] as const),
      ]) {
        let sql = text
          .replace(/\bF\b/g, f.document.tables[0]!.id)
          .replace(/\bB\b/g, 'L')
          .replace(/\bID\b/g, 'CODE');
        if (sql.startsWith('CODE=(SELECT')) sql = 'EXISTS' + sql.slice(5);
        sql = sql.replace('CODE=0 AND', '1=0 AND');
        for (const [, mutate] of scopes) mutate(f.document, sql);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition),
          issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues.length, text).toBeGreaterThanOrEqual(6);
        expect(
          issues.every((issue) =>
            new RegExp('D16\\(a\\).*区分' + category + '.*位置', 's').test(issue.message),
          ),
          JSON.stringify(issues),
        ).toBe(true);
        const before = f.snapshot();
        expect(
          f.store.planApplication(f.id, f.document.id).blockingIssues.length,
        ).toBeGreaterThanOrEqual(6);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow('D16(a)');
        expect(f.snapshot()).toEqual(before);
        const state = new ProjectStore(f.root).application(f.id);
        expect(state.definition).toEqual(saved.definition);
        expect(state.activeRevision).toBe(1);
        expect(exportLegacyDocumentXml(state.definition.documents[0]!)).toContain(family);
      }
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV04/05 all computed-binary forms remain editable atomic drafts: imported %s',
  (native) => {
    const f = setup(native, false, 'CHAR FOR BIT DATA');
    try {
      let revision = 1;
      for (const expression of computedBinaryExpressions) {
        const sql = expression.replace(/\bB\b/g, 'L').replace(/\bID\b/g, '1') + ' IS NULL';
        for (const [, mutate] of scopes) mutate(f.document, sql);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues.length).toBeGreaterThanOrEqual(6);
        expect(issues.every((issue) => /D16\(a\).*区分3.*位置/s.test(issue.message))).toBe(true);
        const before = f.snapshot();
        expect(
          f.store.planApplication(f.id, f.document.id).blockingIssues.length,
        ).toBeGreaterThanOrEqual(6);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          'D16(a)区分3',
        );
        expect(f.snapshot()).toEqual(before);
        const state = new ProjectStore(f.root).application(f.id);
        expect(state.definition).toEqual(saved.definition);
        expect(state.activeRevision).toBe(1);
        expect(exportLegacyDocumentXml(state.definition.documents[0]!)).toContain(
          'CHAR FOR BIT DATA',
        );
      }
    } finally {
      f.close();
    }
  },
);

test.each(
  [false, true].flatMap((native) => [
    {
      native,
      territory: 'en_US' as const,
      profile: 'java8-en-US-long-utc-v1' as const,
      date: 'February 29, 2028',
    },
    {
      native,
      territory: 'ja_JP' as const,
      profile: 'java8-ja-JP-long-utc-v1' as const,
      date: '2028/02/29',
    },
  ]),
)(
  'S30 case 6 six-scope publication/replay context is explicit: %j',
  ({ native, territory, profile, date }) => {
    const f = setup(native, false);
    try {
      f.store.saveSqlCompatibilityContext(f.id, 0, {
        version: 1,
        connectionUser: 'SQL_OWNER',
        currentSchema: 'BUSINESS',
        sqlAuthorization: true,
        currentRole: null,
        territory,
        formatProfile: profile,
      });
      const sql =
        "USER='SQL_OWNER' AND CURRENT SCHEMA='BUSINESS' AND CURRENT_ROLE IS NULL AND UPPER(VARCHAR('ß'))='SS' AND DATE('" +
        date +
        "')=DATE('2028-02-29')";
      for (const [, mutate] of scopes) mutate(f.document, sql);
      f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(plan.blockingIssues).toEqual([]);
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: plan.planToken,
        confirmDestructive: true,
      });
      expect(f.store.application(f.id).activeRevision).toBe(2);
      const before = f.snapshot();
      f.store.saveSqlCompatibilityContext(f.id, 1, null);
      const blocked = f.store.planApplication(f.id, f.document.id);
      expect(
        blocked.blockingIssues.filter((issue) => issue.code === 'sql-predicate').length,
      ).toBeGreaterThanOrEqual(6);
      expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow('D15');
      const after = f.snapshot();
      expect(after.schema).toEqual(before.schema);
      expect(after.backups).toEqual(before.backups);
      for (const [name, rows] of Object.entries(before.rows))
        if (name !== 'xtea_sql_context_versions') expect(after.rows[name]).toEqual(rows);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV02 every variable-bit refusal remains editable and atomic on authored/imported %s',
  (native) => {
    const f = setup(native, false, 'VARCHAR FOR BIT DATA');
    try {
      const table = f.document.tables[0]!.id;
      const forms = [
        `EXISTS(SELECT DISTINCT L FROM ${table})`,
        `EXISTS(SELECT COUNT(DISTINCT L) FROM ${table})`,
        `EXISTS(SELECT L FROM ${table} GROUP BY L)`,
        `EXISTS(SELECT MIN(L) FROM ${table})`,
        `EXISTS(SELECT MAX(L) FROM ${table})`,
        `EXISTS(SELECT L FROM ${table} ORDER BY L FETCH FIRST ROW ONLY)`,
        `EXISTS(SELECT d.L FROM (SELECT DISTINCT L FROM ${table}) d)`,
        ...['UNION', 'INTERSECT', 'EXCEPT', 'INTERSECT ALL', 'EXCEPT ALL'].map(
          (op) => `EXISTS(SELECT L FROM ${table} ${op} SELECT L FROM ${table})`,
        ),
      ];
      let revision = 1;
      for (const sql of forms) {
        for (const [, mutate] of scopes) mutate(f.document, sql);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues.length).toBeGreaterThanOrEqual(6);
        expect(issues.every((issue) => /D16\(a\).*区分1.*位置/s.test(issue.message))).toBe(true);
        const before = f.snapshot();
        expect(
          f.store.planApplication(f.id, f.document.id).blockingIssues.length,
        ).toBeGreaterThanOrEqual(6);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(/D16\(a\)/);
        expect(f.snapshot()).toEqual(before);
        const reopened = new ProjectStore(f.root).application(f.id);
        expect(reopened.definition).toEqual(saved.definition);
        expect(reopened.activeRevision).toBe(1);
        const xml = exportLegacyDocumentXml(reopened.definition.documents[0]!);
        expect(xml).toContain('VARCHAR FOR BIT DATA');
        expect(xml).toContain('FixedWhere');
      }
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV-S30-1111A-01 authored/imported %s long-binary refusal remains editable and atomic',
  (native) => {
    const f = setup(native, false, true);
    try {
      for (const [, mutate] of scopes) mutate(f.document, 'L<L');
      f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(
        saved.issues.filter((issue) => issue.code === 'sql-predicate').length,
      ).toBeGreaterThanOrEqual(6);
      expect(
        saved.issues
          .filter((issue) => issue.code === 'sql-predicate')
          .every((issue) => issue.message.includes('原本') || issue.message.includes('LOB')),
      ).toBe(true);
      const before = f.snapshot();
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(plan.blockingIssues.length).toBeGreaterThanOrEqual(6);
      expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow();
      expect(f.snapshot()).toEqual(before);
      const reopened = new ProjectStore(f.root).application(f.id);
      expect(reopened.definition).toEqual(saved.definition);
      expect(reopened.activeRevision).toBe(1);
      expect(exportLegacyDocumentXml(reopened.definition.documents[0]!)).toContain(
        'LONG VARCHAR FOR BIT DATA',
      );
      expect(exportLegacyDocumentXml(reopened.definition.documents[0]!)).toContain('L&lt;L');
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'S30 continuation %s native connection values publish in all six predicate scopes',
  (native) => {
    const f = setup(native, false);
    try {
      const before = f.snapshot();
      for (const [, mutate] of scopes)
        mutate(f.document, "IDENTITY_VAL_LOCAL() IS NULL AND CURRENT ISOLATION='CS'");
      f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      const plan = f.store.planApplication(f.id, f.document.id);
      expect(plan.blockingIssues).toEqual([]);
      f.store.applyApplication(f.id, 2, f.document.id, {
        planToken: plan.planToken,
        confirmDestructive: true,
      });
      expect(f.store.application(f.id).activeRevision).toBe(2);
      const after = f.snapshot();
      expect(after.schema).toEqual(before.schema);
      for (const [name, rows] of Object.entries(before.rows))
        if (!name.startsWith('xtea_')) expect(after.rows[name]).toEqual(rows);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
    } finally {
      f.close();
    }
  },
);
test.each([false, true])(
  'S30 1111a %s LOCATE and LOB legality preserve all six editable publication scopes',
  (native) => {
    const f = setup(native, false);
    try {
      let revision = 1;
      for (const expression of [
        "LOCATE('x','x',CAST(1 AS REAL))=1",
        "CASE WHEN TRUE THEN 1 ELSE LOCATE('x','x',CAST(NULL AS BIGINT)) END=1",
        'CAST(NULL AS CLOB(4))=CAST(NULL AS CLOB(4))',
        'CAST(NULL AS BLOB(4))=CAST(NULL AS BLOB(4))',
      ]) {
        for (const [, mutate] of scopes) mutate(f.document, expression);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues).toHaveLength(scopes.length);
        expect(
          issues.every(
            (issue) => /LOCATE|LOB/.test(issue.message) && issue.message.includes('位置'),
          ),
        ).toBe(true);
        const before = f.snapshot();
        const state = f.store.application(f.id);
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow();
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id)).toEqual(state);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        expect(state.activeRevision).toBe(1);
      }
      for (const [, mutate] of scopes) mutate(f.document, "LOCATE('b','abc',INTEGER(1))=2");
      f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
      const saved = f.store.saveApplication(f.id, revision, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      expect(f.store.planApplication(f.id, f.document.id).blockingIssues).toEqual([]);
    } finally {
      f.close();
    }
  },
);
test.each([false, true])(
  'RV06 %s multiple volatile calls preserve editable draft and all six active publication scopes',
  (native) => {
    const f = setup(native, false);
    try {
      f.document.tables[0]!.fields.push(newField('NOT_STAGED', 'Must not stage'));
      let revision = 1;
      for (const text of multipleVolatilePredicates) {
        for (const [, mutate] of scopes) mutate(f.document, text);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues).toHaveLength(scopes.length);
        expect(
          issues.every((issue) =>
            (computedBinaryFixture(text)
              ? /D16\(a\).*区分3.*位置/s
              : /複数volatile呼出し.*D16\(a\).*位置/s
            ).test(issue.message),
          ),
        ).toBe(true);
        const state = structuredClone(f.store.application(f.id)),
          before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          computedBinaryFixture(text) ? 'D16(a)区分3' : '複数volatile呼出し',
        );
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id)).toEqual(state);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        expect(state.activeRevision).toBe(1);
      }
    } finally {
      f.close();
    }
  },
);
test.each([false, true])(
  'RV06 %s DEFAULT refusal remains saved/editable and never changes active schema/data/bindings/backups',
  (native) => {
    const f = setup(native, false);
    try {
      f.document.tables[0]!.fields.push({
        ...newField('BLOCKED_DEFAULT', 'Blocked default'),
        type: 'DATE',
        size: 10,
        attributes: { Default: volatileDefault(multipleVolatilePredicates[0]) },
      });
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      const state = structuredClone(f.store.application(f.id)),
        before = f.snapshot();
      expect(JSON.stringify(f.store.planApplication(f.id, f.document.id))).toContain(
        '複数volatile呼出し',
      );
      expect(() => f.store.applyApplication(f.id, 2, f.document.id)).toThrow('複数volatile呼出し');
      expect(f.snapshot()).toEqual(before);
      expect(f.store.application(f.id)).toEqual(state);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
      expect(state.activeRevision).toBe(1);
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV03 %s BLOB/bit CASE refuses all six publication scopes atomically and preserves editable drafts',
  (native) => {
    const f = setup(native, false);
    try {
      f.document.tables[0]!.fields.push(newField('NOT_STAGED', 'Must not be staged'));
      let revision = 1;
      for (const expression of incompatibleBlobCases) {
        for (const [, mutate] of scopes) mutate(f.document, 'LENGTH(' + expression + ')=1');
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues).toHaveLength(scopes.length);
        expect(issues.every((issue) => /D16\(a\).*区分3.*位置/s.test(issue.message))).toBe(true);
        const state = structuredClone(f.store.application(f.id)),
          before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.blockingIssues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(
          scopes.length,
        );
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          'D16(a)区分3',
        );
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id)).toEqual(state);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        expect(f.store.application(f.id).activeRevision).toBe(1);
      }
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'D16 RV08 %s six predicate scopes preserve editable drafts, active definition, schema, data and backups after refusal',
  (native) => {
    const f = setup(native, false);
    try {
      f.document.tables[0]!.fields.push(newField('NOT_STAGED', 'Must not be staged'));
      const selector = '(CASE 2 WHEN 2 THEN 2 ELSE 3 END)';
      let revision = 1;
      for (const text of [
        'NOT (' + selector + ' IN (0,1))',
        'NOT NOT (' + selector + ' IN (0,1))',
        'NOT ((' + selector + ' IN (0,1)) AND 1=1)',
        'NOT ((' + selector + ' IN (0,1)) OR 1=0)',
        selector + ' NOT BETWEEN 1 AND 3',
        selector + ' NOT IN (0,1)',
        'NOT (SYSFUN.RANDOM() IN (0,1))',
      ]) {
        for (const [, mutate] of scopes) mutate(f.document, text);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues, text).toHaveLength(scopes.length);
        expect(issues.every((issue) => /D16\(a\).*位置/s.test(issue.message))).toBe(true);
        const state = structuredClone(f.store.application(f.id));
        const before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.blockingIssues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(
          scopes.length,
        );
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          /D16\(a\).*位置/s,
        );
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id)).toEqual(state);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        expect(f.store.application(f.id).activeRevision).toBe(1);
      }
    } finally {
      f.close();
    }
  },
);

test.each(
  [false, true].flatMap((native) =>
    (['cleared', 'volatile', 'shielded', 'ordinary'] as const).map(
      (kind) => [native, kind] as const,
    ),
  ),
)(
  'RV-O02-1111A-01 %s %s every query graph path is diagnosed before publication with full atomic preservation',
  (native, kind) => {
    const f = setup(native, false);
    try {
      for (const table of f.document.tables)
        table.fields.push(
          ...['K', 'ID'].map((id) => ({ ...newField(id, id), type: 'INTEGER', size: 10 })),
        );
      let revision = 1;
      for (const [path, text] of regenerableQueryCases(
        f.document.tables[0]!.id,
        regenerationPayloads[kind],
      )) {
        for (const [, mutate] of scopes) mutate(f.document, text);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = saved.issues.filter((issue) => issue.code === 'sql-predicate');
        const rejected = kind === 'cleared' || kind === 'volatile';
        expect(issues, kind + ': ' + path).toHaveLength(rejected ? scopes.length : 0);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        if (!rejected) continue;
        expect(issues.every((issue) => /D16\(a\).*位置/s.test(issue.message))).toBe(true);
        const before = f.snapshot();
        const state = structuredClone(f.store.application(f.id));
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.changes).toEqual([]);
        expect(plan.planToken).toBe('');
        expect(plan.blockingIssues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(
          scopes.length,
        );
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          /D16\(a\).*位置/s,
        );
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id)).toEqual(state);
        expect(f.store.application(f.id).activeRevision).toBe(1);
      }
    } finally {
      f.close();
    }
  },
);

for (const native of [false, true])
  for (const empty of [false, true])
    test.each(scopes)(
      `C2 ${native ? 'imported' : 'authored'} ${empty ? 'empty' : 'seeded'} %s is diagnosed/saved/reloaded, but never staged/applied`,
      (_name, mutate) => {
        const f = setup(native, empty);
        try {
          f.document.tables[0]!.fields.push(newField('NEW_COLUMN', 'Must not be staged'));
          f.document.scripts.push({
            id: 'noRules',
            name: 'Never during apply',
            event: 'LoginScript',
            phase: '',
            attributes: {},
            text: "throw Error('publication executed a business rule');",
          });
          let revision = 1;
          for (const sql of ['UNKNOWN_FIELD = 1', '1 = CURRENT_USER']) {
            mutate(f.document, sql);
            const saved = f.store.saveApplication(f.id, revision++, f.definition);
            const problems = saved.issues.filter((issue) => issue.code === 'sql-predicate');
            expect(problems.length).toBeGreaterThan(0);
            expect(problems.map((issue) => issue.message).join('\n')).toContain(
              sql.includes('CURRENT_USER') ? 'D15' : '物理項目',
            );
            expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
            const before = f.snapshot();
            const plan = f.store.planApplication(f.id, f.document.id);
            expect(plan.blockingIssues.some((issue) => issue.code === 'sql-predicate')).toBe(true);
            expect(plan.planToken).toBe('');
            expect(plan.changes).toEqual([]); // No physical introspection/rehearsal behind a failed definition check.
            expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
              /固定検索条件.*位置/s,
            );
            expect(f.store.application(f.id).activeRevision).toBe(1);
            expect(f.snapshot()).toEqual(before);
          }
        } finally {
          f.close();
        }
      },
    );

test.each([false, true])(
  'RV-S30-1106B-07 %s definitions with register-named columns still save/reload/apply and read existing rows',
  (native) => {
    const f = setup(native, false);
    try {
      for (const table of f.document.tables)
        table.fields.push(
          ...[
            'USER',
            'CURRENT_USER',
            'SESSION_USER',
            'CURRENT_ROLE',
            'SQLID',
            'CURRENT_SCHEMA',
          ].map((id) => newField(id, id)),
        );
      const table = f.document.tables[0]!;
      const fn = f.document.functions[0]!;
      fn.attributes.FixedWhere = `${table.id}.USER IS NULL AND ${table.id}.CURRENT_ROLE IS NULL AND SQLID IS NULL AND CURRENT_SCHEMA IS NULL AND EXISTS (SELECT p.CURRENT_USER FROM ${table.id} p WHERE p.SESSION_USER IS NULL AND p.SQLID IS NULL)`;
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
      expect(
        f.store
          .planApplication(f.id, f.document.id)
          .blockingIssues.filter((issue) => issue.code === 'sql-predicate'),
      ).toEqual([]);
      f.store.applyApplication(f.id, 2, f.document.id);
      expect(f.store.application(f.id).activeRevision).toBe(2);
      const rows = f.store.applicationList(f.id, fn.id, {}).records;
      expect(rows.map((row) => row.key)).toEqual([{ TENANT: '2026', CODE: 'A' }]);
      expect(rows[0]!.values[table.id + '.TITLE']).toBe('Preserve every value');
      // A retained active definition must pass a no-op apply as well, rather
      // than being rejected by the new whole-document register check.
      f.store.applyApplication(f.id, 2, f.document.id);
      expect(f.store.applicationList(f.id, fn.id, {}).records).toEqual(rows);
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'AUDIT-S30-1106C-01/02 %s all four counterexamples are diagnosed in six E14 scopes and never stage old data',
  (native) => {
    const f = setup(native, false);
    try {
      for (const table of f.document.tables)
        table.fields.push(
          { ...newField('ID', 'ID'), type: 'INTEGER', size: 10 },
          { ...newField('C', 'CLOB'), type: 'CLOB', size: 20 },
        );
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      f.store.applyApplication(f.id, 2, f.document.id);
      const db = openDatabase(join(f.root, f.id, 'data.sqlite3'));
      try {
        const physical = String(
          db
            .prepare('SELECT physical FROM xtea_table_bindings WHERE table_id=?')
            .get(f.document.tables[0]!.id)!.physical,
        );
        db.exec('UPDATE ' + quote(physical) + " SET ID=1,C='1'");
      } finally {
        db.close();
      }
      const source = f.document.tables[0]!.id;
      let revision = 2;
      for (const [type, text, reason] of [
        ['CLOB', 'C+ID=2', 'CLOBから数値'],
        [
          'CLOB',
          'ID=(SELECT d.C+0 FROM (SELECT CAST(C AS CLOB(20)) AS C FROM ' + source + ') d)',
          'CLOBから数値',
        ],
        ['VARCHAR', 'C+CAST(ID AS REAL)=2', '文字からREAL/DOUBLE'],
        ['VARCHAR', 'CAST(ID AS DOUBLE)+C=2', '文字からREAL/DOUBLE'],
      ]) {
        for (const table of f.document.tables)
          table.fields.find((field) => field.id === 'C')!.type = type!;
        for (const [, mutate] of scopes) mutate(f.document, text!);
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const rejected = f.store.saveApplication(f.id, revision++, f.definition);
        const issues = rejected.issues.filter((issue) => issue.code === 'sql-predicate');
        expect(issues, text).toHaveLength(6);
        expect(issues.every((issue) => issue.message.includes(reason!))).toBe(true);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(rejected.definition);
        const before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.blockingIssues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(
          6,
        );
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(reason);
        expect(f.store.application(f.id).activeRevision).toBe(2);
        expect(f.snapshot()).toEqual(before);
      }
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV-S30-1106C-08/09/10 %s derived bindings publish in six scopes and invalid aliases/correlation never stage',
  (native) => {
    const f = setup(native, false);
    try {
      const fn = f.document.functions[0]!;
      const rows = f.store.applicationList(f.id, fn.id, {}).records;
      const source = f.document.tables[0]!.id;
      const valid =
        '1=(SELECT MOD(d.N,2) FROM (SELECT 2+1 AS N FROM ' + source + ' i FETCH FIRST ROW ONLY) d)';
      for (const [, mutate] of scopes) mutate(f.document, valid);
      f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
      const saved = f.store.saveApplication(f.id, 1, f.definition);
      expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
      expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
      expect(f.store.planApplication(f.id, f.document.id).blockingIssues).toEqual([]);
      f.store.applyApplication(f.id, 2, f.document.id);
      expect(f.store.applicationList(f.id, fn.id, {}).records).toEqual(rows);
      let revision = 2;
      for (const invalid of [
        '1=(SELECT d.K FROM (VALUES (1)) d(K) CROSS JOIN (VALUES (2)) D(K))',
        'EXISTS (SELECT d.K FROM ' +
          source +
          ' s CROSS JOIN (SELECT s.TENANT AS K FROM ' +
          source +
          ' i) d)',
      ]) {
        for (const [, mutate] of scopes) mutate(f.document, invalid);
        const rejected = f.store.saveApplication(f.id, revision++, f.definition);
        expect(rejected.issues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(6);
        const before = f.snapshot();
        const plan = f.store.planApplication(f.id, f.document.id);
        expect(plan.blockingIssues.filter((issue) => issue.code === 'sql-predicate')).toHaveLength(
          6,
        );
        expect(plan.planToken).toBe('');
        expect(plan.changes).toEqual([]);
        expect(() => f.store.applyApplication(f.id, revision, f.document.id)).toThrow(
          /固定検索条件.*位置/s,
        );
        expect(f.snapshot()).toEqual(before);
        expect(f.store.application(f.id).activeRevision).toBe(2);
      }
    } finally {
      f.close();
    }
  },
);

test.each([false, true])(
  'RV-S30-1106C-04 %s authored/imported publication accepts parentheses inside projection strings in every predicate scope',
  (native) => {
    const f = setup(native, false);
    try {
      const fn = f.document.functions[0]!;
      const rows = f.store.applicationList(f.id, fn.id, {}).records;
      expect(rows).toHaveLength(1);
      let revision = 1;
      for (const projection of ["')'", "'('", "LENGTH(')')", "LENGTH('a'')(')"]) {
        const text = 'EXISTS (SELECT ' + projection + ' FROM ' + f.document.tables[0]!.id + ' p)';
        for (const [, mutate] of scopes) mutate(f.document, text);
        // The negative-scope fixture intentionally used an empty candidate
        // mapping. Positive apply needs an independently valid add-row list.
        f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, revision++, f.definition);
        expect(
          saved.issues.filter((issue) => issue.code === 'sql-predicate'),
          text,
        ).toEqual([]);
        expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        expect(f.store.planApplication(f.id, f.document.id).blockingIssues, text).toEqual([]);
        f.store.applyApplication(f.id, revision, f.document.id);
        expect(f.store.application(f.id).activeRevision).toBe(revision);
        expect(f.store.applicationList(f.id, fn.id, {}).records, text).toEqual(rows);
      }
    } finally {
      f.close();
    }
  },
);

test('an invalid predicate retained in an old active revision is never grandfathered during no-op reapply', () => {
  const f = setup(false);
  try {
    f.document.functions[0]!.attributes.FixedWhere = 'CODE = SESSION_USER';
    const db = openDatabase(join(f.root, f.id, 'data.sqlite3'));
    try {
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
        JSON.stringify(f.definition),
      );
    } finally {
      db.close();
    }
    const before = f.snapshot();
    expect(
      f.store
        .planApplication(f.id, f.document.id)
        .blockingIssues.map((issue) => issue.message)
        .join(),
    ).toContain('D15');
    expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow('D15');
    expect(f.snapshot()).toEqual(before);
  } finally {
    f.close();
  }
});

for (const native of [false, true])
  test.each(scopes)(
    'D15 configured identity publishes ' +
      (native ? 'imported' : 'authored') +
      ' %s conditions without borrowing Web identity',
    (_name, set) => {
      const f = setup(native, false);
      const context: SqlCompatibilityContext = {
        version: 1,
        connectionUser: 'DB_OWNER',
        currentSchema: 'BUSINESS',
        sqlAuthorization: true,
        currentRole: 'Sales',
        territory: null,
        formatProfile: null,
      };
      try {
        f.store.saveSqlCompatibilityContext(f.id, 0, context);
        const sql = `USER=CURRENT_USER AND SESSION_USER=CURRENT_USER AND CURRENT SCHEMA='BUSINESS' AND CURRENT SQLID='BUSINESS' AND CURRENT_ROLE='"Sales"'`;
        set(f.document, sql);
        if (f.document.functions[5]!.addRowList)
          f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
        const saved = f.store.saveApplication(f.id, 1, f.definition);
        expect(saved.sqlContext).toEqual(context);
        expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
        expect(f.store.planApplication(f.id, f.document.id).blockingIssues).toEqual([]);
        f.store.applyApplication(f.id, 2, f.document.id);
        expect(f.store.application(f.id).activeRevision).toBe(2);
        expect(f.store.application(f.id).definition).toEqual(saved.definition);
      } finally {
        f.close();
      }
    },
  );

for (const native of [false, true])
  for (const [territory, formatProfile, date] of [
    ['en_US', 'java8-en-US-long-utc-v1', 'February 29, 2028'],
    ['ja_JP', 'java8-ja-JP-long-utc-v1', '2028/02/29'],
  ] as const)
    test.each(scopes)(
      'D15 locale ' +
        territory +
        ' publishes ' +
        (native ? 'imported' : 'authored') +
        ' %s conditions through the shared context',
      (_name, set) => {
        const f = setup(native, false);
        try {
          f.store.saveSqlCompatibilityContext(f.id, 0, {
            version: 1,
            connectionUser: 'DB_OWNER',
            currentSchema: 'BUSINESS',
            sqlAuthorization: false,
            currentRole: null,
            territory,
            formatProfile,
          });
          set(f.document, "DATE('" + date + "')=DATE('2028-02-29') AND UPPER(VARCHAR('ß'))='SS'");
          if (f.document.functions[5]!.addRowList)
            f.document.functions[5]!.addRowList!.mapping = [{ from: 'LABEL', to: 'LABEL' }];
          const saved = f.store.saveApplication(f.id, 1, f.definition);
          expect(saved.issues.filter((issue) => issue.code === 'sql-predicate')).toEqual([]);
          expect(f.store.planApplication(f.id, f.document.id).blockingIssues).toEqual([]);
          f.store.applyApplication(f.id, 2, f.document.id);
          expect(f.store.application(f.id).activeRevision).toBe(2);
          expect(new ProjectStore(f.root).application(f.id).definition).toEqual(saved.definition);
        } finally {
          f.close();
        }
      },
    );

test('global preflight never resolves dynamic values or applies another inactive runtime document', () => {
  const f = setup(false);
  try {
    f.document.functions[0]!.attributes.FixedWhere = 'CODE = SESSION_ATTRIBUTE:NotInitialized';
    const inactive = structuredClone(f.document);
    inactive.id = 'Inactive';
    inactive.functions[0]!.attributes.FixedWhere = 'CODE = CURRENT_ROLE';
    f.definition.documents.push(inactive);
    const saved = f.store.saveApplication(f.id, 1, f.definition);
    expect(
      saved.issues.some(
        (issue) => issue.document === inactive.id && issue.code === 'sql-predicate',
      ),
    ).toBe(true);
    expect(f.store.planApplication(f.id, f.document.id).blockingIssues).toEqual([]);
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(f.store.application(f.id).activeRevision).toBe(2);
    expect(f.store.application(f.id).activeDocument).toBe(f.document.id);
  } finally {
    f.close();
  }
});
