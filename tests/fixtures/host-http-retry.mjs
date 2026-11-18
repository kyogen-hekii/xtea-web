// Offline transport lifecycle controls for the shared HTTP retry adapter.
import http from 'node:http';
import { writeFileSync } from 'node:fs';
const requests = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (chunk) => chunks.push(chunk));
  req.on('end', () => {
    const url = new URL(req.url, 'http://localhost');
    requests.push({ method: req.method, url: req.url, body: Buffer.concat(chunks).toString() });
    writeFileSync(process.argv[2], JSON.stringify(requests));
    if (url.pathname === '/broken') {
      req.socket.destroy();
    } else if (
      url.pathname === '/recover' &&
      requests.filter((r) => r.url === req.url).length <= 2
    ) {
      req.socket.destroy();
    } else if (url.pathname === '/truncated') {
      res.writeHead(200, { 'content-length': 200, connection: 'close' });
      res.flushHeaders(); // Deliberately deliver headers before the broken response body.
      res.end('partial');
    } else if (url.pathname === '/malformed') {
      req.socket.end('not an HTTP status line\r\n\r\n');
    } else if (url.pathname === '/headers') {
      res.setHeader('X-Large', 'x'.repeat(Number(url.searchParams.get('bytes') ?? 20000)));
      res.end('small body');
    } else if (url.pathname === '/header-count') {
      for (let i = 0; i < Number(url.searchParams.get('count') ?? 1100); i++)
        res.setHeader('X-' + i.toString(36), 'a');
      res.end('small body');
    } else if (url.pathname === '/trailers' || url.pathname === '/trailer-count') {
      res.writeHead(200, { 'transfer-encoding': 'chunked' });
      res.write('small body');
      res.addTrailers(
        url.pathname === '/trailers'
          ? { 'X-Large': 'x'.repeat(20000) }
          : Object.fromEntries(
              Array.from({ length: 1100 }, (_, i) => ['X-' + i.toString(36), 'a']),
            ),
      );
      res.end();
    } else if (url.pathname === '/informational-count') {
      req.socket.end(
        'HTTP/1.1 103 Early Hints\r\n' +
          Array.from({ length: 1100 }, (_, i) => 'X-' + i.toString(36) + ': a\r\n').join('') +
          '\r\nHTTP/1.1 200 OK\r\nContent-Length: 1\r\nConnection: close\r\n\r\nx',
      );
    } else if (url.pathname === '/chunk-extensions') {
      req.socket.end(
        'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n1;x=' +
          'a'.repeat(20000) +
          '\r\nx\r\n0\r\n\r\n',
      );
    } else if (url.pathname === '/loop') {
      res.writeHead(302, { location: '/loop' });
      res.end();
    } else if (url.pathname === '/xml-depth') {
      res.end('<ZIP_result>' + '<v>'.repeat(64) + '</v>'.repeat(64) + '</ZIP_result>');
    } else if (url.pathname === '/xml-nodes') {
      res.end('<ZIP_result>' + '<v/>'.repeat(100000) + '</ZIP_result>');
    } else if (url.pathname === '/xml-malformed') {
      res.end('<ZIP_result><value>');
    } else if (url.pathname === '/large') {
      res.end(Buffer.alloc(2 * 1024 * 1024 + 1));
    } else {
      res.end('complete response');
    }
  });
});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\n'));
