import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// E09 native oracle verifier. Runs the ORIGINAL installed Editor method checkSyntaxError(script,
// false) through EditorSyntaxProbe (Unsafe allocation: no constructor, no GUI, isShowResult=false
// never reaches JOptionPane) and pins its outputs. A separate, clearly labeled block measures the
// standard Nashorn compile API; that measurement is NOT called the Editor method or GUI execution.
// Differences between the native engine and the Web QuickJS check are recorded as findings, never
// as byte-equivalence. Usage: tsx tools/verify-editor-syntax.ts [--gate-only]
//   --gate-only skips javac/java and only re-checks the committed reference against the gates.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LAB_ROOT = process.env.XTEA_LAB_ROOT ?? 'C:/Users/me/AppData/Local/XTeaLab';
const RUNTIME_BIN = join(LAB_ROOT, 'runtime', 'bin');
const EDITOR_JAR = process.env.XTEA_EDITOR_JAR ?? join(LAB_ROOT, 'driver', 'xteaedt.jar');
const PINNED_SOURCE =
  process.env.XTEA_EDITOR_SOURCE ??
  resolve(
    ROOT,
    '../xtea-web/.scratch/inventory-sources/XeadEditor-ee19a27609b2749110ec39b62d4540693347fe09/src/xeadEditor/Editor.java',
  );
const PROBE_SOURCE = resolve(ROOT, 'tools/reference-probe/EditorSyntaxProbe.java');
const OUTPUT_JSON = resolve(ROOT, 'docs/inventory/editor-script-syntax-reference.json');
const OUTPUT_MD = resolve(ROOT, 'docs/inventory/editor-script-syntax-reference.md');

/** Single source of truth for probe inputs; the same cases exist in application-script-syntax tests. */
const CASES: { id: string; script: string }[] = [
  { id: 'valid_simple', script: 'var x = 1;' },
  { id: 'invalid_simple', script: 'var x = ;' },
  { id: 'same_line_repeat', script: 'var = = ;' },
  { id: 'multiline', script: 'var a = 1;\nvar b = 2;\nvar c = ;' },
  { id: 'japanese', script: "var 値 = '漢字'; var y = ;" },
  { id: 'surrogate', script: 'var 名 = "😀"; var x = ;' },
  { id: 'crlf_tab', script: '//日本語😀\r\n\tvar x = ;' },
  { id: 'bom', script: '﻿var x = ;' },
  { id: 'eof_paren', script: 'var x = (' },
  { id: 'repeated_tokens', script: 'if if if;' },
  {
    id: 'effect_db_host',
    script: 'createTableOperator("DELETE", "T").execute(); session.cancelWithMessage("x");',
  },
  { id: 'effect_loop', script: 'for(;;){}' },
  { id: 'effect_throw', script: 'throw new Error("never");' },
  { id: 'deep_nesting', script: '('.repeat(1000) + ')' },
  { id: 'empty', script: '' },
];

/** Effects that MUST compile cleanly: if the engine evaluated them the probe would throw or hang. */
const COMPILE_ONLY_CASES = ['effect_db_host', 'effect_loop', 'effect_throw'];

type Golden = { exact: string } | { startsWith: string; note: string };

// Observed once from the pinned jar/engine (Oracle Nashorn 1.8.0_504), then pinned. Any drift
// (jar, runtime, or Editor body) fails the gate and is reported in the output.
const GOLDEN: Record<
  string,
  {
    editorMessage: Golden;
    nashorn: {
      messageStartsWith: string | null;
      messageEndsWith: string | null;
      lineNumber: number | null;
      columnNumber: number | null;
    };
  }
