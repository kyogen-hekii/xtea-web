// Civil dates are parsed in UTC, never interpreted as instants in the server's timezone.
// The format codes and patterns follow Driver EditCodes.HTML and XFUtility.java:1544-1680.
const codes = /^(?:en(?:00|01|10|11)|jp(?:00|01|10|11|20|21|30|31|40|41|50|51))$/;
const pad = (number: number, length = 2) => String(number).padStart(length, '0');
const englishMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const englishDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thur', 'Fri', 'Sat'];
const japaneseDays = ['日', '月', '火', '水', '木', '金', '土'];
const eras = [
  ['令和', 'R', '2019-05-01', 2019],
  ['平成', 'H', '1989-01-08', 1989],
  ['昭和', 'S', '1926-12-25', 1926],
  ['大正', 'T', '1912-07-30', 1912],
  ['明治', 'M', '1868-09-08', 1868],
] as const;

export function formatCivilDate(date: Date, format: unknown, localClock?: Date): string {
  if (typeof format !== 'string' || (format !== '' && !codes.test(format)))
    throw new Error('日付の表示形式を確認してください: ' + String(format));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const mm = pad(month),
    dd = pad(day);
  // XFUtility.getUserExpressionOfUtilDate(..., true): empty format includes
  // seconds and Java SimpleDateFormat's unpadded fractional millisecond (S).
  if (!format)
    return (
      `${pad(year, 4)}-${mm}-${dd}` +
      (localClock
        ? ` ${pad(localClock.getHours())}:${pad(localClock.getMinutes())}:${pad(localClock.getSeconds())}.${localClock.getMilliseconds()}`
        : '')
    );
  const time = localClock ? ` ${pad(localClock.getHours())}:${pad(localClock.getMinutes())}` : '';
  const suffix = format.endsWith('1');
  const weekday = date.getUTCDay();
  if (format.startsWith('en')) {
    const result =
      format[2] === '0'
        ? `${mm}/${dd}/${pad(year % 100)}`
        : `${englishMonths[month - 1]}${dd},${pad(year, 4)}`;
    return (suffix ? `${englishDays[weekday]},` : '') + result + time;
  }
  let result: string;
  switch (format[2]) {
    case '0':
      result = `${pad(year % 100)}/${mm}/${dd}`;
      break;
    case '1':
      result = `${pad(year, 4)}/${mm}/${dd}`;
      break;
    case '2':
      result = `${pad(year, 4)}年${mm}月${dd}日`;
      break;
    default: {
      const iso = `${pad(year, 4)}-${mm}-${dd}`;
      const era = eras.find(([, , start]) => iso >= start);
      if (!era) throw new Error('この日付の元号はサポートされていません: ' + iso);
      const yearInEra = pad(year - era[3] + 1);
      const label = format[2] === '5' ? era[0] : era[1];
      result =
        format[2] === '3'
          ? `${label}${yearInEra}/${mm}/${dd}`
          : `${label}${yearInEra}年${mm}月${dd}日`;
    }
  }
  // Japanese weekday is appended AFTER the date-time pattern, not before the clock.
  return result + time + (suffix ? `(${japaneseDays[weekday]})` : '');
}
