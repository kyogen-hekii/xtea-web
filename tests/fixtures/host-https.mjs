import https from 'node:https';
import { createSecureContext } from 'node:tls';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Local-only TLS fixture. The default certificate has ONLY the chosen IP SAN;
// distinct DNS certificates require the caller to send the corresponding SNI.
const [root, output, literalIdentity] = process.argv.slice(2);
const pair = (name) => ({
  cert: readFileSync(join(root, name, 'test-cert.pem')),
  key: readFileSync(join(root, name, 'test-key.pem')),
});
const contexts = Object.fromEntries(
  ['first.test', 'second.test'].map((host) => [host, createSecureContext(pair(host))]),
);
const events = { sni: [], requests: [] };
const save = () => writeFileSync(output, JSON.stringify(events));
save();
const server = https.createServer(
  {
    ...pair(literalIdentity),
    SNICallback(hostname, callback) {
      events.sni.push(hostname);
      save();
      // Unknown names get a trusted but wrong certificate, not a TLS abort.
      callback(null, contexts[hostname] ?? contexts['first.test']);
    },
  },
  (req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const entry = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('ascii'),
        servername: req.socket.servername,
        localAddress: req.socket.localAddress,
      };
      events.requests.push(entry);
      save();
      const url = new URL(req.url, 'https://localhost');
      if (url.pathname === '/redirect') {
        res.writeHead(Number(url.searchParams.get('status') ?? 302), {
          location: url.searchParams.get('to'),
        });
        res.end();
        return;
      }
      res.setHeader('content-type', 'application/json; charset=UTF-8');
      res.end(JSON.stringify(entry));
    });
  },
);
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\n'));