> = {
  valid_simple: { editorMessage: { exact: '' }, nashorn: noError() },
  invalid_simple: {
    editorMessage: {
      exact:
        '<eval>:1:8 Expected an operand but found ;\r\nvar x = ;\r\n        ^ in <eval> at line number 1 at column number 8',
    },
    nashorn: nashornError(1, 8, '<eval>:1:8 Expected an operand but found ;'),
  },
  same_line_repeat: {
    editorMessage: {
      exact:
        '<eval>:1:4 Expected ident but found =\r\nvar = = ;\r\n    ^ in <eval> at line number 1 at column number 4',
    },
    nashorn: nashornError(1, 4, '<eval>:1:4 Expected ident but found ='),
  },
  multiline: {
    editorMessage: {
      exact:
        '<eval>:3:8 Expected an operand but found ;\r\nvar c = ;\r\n        ^ in <eval> at line number 3 at column number 8',
    },
    nashorn: nashornError(3, 8, '<eval>:3:8 Expected an operand but found ;'),
  },
  japanese: {
    editorMessage: {
      exact:
        "<eval>:1:22 Expected an operand but found ;\r\nvar 値 = '漢字'; var y = ;\r\n                      ^ in <eval> at line number 1 at column number 22",
    },
    nashorn: nashornError(1, 22, '<eval>:1:22 Expected an operand but found ;'),
  },
  surrogate: {
    editorMessage: {
      // 2026-09-27にpinned jarで再実測。桁22はUTF-16単位:エラーは絵文字の後の`;`に位置し、
      // サロゲートペアは原版では2桁と数えられる（Web/QuickJSはコードポイントで1桁）。
      exact:
        '<eval>:1:22 Expected an operand but found ;\r\nvar 名 = "😀"; var x = ;\r\n                      ^ in <eval> at line number 1 at column number 22',
    },
    nashorn: nashornError(1, 22, '<eval>:1:22 Expected an operand but found ;'),
  },
  crlf_tab: {
    editorMessage: {
      exact:
        '<eval>:2:9 Expected an operand but found ;\r\n\tvar x = ;\r\n\t        ^ in <eval> at line number 2 at column number 9',
    },
    nashorn: nashornError(2, 9, '<eval>:2:9 Expected an operand but found ;'),
  },
  bom: {
    editorMessage: {
      exact:
        '<eval>:1:9 Expected an operand but found ;\r\n﻿var x = ;\r\n         ^ in <eval> at line number 1 at column number 9',
    },
    nashorn: nashornError(1, 9, '<eval>:1:9 Expected an operand but found ;'),
  },
  eof_paren: {
    editorMessage: {
      exact:
        '<eval>:1:9 Expected an operand but found eof\r\nvar x = (\r\n         ^ in <eval> at line number 1 at column number 9',
    },
    nashorn: nashornError(1, 9, '<eval>:1:9 Expected an operand but found eof'),
  },
  repeated_tokens: {
    editorMessage: {
      exact:
        '<eval>:1:3 Expected ( but found if\r\nif if if;\r\n   ^ in <eval> at line number 1 at column number 3',
    },
    nashorn: nashornError(1, 3, '<eval>:1:3 Expected ( but found if'),
  },
  effect_db_host: { editorMessage: { exact: '' }, nashorn: noError() },
  effect_loop: { editorMessage: { exact: '' }, nashorn: noError() },
  effect_throw: { editorMessage: { exact: '' }, nashorn: noError() },
  deep_nesting: {
    editorMessage: {
      startsWith: '<eval>:1:1000 Expected an operand but found )\r\n' + '('.repeat(60),
      note: '長いメッセージのため先頭一致で固定。行1・列1000は下のnashorn位置で固定。',
    },
    nashorn: nashornError(1, 1000, '<eval>:1:1000 Expected an operand but found )'),
  },
  empty: { editorMessage: { exact: '' }, nashorn: noError() },
};

function nashornError(lineNumber: number, columnNumber: number, prefix: string) {
  return {
    messageStartsWith: prefix,
    messageEndsWith: ` in <eval> at line number ${lineNumber} at column number ${columnNumber}`,
    lineNumber,
    columnNumber,
  };
}
function noError() {
  return { messageStartsWith: null, messageEndsWith: null, lineNumber: null, columnNumber: null };
}

