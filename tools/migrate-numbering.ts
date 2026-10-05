import { migrateLegacyNumbering } from '../packages/storage/src/numbering-migration';

const [source, destination, ...flags] = process.argv.slice(2);
if (
  !source ||
  !destination ||
  !flags.includes('--trust-legacy-numbering') ||
  flags.some((flag) => !['--trust-legacy-numbering', '--accept-lost-journal'].includes(flag))
) {
  console.error(
    'Usage: npx tsx tools/migrate-numbering.ts <offline-source.sqlite3> <new-destination.sqlite3> --trust-legacy-numbering [--accept-lost-journal]',
  );
  process.exitCode = 2;
} else {
  try {
    await migrateLegacyNumbering(source, destination, {
      trustLegacyNumbering: true,
      acceptLostJournal: flags.includes('--accept-lost-journal'),
    });
    console.log('New numbered DB/journal pair created; originals unchanged:', destination);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
