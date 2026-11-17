import { formatCivilDateParts } from '@xtea/model';

// Legacy session boundary: civil date arithmetic is UTC; current clock is server-local.
// Capture the local clock once here. Shared editing itself never reads the host timezone.
export function formatCivilDate(
  date: Date,
  format: unknown,
  localClock?: Date,
  range: 'storage' | 'projection' = 'storage',
): string {
  return formatCivilDateParts(
    {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      hour: localClock?.getHours(),
      minute: localClock?.getMinutes(),
      second: localClock?.getSeconds(),
      millisecond: localClock?.getMilliseconds(),
    },
    format,
    localClock !== undefined,
    range,
  );
}
