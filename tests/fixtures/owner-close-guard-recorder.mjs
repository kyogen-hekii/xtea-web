import { channel } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';

// Preload only for S12 experiments; never installed by the public host.
const file = process.env.XTEA_S12_GUARD_LOG;
if (file) {
  channel('xtea.owner-close.unported').subscribe(({ error, operation }) => {
    // Never capture request/parameter/SQL values. Retain call sites and the
    // fixed guard message plus the bridge operation (when supplied).
    appendFileSync(
      file,
      JSON.stringify({ pid: process.pid, message: error.message, operation, stack: error.stack }) +
        '\n',
    );
  });
}