/** Method-body literals that the pinned source and the installed jar must share. */
const BODY_CONSTANTS = [
  'sun.org.mozilla.javascript.internal.EvaluatorException: ',
  '<Unknown Source>',
  'ScriptErrorNotFound',
  'ScriptError',
];

const PINNED_HASHES = {
  'xteaedt.jar': '6cd8976a67c6ff4a44a712ba4a3fcb4ffd899f20a0f533c9dea282e599d24c1e',
  'Editor.java (pinned 1.3.34)': 'ac8301ce9092f20c4186ec8578b3769a86fb035e9b595fb7ca66c291053909a4',
  'EditorSyntaxProbe.java': '4e8eaf6c2f373afef7d6e3255b06ed8cb7369fb96532623abb0282e4e34a2453',
};

type ProbeCase = {
  record: 'case';
  id: string;
  utf16Length: number;
  codePoints: number;
  editorMessage: string;
  nashorn: {
    message: string | null;
    lineNumber: number | null;
    columnNumber: number | null;
  };
};
type ProbeHeader = {
  record: 'header';
  javaVersion: string;
  editorClass: string;
  editorMethodInvoked: boolean;
  guiConstructed: boolean;
  compiledScriptsEvaluated: boolean;
  engineName: string | null;
  engineVersion: string | null;
};

function sha256(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** \uXXXX-escape per UTF-16 unit (surrogate pairs become two escapes) so Java rebuilds the exact string. */
function escapeCase(script: string) {
  let out = '';
  for (let i = 0; i < script.length; i++) {
    const unit = script.charCodeAt(i);
    if (unit === 0x5c || unit < 0x20 || unit > 0x7e) {
      out += '\\u' + unit.toString(16).padStart(4, '0');
    } else {
      out += script[i];
    }
  }
  return out;
}

function run(command: string, args: string[], options: { cwd?: string } = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? ROOT,
    encoding: 'buffer',
    maxBuffer: 256 * 1024 * 1024,
    shell: false,
  });
  return {
    status: result.status,
    stdout: result.stdout?.toString('utf8') ?? '',
    stderr: result.stderr?.toString('utf8') ?? '',
  };
}

function extractPinnedMethodBody(source: string) {
  const start = source.indexOf('public String checkSyntaxError(');
  if (start < 0) throw new Error('checkSyntaxError not found in pinned source');
  const end = source.indexOf('\n\t}', start);
  return source.slice(start, end);
}

function extractBytecodeMethod(javapOutput: string) {
  const marker = 'public java.lang.String checkSyntaxError(java.lang.String, boolean);';
  const start = javapOutput.indexOf(marker);
  if (start < 0) throw new Error('checkSyntaxError not found in javap output');
  // The method body ends at the blank line before the next 2-space-indented declaration.
  const next = javapOutput.indexOf('\n\n  ', start + marker.length);
  return javapOutput.slice(start, next < 0 ? undefined : next);
}

const failures: string[] = [];
const gate = (passed: boolean, label: string, detail?: string) => {
  if (!passed) failures.push(detail ? `${label}: ${detail}` : label);
  return passed;
};

