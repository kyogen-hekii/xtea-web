// Only invoked by host-access tests with an explicitly granted Node executable.
if (process.argv[2] === 'overflow') process.stdout.write('x'.repeat(300000));
else if (process.argv[2] === 'timeout') {
  process.on('SIGTERM', () => {}); // The adapter must hard-kill, not wait forever on ignored TERM.
  setInterval(() => {}, 1000);
} else {
  process.stdout.write('first\r\n' + process.argv.slice(2).join('|') + '\r\n');
  process.exitCode = process.argv[2] === 'exit' ? 7 : 0;
}
