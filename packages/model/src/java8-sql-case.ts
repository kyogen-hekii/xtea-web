import { java8SqlCaseData } from './java8-sql-case-data';

/** Java8 en/ja use the same default casing rules. The only contextual lower
 * mapping is final sigma; dotted I is the unconditional two-unit expansion.
 * Word segmentation is an independent implementation of the numeric category
 * and finite word/number rules in BreakIteratorRules:130–203, not Intl or a
 * host Unicode regex. Data/maps are immutable and contain no project state. */
export function createJava8SqlCase(data: typeof java8SqlCaseData) {
  const mappings = (encoded: string) =>
    new Map(
      encoded
        .split(';')
        .filter(Boolean)
        .map((entry) => {
          const [key, result] = entry.split(':');
          return [
            Number.parseInt(key!, 16),
            String.fromCodePoint(...result!.split(',').map((value) => Number.parseInt(value, 16))),
          ] as const;
        }),
    );
  const upper = mappings(data.upper),
    lower = mappings(data.lower);
  const cls = (encoded: string) =>
    '[' +
    encoded
      .split(',')
      .filter(Boolean)
      .map((range) =>
        range
          .split('-')
          .map((cp) => '\\u{' + cp + '}')
          .join('-'),
      )
      .join('') +
    ']';
  const letter = cls(data.letter),
    mark = cls(data.mark),
    number = cls(data.number);
  const word =
    '(?:' +
    letter +
    mark +
    '*)+(?:' +
    cls(data.midword) +
    '(?:' +
    letter +
    mark +
    '*)+)*(?:[\u0964\u0965])?';
  const numeric = '(?:' + number + mark + '*)+(?:["\u0027,\u066b.](?:' + number + mark + '*)+)*';
  const post = '[%&\u00a2\u066a\u2030\u2031]';
  const body = '(?:' + word + ')?(?:' + numeric + '(?:' + word + '))*(?:' + numeric + post + '?)?';
  const words = new RegExp(
    '(?:' +
      cls(data.prenum) +
      '(?:' +
      numeric +
      '(?:' +
      word +
      '))*(?:' +
      numeric +
      post +
      '?)?|' +
      body +
      ')',
    'uy',
  );
  const ignored = new RegExp(cls(data.format), 'u'),
    cased = new RegExp(cls(data.cased), 'u');
  return (text: string, uppercase: boolean): string => {
    // Preserve supplementary and unpaired UTF-16 units as Java String does.
    const chars = Array.from(text);
    const finals = new Set<number>();
    if (!uppercase && chars.includes('\u03a3')) {
      const significant = chars
        .map((char, index) => ({ char, index }))
        .filter(({ char }) => !ignored.test(char));
      const clean = significant.map(({ char }) => char).join('');
      let offset = 0,
        ordinal = 0;
      while (offset < clean.length) {
        words.lastIndex = offset;
        const match = words.exec(clean);
        const length = match?.[0].length || (clean.codePointAt(offset)! > 65535 ? 2 : 1);
        const end = offset + length;
        const segment: typeof significant = [];
        while (ordinal < significant.length && offset < end) {
          const current = significant[ordinal++]!;
          segment.push(current);
          offset += current.char.length;
        }
        let before = false,
          remaining = segment.filter(({ char }) => cased.test(char)).length;
        for (const current of segment) {
          const isCased = cased.test(current.char);
          if (isCased) remaining--;
          if (current.char === '\u03a3' && before && remaining === 0) finals.add(current.index);
          before ||= isCased;
        }
      }
    }
    const map = uppercase ? upper : lower;
    return chars
      .map((char, index) =>
        finals.has(index) ? '\u03c2' : (map.get(char.codePointAt(0)!) ?? char),
      )
      .join('');
  };
}
export const java8SqlCase = createJava8SqlCase(java8SqlCaseData);
export function java8SqlCaseFunctionSource(): string {
  return (
    'const java8SqlCaseData = ' +
    JSON.stringify(java8SqlCaseData) +
    ';\nconst java8SqlCase = (' +
    createJava8SqlCase.toString() +
    ')(java8SqlCaseData);'
  );
}