function main() {
  const gateOnly = process.argv.includes('--gate-only');
  if (!existsSync(EDITOR_JAR) || !existsSync(PINNED_SOURCE) || !existsSync(PROBE_SOURCE)) {
    console.error('input files are missing:', { EDITOR_JAR, PINNED_SOURCE, PROBE_SOURCE });
    process.exit(1);
  }

  const hashes = {
    'xteaedt.jar': sha256(EDITOR_JAR),
    'Editor.java (pinned 1.3.34)': sha256(PINNED_SOURCE),
    'EditorSyntaxProbe.java': sha256(PROBE_SOURCE),
  };
  for (const [name, pinned] of Object.entries(PINNED_HASHES)) {
    gate(
      hashes[name as keyof typeof hashes] === pinned,
      `input hash drift: ${name}`,
      `expected ${pinned}, got ${hashes[name as keyof typeof hashes]}`,
    );
  }

  const pinnedSource = readFileSync(PINNED_SOURCE, 'utf8');
  const pinnedBody = extractPinnedMethodBody(pinnedSource);
  for (const constant of BODY_CONSTANTS) {
    gate(pinnedBody.includes(constant), `pinned source body lacks ${JSON.stringify(constant)}`);
  }

  const javap = run(join(RUNTIME_BIN, 'javap.exe'), [
    '-p',
    '-c',
    '-cp',
    EDITOR_JAR,
    'xeadEditor.Editor',
  ]);
  gate(javap.status === 0, 'javap failed', javap.stderr.slice(0, 400));
  let bytecodeBody = '';
  let bytecodeConstants: Record<string, boolean> = {};
  if (javap.status === 0) {
    bytecodeBody = extractBytecodeMethod(javap.stdout);
    const checks: Record<string, string> = {
      'engine name "js"': 'String js',
      'getEngineByName call': 'getEngineByName',
      'Compilable cast': 'Compilable',
      'compile call': 'Compilable.compile',
      'Rhino prefix strip': 'sun.org.mozilla.javascript.internal.EvaluatorException:',
      'UnknownSource strip': '<Unknown Source>',
      'dialog only via isShowResult': 'JOptionPane.showMessageDialog',
      'ScriptException catch': 'ScriptException',
    };
    for (const [label, constant] of Object.entries(checks)) {
      const found = bytecodeBody.includes(constant);
      bytecodeConstants[label] = found;
      gate(found, `installed jar bytecode lacks ${label} (${constant})`);
    }
  }

  let header: ProbeHeader | undefined;
  let cases: ProbeCase[] = [];
  if (!gateOnly) {
    const work = join(tmpdir(), 'xtea-editor-syntax-' + Date.now());
    mkdirSync(join(work, 'classes'), { recursive: true });
    try {
      const casesFile = join(work, 'cases.txt');
      writeFileSync(
        casesFile,
        CASES.map((item) => `${item.id}\t${escapeCase(item.script)}`).join('\n') + '\n',
        'utf8',
      );
      const compile = run(join(RUNTIME_BIN, 'javac.exe'), [
        '-encoding',
        'UTF-8',
        '-cp',
        EDITOR_JAR,
        '-d',
        join(work, 'classes'),
        PROBE_SOURCE,
      ]);
      gate(compile.status === 0, 'javac failed', compile.stderr.slice(0, 800));
      if (compile.status === 0) {
        const runResult = run(join(RUNTIME_BIN, 'java.exe'), [
          '-Djava.awt.headless=true',
          '-cp',
          `${join(work, 'classes')};${EDITOR_JAR}`,
          'EditorSyntaxProbe',
          casesFile,
        ]);
        gate(runResult.status === 0, 'probe exited non-zero', runResult.stderr.slice(0, 800));
        for (const line of runResult.stdout.split('\n').filter((l) => l.trim())) {
          const parsed = JSON.parse(line) as ProbeCase | ProbeHeader;
          if (parsed.record === 'header') header = parsed;
          else cases.push(parsed);
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  } else {
    const reference = JSON.parse(readFileSync(OUTPUT_JSON, 'utf8')) as {
      probeHeader: ProbeHeader;
      cases: ProbeCase[];
    };
    header = reference.probeHeader;
    cases = reference.cases;
  }

  if (header) {
    gate(header.editorMethodInvoked === true, 'header: editorMethodInvoked must be true');
    gate(header.guiConstructed === false, 'header: guiConstructed must be false');
    gate(
      header.compiledScriptsEvaluated === false,
      'header: compiledScriptsEvaluated must be false',
    );
    gate(
      header.engineName === 'Oracle Nashorn',
      'header: engine drifted',
      String(header.engineName),
    );
    gate(
      (header.javaVersion ?? '').startsWith('1.8.0'),
      'header: runtime drifted',
      header.javaVersion,
    );
  } else {
    failures.push('probe header missing');
  }

  const byId = new Map(cases.map((item) => [item.id, item]));
  const caseResults = CASES.map((expected) => {
    const actual = byId.get(expected.id);
    const golden = GOLDEN[expected.id]!;
    if (!actual) {
      failures.push(`case ${expected.id}: probe output missing`);
      return { id: expected.id, missing: true };
    }
    gate(actual.utf16Length === expected.script.length, `case ${expected.id}: utf16Length drifted`);
    gate(
      actual.codePoints === [...expected.script].length,
      `case ${expected.id}: codePoints drifted`,
    );
    const messageGolden = golden.editorMessage;
    if ('exact' in messageGolden) {
      gate(
        actual.editorMessage === messageGolden.exact,
        `case ${expected.id}: editor message drifted`,
        JSON.stringify(actual.editorMessage),
      );
    } else {
      gate(
        actual.editorMessage.startsWith(messageGolden.startsWith),
        `case ${expected.id}: editor message prefix drifted`,
        JSON.stringify(actual.editorMessage.slice(0, 80)),
      );
    }
    if (COMPILE_ONLY_CASES.includes(expected.id)) {
      gate(actual.editorMessage === '', `case ${expected.id}: must compile cleanly (compile-only)`);
    }
    const nashorn = actual.nashorn;
    const goldenNashorn = golden.nashorn;
    gate(
      nashorn.lineNumber === goldenNashorn.lineNumber,
      `case ${expected.id}: nashorn lineNumber drifted`,
      String(nashorn.lineNumber),
    );
    gate(
      nashorn.columnNumber === goldenNashorn.columnNumber,
      `case ${expected.id}: nashorn columnNumber drifted`,
      String(nashorn.columnNumber),
    );
    if (goldenNashorn.messageStartsWith === null) {
      gate(nashorn.message === null, `case ${expected.id}: nashorn must report no error`);
    } else {
      gate(
        (nashorn.message ?? '').startsWith(goldenNashorn.messageStartsWith) &&
          (nashorn.message ?? '').endsWith(goldenNashorn.messageEndsWith!),
        `case ${expected.id}: nashorn message drifted`,
      );
    }
    return actual;
  });

  const reference = {
    format: 'xtea-editor-script-syntax-reference',
    version: 1,
    note: '原版Editorの実メソッド呼出とNashorn標準API測定を区別して記録する。Web側の検査はQuickJSであり、方言やメッセージの一致を主張しない。',
    inputs: { hashes, expected: PINNED_HASHES },
    probeHeader: header,
    cases: caseResults,
    installedJarMethod: { bytecodeConstants, excerpt: bytecodeBody.slice(0, 4000) },
    pinnedSourceMethod: { excerpt: pinnedBody },
    gates: { passed: failures.length === 0, failures },
  };
  writeFileSync(OUTPUT_JSON, JSON.stringify(reference, null, 2) + '\n', 'utf8');

  const lines: string[] = [];
  lines.push('# Editorスクリプト構文検査の原典参照（E09）');
  lines.push('');
  lines.push(
    '2026-09-27更新。`tools/verify-editor-syntax.ts` が生成。原典の実メソッド呼出と標準API測定を区別する。',
  );
  lines.push('');
  lines.push('| 区分 | 内容 |');
  lines.push('| --- | --- |');
  lines.push(
    `| 実行観測（原版メソッド） | インストール済み \`xteaedt.jar\` の \`xeadEditor.Editor.checkSyntaxError(script, false)\` をUnsafe割当てのインスタンスで実行。コンストラクタは動かず、GUIは構築されず、\`isShowResult=false\` でダイアログには到達しない。${CASES.length}ケース |`,
  );
  lines.push(
    '| 注入・別測定 | Nashorn標準API（`Compilable.compile`）の行・桁。Editorメソッドの結果ではなく、位置の規約を測るための別ブロック |',
  );
  lines.push(
    '| 実行しない証拠 | どちらのブロックも `CompiledScript.eval()` を呼ばない。`for(;;){}` やDB/ホスト呼出・throw本体が即時にコンパイル成功（空メッセージ）で通り、probeプロセスが即座に終了 |',
  );
  lines.push('');
  lines.push('## 原版の動作（Nashorn 1.8.0_504、pinned jar）');
  lines.push('');
  lines.push('- 有効なコード・空文字列: `checkSyntaxError` は空文字を返す（エラーなし）。');
  lines.push(
    '- 位置付きエラー: メッセージは `<eval>:行:桁 種別\\r\\n<該当行>\\r\\n<キャレット> in <eval> at line number L at column number C` の形。',
  );
  lines.push(
    '- 桁は**0始まり**（Nashorn）。WebのQuickJSは1始まりのコードポイント桁。位置の規約が違うため、WebはQuickJSの値をそのまま返し、原版の文字列とは一致させない。',
  );
  lines.push(
    '- `const` はNashorn(ES5.1)では構文エラー（`Expected an operand but found const`）。QuickJS(ES2020)では有効。**方言差**であり、どちらかを「正」とはしない。',
  );
  lines.push(
    '- 原版の`replaceAll`はRhino時代の接頭辞（`sun.org.mozilla...EvaluatorException:`、`<Unknown Source>`）を狙したもので、Nashornの`<eval>`接頭辞は残る。原典由来の文字列処理として記録。',
  );
  lines.push(
    '- BOMは1桁、タブは1桁、CRLFは1つの改行。サロゲートペアの桁は**原版2桁**（UTF-16単位。`var 名 = "😀"; var x = ;`で2026-09-27に実測。旧記録の「1文字扱い」は`const`が先にエラーになり測れていなかったため訂正）。WebのQuickJSはコードポイント桁（絵文字=1桁）で、ここも方言差。',
  );
  lines.push(
    '- 深い入れ子（括弧1000）は通常の構文エラーとして返る。Web(QuickJS, 256KBスタック)も同様にエラー判定で返る。',
  );
  lines.push('');
  lines.push('## Web実装（`packages/storage/src/application-script-syntax.ts`）との対応');
  lines.push('');
  lines.push('| 項目 | 原版（Nashorn） | Web（QuickJS） |');
  lines.push('| --- | --- | --- |');
  lines.push(
    '| 検査の種類 | `Compilable.compile()` のみ。実行なし | `evalCode(..., {type:"global", compileOnly:true})` のみ。実行なし |',
  );
  lines.push(
    '| 桁 | 0始まり（UTF-16単位。サロゲートペアは2桁） | 1始まりの**コードポイント**桁（サロゲートペア1桁）。UTF-16選択オフセットへは別変換 |',
  );
  lines.push(
    '| メッセージ | Nashorn固有の複合形式 | `SyntaxError: ...` 短形式。原版文字列との一致は主張しない |',
  );
  lines.push('| `const`/`let` | ES5.1として構文エラー | ES2020として有効。**方言差として明示** |');
  lines.push(
    '| 副作用 | なし（コンパイルのみ） | なし。ホスト関数を公開せず、VMは検査ごとに破棄 |',
  );
  lines.push('');
  lines.push(
    `ゲート: ${failures.length === 0 ? '全件一致。' : `不一致${failures.length}件。`}詳細は [editor-script-syntax-reference.json](editor-script-syntax-reference.json) 。`,
  );
  writeFileSync(OUTPUT_MD, lines.join('\n') + '\n', 'utf8');

  if (failures.length > 0) {
    console.error('VERIFY-EDITOR-SYNTAX: FAILED');
    for (const failure of failures) console.error(' - ' + failure);
    process.exit(1);
  }
  console.log(
    `VERIFY-EDITOR-SYNTAX: OK (${CASES.length} cases, compile-only, jar & source pinned)`,
  );
}

main();
