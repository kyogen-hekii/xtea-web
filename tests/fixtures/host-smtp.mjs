import net from 'node:net';
import { writeFileSync } from 'node:fs';
const [output, reject = ''] = process.argv.slice(2);
const messages = [];
const server = net.createServer((socket) => {
  let buffer = '',
    data = false,
    content = '',
    commands = [],
    auth = 0;
  socket.setEncoding('utf8');
  socket.write('220 fixture\r\n');
  socket.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (data) {
        if (line !== '.') {
          content += line + '\r\n';
          continue;
        }
        data = false;
        messages.push({ commands: [...commands], content });
        writeFileSync(output, JSON.stringify({ commands, content, messages }));
        socket.write(reject ? '550 fixture rejection\r\n' : '250 stored\r\n');
      } else {
        commands.push(line);
        if (auth === 1) {
          auth++;
          socket.write('334 UGFzc3dvcmQ6\r\n');
        } else if (auth === 2) {
          auth = 0;
          socket.write('235 authenticated\r\n');
        } else if (line.startsWith('EHLO')) socket.write('250-fixture\r\n250 AUTH LOGIN\r\n');
        else if (line === 'AUTH LOGIN') {
          auth = 1;
          socket.write('334 VXNlcm5hbWU6\r\n');
        } else if (line === 'DATA') {
          data = true;
          socket.write('354 send\r\n');
        } else if (line === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 ok\r\n');
      }
    }
  });
  socket.on('error', () => {});
});
server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\n'));
