import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
const magic = Buffer.from('28b52ffd', 'hex');
export function* events(file) {
  const b = fs.readFileSync(file);
  let start = 0;
  let carry = '';
  if (!b.subarray(0, 4).equals(magic)) throw Error('unrecognized DSH data');
  while (start < b.length) {
    let next = b.indexOf(magic, start + 4),
      line;
    while (true) {
      try {
        const frm = b.subarray(start, next < 0 ? b.length : next);
        line = zlib.zstdDecompressSync(frm, { maxOutputLength: 128 * 1024 * 1024 }).toString('utf8');
        break;
      } catch {
        if (next < 0) throw Error('DSH data still being written');
        next = b.indexOf(magic, next + 4);
      }
    }
    const rows = (carry + line).split('\n');
    carry = rows.pop();
    for (const r of rows) if (r.trim()) yield JSON.parse(r);
    start = next < 0 ? b.length : next;
  }
  if (carry.trim()) yield JSON.parse(carry);
}
export function enumerate(base) {
  let dirs = fs.readdirSync(base, { withFileTypes: true });
  return dirs
    .filter((x) => x.isDirectory() && !x.isSymbolicLink())
    .flatMap((d) =>
      fs
        .readdirSync(path.join(base, d.name), { withFileTypes: true })
        .filter((v) => v.isFile() && !v.isSymbolicLink() && /^session\.v[34]\.jsonl\.zstd$/.test(v.name))
        .map((v) => path.join(base, d.name, v.name)),
    );
}
export function header(file) {
  let fd = fs.openSync(file, 'r'),
    b = Buffer.alloc(65536);
  try {
    b = b.subarray(0, fs.readSync(fd, b));
  } finally {
    fs.closeSync(fd);
  }
  const end = b.indexOf(magic, 4);
  try {
    return JSON.parse(
      zlib
        .zstdDecompressSync(b.subarray(0, end < 0 ? b.length : end), { maxOutputLength: 8000000 })
        .toString('utf8')
        .split('\n')[0],
    );
  } catch {
    return events(file).next().value;
  }
}
