import { describe, expect, it } from 'vitest';
import { newDocument, newField, newTable } from '@xtea/model';
import {
  codeMask,
  displayScriptNames,
  editScriptLines,
  findInScript,
  replaceAllInScript,
} from './script-editing';

describe('script editing', () => {
  const document = newDocument('runtime', 'D', 'New');
  const primary = newTable('PRIMARY', '見出し');
  primary.fields = [newField('KEY', '番号'), newField('NAME', '重複')];
  const target = newTable('TARGET', '参照先');
  target.fields = [newField('KEY', '番号'), newField('NAME', '重複')];
  primary.references = [
    {
      id: 'ref',
      target: 'TARGET',
      alias: 'ALT',
      fields: [],
      targetFields: [],
      displayFields: [],
      enforce: false,
      attributes: {},
    },
  ];
  document.tables = [primary, target];
  it('translates scoped aliases and table operations without touching strings, comments, or the ID source', () => {
    const original = `PRIMARY_KEY.value + ALT_KEY.oldValue + TARGET_KEY.value;\n// ALT_KEY.value\nconst a = 'PRIMARY_KEY.value';\nconst op = session.createTableOperator(db, 'TARGET');\nop.addValue('KEY', 1);`;
    const shown = displayScriptNames(original, document, primary);
    expect(shown).toContain('見出し_番号.value + 参照先_番号.oldValue + TARGET_KEY.value');
    expect(shown).toContain("'PRIMARY_KEY.value'");
    expect(shown).toContain('// ALT_KEY.value');
    expect(shown).toContain("createTableOperator(db, '参照先')");
    expect(shown).toContain("op.addValue('番号', 1)");
    expect(original).toContain("op.addValue('KEY', 1)");
  });
  it('keeps field-like references inside templates after quoted interpolations untouched', () => {
    const source =
      'const text = `outer ${"x"}\n"quoted\n  PRIMARY_KEY.value  \n`; PRIMARY_KEY.value;';
    expect(displayScriptNames(source, document, primary)).toBe(
      source.replace('; PRIMARY_KEY.value;', '; 見出し_番号.value;'),
    );
  });
  it('does not guess ambiguous sources or unknown fields', () => {
    const duplicate = {
      ...primary,
      references: [...primary.references, { ...primary.references[0]!, id: 'other' }],
    };
    expect(displayScriptNames('ALT_KEY.value + ALT_MISSING.value', document, duplicate)).toBe(
      'ALT_KEY.value + ALT_MISSING.value',
    );
    expect(displayScriptNames('ALT_KEY.value', document, target)).toBe('ALT_KEY.value');
    const duplicatedFieldDoc = {
      ...document,
      tables: [{ ...target, fields: [...target.fields, target.fields[0]!] }],
    };
    const operation =
      "const op = session.createTableOperator('Select', 'TARGET'); op.addValue('KEY', 1);";
    expect(displayScriptNames(operation, duplicatedFieldDoc)).toContain("op.addValue('KEY', 1)");
  });
  it('does not guess an operator variable shadowed by another function parameter or reassigned', () => {
    const code = `function first() {\n  const op = session.createTableOperator('Select', 'TARGET');\n}\nfunction second(op) {\n  return op.getValueOf('KEY');\n}`;
    const shown = displayScriptNames(code, document);
    expect(shown).toContain("createTableOperator('Select', '参照先')");
    expect(shown).toContain("op.getValueOf('KEY')");
    const reassigned =
      "const op = session.createTableOperator('Select', 'TARGET'); op = other; op.getValueOf('KEY');";
    expect(displayScriptNames(reassigned, document)).toContain("op.getValueOf('KEY')");
    const safe =
      "function first() { const op = session.createTableOperator('Select', 'TARGET'); return op.getValueOf('KEY'); }";
    expect(displayScriptNames(safe, document)).toContain("op.getValueOf('番号')");
    const loop =
      "const op = session.createTableOperator('Select', 'TARGET'); while (op.next()) { value = op.getValueOf('KEY'); }";
    expect(displayScriptNames(loop, document)).toContain("op.getValueOf('番号')");
    expect(
      displayScriptNames(loop.replace('value =', 'const op = other; value ='), document),
    ).toContain("op.getValueOf('KEY')");
    const sibling =
      "const op = session.createTableOperator('Select', 'TARGET'); { op.next(); } { op.getValueOf('KEY'); }";
    expect(displayScriptNames(sibling, document)).toContain("op.getValueOf('番号')");
    const shadowed =
      "const op = session.createTableOperator('Select', 'TARGET'); { let op = other; op.getValueOf('KEY'); } { op.getValueOf('KEY'); }";
    const shadowShown = displayScriptNames(shadowed, document);
    expect(shadowShown).toContain("{ let op = other; op.getValueOf('KEY'); }");
    expect(shadowShown).toContain("{ op.getValueOf('番号'); }");
  });
  it('formats without changing multiline literal content, comment braces or nested indentation', () => {
    const template = 'const text = `first\n  second  \n`;\n  const after = 1;';
    expect(editScriptLines(template, 0, template.length, 'format').text).toBe(
      'const text = `first\n  second  \n`;\nconst after = 1;',
    );
    const nested = 'const text = `outside ${`inner\n  two  \n`} tail`;\n    const after = 1;';
    expect(editScriptLines(nested, 0, nested.length, 'format').text).toBe(
      'const text = `outside ${`inner\n  two  \n`} tail`;\nconst after = 1;',
    );
    const quotedInterpolation = 'const text = `outer ${"x"}\n"quoted\n  keep  \n`;';
    expect(editScriptLines(quotedInterpolation, 0, quotedInterpolation.length, 'format').text).toBe(
      quotedInterpolation,
    );
    const blank = 'const text = `one\n   \n two`;';
    expect(editScriptLines(blank, 0, blank.length, 'format').text).toBe(blank);
    const comment = 'if (ok) {\n  /* {\n   } */\n  if (yes) {\n  run();\n  }\n  next();\n}';
    expect(editScriptLines(comment, 0, comment.length, 'format').text).toBe(
      'if (ok) {\n\t/* {\n   } */\n\tif (yes) {\n\t\trun();\n\t}\n\tnext();\n}',
    );
    expect(
      editScriptLines('if (a) {\nif (b) {\nrun();\n}\nnext();\n}', 20, 35, 'format').text,
    ).toBe('if (a) {\nif (b) {\n\t\trun();\n\t}\n\tnext();\n}');
  });
  it('masks regex literals without losing synchronization with templates, comments and division', () => {
    const source = [
      'const marker = /[`"\\/]/gi; // `',
      'const fieldPattern = /PRIMARY_KEY.value[`/]/;',
      'const ratio = total / count / 2;',
      'const 東京 = ratio / 2;',
      'const guarded = /[/*`]/.test(marker) && /\\/`/.test(marker);',
      'if (guarded) /[`]/.test(marker);',
      'const text = `first ${ratio / 2} ${/`/.test(marker)}',
      '  PRIMARY_KEY.value  ',
      '`;',
      'PRIMARY_KEY.value;',
    ].join('\n');
    const mask = codeMask(source);
    expect(mask).not.toContain('`');
    expect(mask).toContain('total / count / 2');
    expect(mask).toContain('東京 = ratio / 2');
    expect(mask).not.toContain('/PRIMARY_KEY.value');
    expect(mask).toContain('PRIMARY_KEY.value;');
    expect(displayScriptNames(source, document, primary)).toBe(
      source.replace(/PRIMARY_KEY.value;$/, '見出し_番号.value;'),
    );
    expect(editScriptLines(source, 0, source.length, 'format').text).toContain(
      '\n  PRIMARY_KEY.value  \n',
    );
    const review = 'const marker = /`/;\nconst text = `first\n  keep  \n`;';
    const mixed = 'const result = total / /[\\/`]/.test(value);\nconst text = `first\n  keep  \n`;';
    expect(editScriptLines(mixed, 0, mixed.length, 'format').text).toBe(mixed);
    const property = 'const result = object.catch(x) / 2;\nconst text = `first\n  keep  \n`;';
    expect(editScriptLines(property, 0, property.length, 'format').text).toBe(property);
    expect(editScriptLines(review, 0, review.length, 'format').text).toBe(review);
  });
  it('declines formatting and name translation after an ambiguous slash, but keeps earlier code', () => {
    const source =
      'PRIMARY_KEY.value;\nif (ok) {} /`/;\nconst text = `first\n  PRIMARY_KEY.value  \n`;';
    expect(displayScriptNames(source, document, primary)).toBe(
      source.replace('PRIMARY_KEY.value;', '見出し_番号.value;'),
    );
    expect(editScriptLines(source, 0, source.length, 'format').text).toBe(source);
  });
  it('declines transformations at ASI slashes after statements, including labels', () => {
    const snippets = [
      'debugger\n/`/.test("");',
      'outer: while (true) { break outer\n/`/.test(""); }',
      'outer: while (true) { continue outer\n/`/.test(""); }',
      'debugger /* comment */\n/[\\/`]/.test("");',
      'debugger\u2028/`/.test("");',
    ];
    const review =
      'Aid_LOG_ID.value;\ndebugger\n/`/.test("");\nconst text = `first\n  Aid_LOG_ID.value  \n`;\n  const after = Aid_LOG_ID.value;';
    const protectedStarts = new Set<number>();
    const reviewMask = codeMask(review, protectedStarts);
    expect(reviewMask).not.toContain('`');
    expect(protectedStarts.has(review.indexOf('  Aid_LOG_ID.value  '))).toBe(true);
    expect(editScriptLines(review, 0, review.length, 'format').text).toBe(review);
    for (const statement of snippets) {
      expect(() => new Function(statement)).not.toThrow();
      const source =
        'PRIMARY_KEY.value;\n' + statement + '\nconst text = `first\n  PRIMARY_KEY.value  \n`;';
      const shown = displayScriptNames(source, document, primary);
      expect(shown).toBe(source.replace('PRIMARY_KEY.value;', '見出し_番号.value;'));
      const formatted = editScriptLines(source, 0, source.length, 'format').text;
      expect(formatted).toContain('\n  PRIMARY_KEY.value  \n');
      expect(displayScriptNames(formatted, document, primary)).toContain(
        '\n  PRIMARY_KEY.value  \n',
      );
    }
  });
  it('handles same-line division and prefix/postfix increments, but declines a newline slash', () => {
    const source =
      'const \\u0061 = 4;\nlet n = 1; ++n / 2; n++ / 2;\nconst text = `first\n  PRIMARY_KEY.value  \n`;\nPRIMARY_KEY.value;';
    expect(codeMask(source)).toContain('PRIMARY_KEY.value;');
    expect(displayScriptNames(source, document, primary)).toBe(
      source.replace(/PRIMARY_KEY.value;$/, '見出し_番号.value;'),
    );
    expect(editScriptLines(source, 0, source.length, 'format').text).toBe(source);
    // A slash after ++ on a new line is contextual: never treat a backtick as code.
    const uncertain = 'n++\n/`/.test("");\nconst text = `first\n  keep  \n`;';
    expect(editScriptLines(uncertain, 0, uncertain.length, 'format').text).toBe(uncertain);
  });
  it('maps length-expanding Unicode folds to original selection and replacement offsets', () => {
    expect(findInScript('İX', 'X', 0)).toEqual([1, 2]);
    expect(findInScript('İX', 'i\u0307', 0)).toEqual([0, 1]);
    expect(findInScript('İX', 'x', 0)).toEqual([1, 2]);
    expect(replaceAllInScript('İX', 'X', 'Y', 0).text).toBe('İY');
    expect(replaceAllInScript('İX', 'i\u0307', 'A', 0).text).toBe('AX');
    expect(replaceAllInScript('İXİX', 'X', 'Y', 2).text).toBe('İXİY');
    expect(findInScript('ΟΣ ΟΣ', 'ΟΣ', 1)).toEqual([3, 5]);
    expect(findInScript('ΟΣ ΟΣ', 'ΟΣ', 5)).toEqual([0, 2]);
    expect(replaceAllInScript('ΟΣ ΟΣ', 'ΟΣ', 'N', 0).text).toBe('N N');
  });
  it('preserves surrounding text and offers indentation, toggle, formatting, and wrapped find', () => {
    const text = 'one\n  alpha\n  beta\nend';
    const toggled = editScriptLines(text, 5, 17, 'comment');
    expect(toggled.text).toBe('one\n  //alpha\n  //beta\nend');
    expect(editScriptLines(toggled.text, toggled.start, toggled.end, 'comment').text).toBe(text);
    expect(editScriptLines(text, 6, 6, 'indent').text).toBe('one\n\t  alpha\n  beta\nend');
    expect(editScriptLines('if (ok) {\n x();\n}', 0, 20, 'format').text).toBe(
      'if (ok) {\n\tx();\n}',
    );
    expect(findInScript(text, 'ONE', 10)).toEqual([0, 3]);
  });
});
