// Hand-built fixture with one BIFF8 worksheet inside a CFB v3 file; no workbook dependency.
export function sessionXlsFixture(mini: boolean, corrupt?: 'cycle' | 'encrypted') {
  const end = 0xfffffffe;
  const free = 0xffffffff;
  const record = (id: number, body: Buffer = Buffer.alloc(0)) => {
    const h = Buffer.alloc(4);
    h.writeUInt16LE(id);
    h.writeUInt16LE(body.length, 2);
    return Buffer.concat([h, body]);
  };
  const words = (...values: number[]) => {
    const body = Buffer.alloc(values.length * 2);
    values.forEach((n, i) => body.writeUInt16LE(n, i * 2));
    return body;
  };
  const bof = (kind: number) => record(0x0809, words(0x600, kind, 0, 0, 0, 0, 0, 0));
  const bound = Buffer.alloc(9);
  bound[6] = 1;
  bound[8] = 'S'.charCodeAt(0);
  const global = () => [
    bof(5),
    record(0x0085, bound),
    record(0x00e0, words(0, 0, 0, 0, 0, 0, 0, 0, 0, 0)),
    record(0x00e0, words(0, 14, 0, 0, 0, 0, 0, 0, 0, 0)),
    record(
      0x00fc,
      Buffer.concat([
        words(1, 0, 1, 0, 2),
        Buffer.from([9]),
        words(1),
        Buffer.from('日本', 'utf16le'),
        words(0, 1),
      ]),
    ),
    ...(corrupt === 'encrypted' ? [record(0x002f, words(0))] : []),
    record(0x000a),
  ];
  bound.writeUInt32LE(Buffer.concat(global()).length);
  const date = Buffer.alloc(8);
  date.writeDoubleLE(45351);
  const numeric = Buffer.alloc(8);
  numeric.writeDoubleLE(12.5);
  const sheet = [
    bof(16),
    record(0x00fd, words(0, 0, 0, 0, 0)),
    record(0x0203, Buffer.concat([words(0, 1, 0), numeric])),
    record(0x0205, Buffer.concat([words(0, 2, 0), Buffer.from([1, 0])])),
    record(0x0203, Buffer.concat([words(0, 3, 1), date])),
    record(
      0x0006,
      Buffer.concat([words(0, 4, 0), numeric, words(0, 0, 0, 3), Buffer.from([0x1e, 12, 0])]),
    ),
    record(0x027e, words(1, 0, 0, 30, 0)), // RK integer 7
    record(0x0208, words(4, 0, 0, 0, 0, 0, 0, 0)),
    record(0x000a),
  ];
  const workbook = Buffer.concat([...global(), ...sheet]);
  const length = mini ? workbook.length : 4096;
  const count = mini ? 1 : 8;
  const file = Buffer.alloc((3 + count + Number(mini)) * 512);
  const head = file.subarray(0, 512),
    fat = file.subarray(512, 1024),
    directory = file.subarray(1024, 1536);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head);
  head.writeUInt16LE(0x003e, 24);
  Buffer.from(words(3, 0xfffe, 9, 6)).copy(head, 26);
  head.writeUInt32LE(1, 44);
  head.writeUInt32LE(1, 48);
  head.writeUInt32LE(4096, 56);
  head.writeUInt32LE(mini ? 3 : end, 60);
  head.writeUInt32LE(Number(mini), 64);
  head.writeUInt32LE(end, 68);
  head.fill(0xff, 76);
  head.writeUInt32LE(0, 76);
  fat.fill(0xff);
  fat.writeUInt32LE(0xfffffffd);
  fat.writeUInt32LE(end, 4);
  for (let i = 0; i < count; i++)
    fat.writeUInt32LE(corrupt === 'cycle' ? 2 : i === count - 1 ? end : i + 3, (i + 2) * 4);
  const dirEntry = (
    offset: number,
    name: string,
    kind: number,
    child: number,
    start: number,
    bytes: number,
  ) => {
    directory.write(name, offset, 'utf16le');
    directory.writeUInt16LE((name.length + 1) * 2, offset + 64);
    directory[offset + 66] = kind;
    directory[offset + 67] = 1;
    directory.writeUInt32LE(free, offset + 68);
    directory.writeUInt32LE(free, offset + 72);
    directory.writeUInt32LE(child, offset + 76);
    directory.writeUInt32LE(start, offset + 116);
    directory.writeUInt32LE(bytes, offset + 120);
  };
  dirEntry(0, 'Root Entry', 5, 1, mini ? 2 : end, mini ? 512 : 0);
  dirEntry(128, 'Workbook', 2, free, mini ? 0 : 2, length);
  workbook.copy(file, 1536);
  if (mini) {
    fat.writeUInt32LE(end, 12);
    const minifat = file.subarray(2048);
    minifat.fill(0xff);
    const miniCount = Math.ceil(length / 64);
    for (let i = 0; i < miniCount; i++)
      minifat.writeUInt32LE(i === miniCount - 1 ? end : i + 1, i * 4);
  }
  return file;
}
