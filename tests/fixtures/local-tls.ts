import { generateKeyPairSync, sign } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIPv4 } from 'node:net';

/** Self-signed test-only certificate. No external executable, certificate store,
 * network CA, tracked private key or production dependency is involved. */
export function localTlsFixture(directory: string, additionalIpv4: readonly string[] = []) {
  if (additionalIpv4.some((address) => !isIPv4(address)))
    throw new Error('TLS fixture SAN requires literal IPv4 addresses.');
  const addresses = [...new Set(['127.0.0.1', ...additionalIpv4])];
  const der = (tag: number, ...parts: Uint8Array[]) => {
    const body = Buffer.concat(parts);
    const length =
      body.length < 128
        ? Buffer.from([body.length])
        : (() => {
            const bytes: number[] = [];
            let value = body.length;
            while (value) {
              bytes.unshift(value & 255);
              value >>>= 8;
            }
            return Buffer.from([0x80 | bytes.length, ...bytes]);
          })();
    return Buffer.concat([Buffer.from([tag]), length, body]);
  };
  const seq = (...parts: Uint8Array[]) => der(0x30, ...parts);
  const oid = (hex: string) => der(6, Buffer.from(hex, 'hex'));
  const integer = (value: number) => der(2, Buffer.from([value]));
  const algorithm = seq(oid('2a864886f70d01010b'), der(5));
  const name = seq(der(0x31, seq(oid('550403'), der(0x0c, Buffer.from('localhost')))));
  const utc = (date: Date) =>
    der(
      0x17,
      Buffer.from(date.toISOString().replace(/[-:]/g, '').replace('T', '').slice(2, 14) + 'Z'),
    );
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const san = seq(
    der(0x82, Buffer.from('localhost')),
    ...addresses.map((address) => der(0x87, Buffer.from(address.split('.').map(Number)))),
  );
  const tbs = seq(
    der(0xa0, integer(2)),
    integer(1),
    algorithm,
    name,
    seq(utc(new Date(Date.now() - 86400_000)), utc(new Date(Date.now() + 365 * 86400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(seq(oid('551d11'), der(4, san)))),
  );
  const certDer = seq(tbs, algorithm, der(3, Buffer.from([0]), sign('sha256', tbs, privateKey)));
  const cert =
    '-----BEGIN CERTIFICATE-----\n' +
    certDer
      .toString('base64')
      .match(/.{1,64}/g)!
      .join('\n') +
    '\n-----END CERTIFICATE-----\n';
  const key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const certificate = join(directory, 'test-cert.pem'),
    keyPath = join(directory, 'test-key.pem');
  writeFileSync(certificate, cert, { mode: 0o600 });
  writeFileSync(keyPath, key, { mode: 0o600 });
  return { certificate, key: keyPath, ca: cert };
}
