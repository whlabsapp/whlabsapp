// Fills one of the lab's Word report templates (see scripts/build_report_template.py).
// A template is the lab's own report with each value replaced by a {{name}} marker
// and one table row of {{r.name}} markers that is repeated for every result.
import zlib from 'node:zlib';
import { unzip } from './convert.js';

const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

// Writes a zip file: [{ name, data: Buffer }].
export function zip(files) {
  const parts = []; const central = []; let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name, 'utf8');
    const packed = zlib.deflateRawSync(f.data);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(0x0800, 6); head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0, 10); head.writeUInt16LE(0x21, 12); // a fixed date: 1980-01-01
    head.writeUInt32LE(zlib.crc32(f.data), 14); head.writeUInt32LE(packed.length, 18); head.writeUInt32LE(f.data.length, 22); head.writeUInt16LE(name.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(20, 4); dir.writeUInt16LE(20, 6);
    head.copy(dir, 8, 6, 30); // flags through name length are the same in both records
    dir.writeUInt32LE(offset, 42);
    parts.push(head, name, packed); central.push(dir, name);
    offset += 30 + name.length + packed.length;
  }
  const dirSize = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dirSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

// values: { name: text }. rows: [{ name: text }] for the repeating result row.
export function fillDocx(template, values, rows = []) {
  const files = unzip(template);
  let xml = files.get('word/document.xml')().toString('utf8');
  xml = xml.replace(/<w:tr\b(?:(?!<\/w:tr>)[\s\S])*?\{\{r\.[\s\S]*?<\/w:tr>/, (row) => rows.map((r) => row.replace(/\{\{r\.(\w+)\}\}/g, (m, k) => esc(r[k]))).join(''));
  xml = xml.replace(/\{\{(\w+)\}\}/g, (m, k) => esc(values[k]));
  return zip([...files.keys()].filter((n) => !n.endsWith('/')).map((name) => ({ name, data: name === 'word/document.xml' ? Buffer.from(xml, 'utf8') : files.get(name)() })));
}
