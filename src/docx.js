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

// Width and height of a PNG, read from its header.
export function pngSize(png) {
  if (!Buffer.isBuffer(png) || png.length < 33 || png.readUInt32BE(0) !== 0x89504e47 || png.readUInt32BE(4) !== 0x0d0a1a0a || png.toString('latin1', 12, 16) !== 'IHDR') return null;
  const width = png.readUInt32BE(16); const height = png.readUInt32BE(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

// values: { name: text }. rows: [{ name: text }] for the repeating result row.
// signatures: { tester: pngBuffer, signatory: pngBuffer }. A signature slot with no
// signature is removed, so an unsigned draft shows an empty line.
export function fillDocx(template, values, rows = [], signatures = {}) {
  const files = unzip(template);
  const out = new Map([...files.keys()].filter((n) => !n.endsWith('/')).map((n) => [n, null]));
  let xml = files.get('word/document.xml')().toString('utf8');
  xml = xml.replace(/<w:tr\b(?:(?!<\/w:tr>)[\s\S])*?\{\{r\.[\s\S]*?<\/w:tr>/, (row) => rows.map((r) => row.replace(/\{\{r\.(\w+)\}\}/g, (m, k) => esc(r[k]))).join(''));
  xml = xml.replace(/\{\{(\w+)\}\}/g, (m, k) => esc(values[k]));

  let rels = files.get('word/_rels/document.xml.rels')?.().toString('utf8');
  xml = xml.replace(/<w:r>(?:(?!<\/w:r>)[\s\S])*?<w:drawing>(?:(?!<\/w:drawing>)[\s\S])*?r:embed="rIdSig(\w+)"[\s\S]*?<\/w:drawing><\/w:r>/g, (run, who) => {
    const role = who.toLowerCase(); const png = signatures[role]; const size = png && pngSize(png);
    if (!size || !rels) return '';
    // fit the signature inside the box the lab's own signature picture had
    const box = run.match(/<wp:extent cx="(\d+)" cy="(\d+)"/);
    const scale = Math.min(Number(box[1]) / size.width, Number(box[2]) / size.height);
    const cx = Math.round(size.width * scale); const cy = Math.round(size.height * scale);
    out.set(`word/media/signature-${role}.png`, png);
    rels = rels.replace('</Relationships>', `<Relationship Id="rIdSig${who}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/signature-${role}.png"/></Relationships>`);
    // a floating picture is centred in the space the lab's picture took
    const shifted = run.replace(/(<wp:positionH\b[^>]*><wp:posOffset>)(-?\d+)/, (m, head, x) => `${head}${Number(x) + Math.round((Number(box[1]) - cx) / 2)}`);
    return shifted.replace(/(<(?:wp:extent|a:ext) )cx="\d+" cy="\d+"/g, `$1cx="${cx}" cy="${cy}"`);
  });
  out.set('word/document.xml', Buffer.from(xml, 'utf8'));
  if (rels) out.set('word/_rels/document.xml.rels', Buffer.from(rels, 'utf8'));
  let types = files.get('[Content_Types].xml')?.().toString('utf8');
  if (types && !/Extension="png"/.test(types)) { types = types.replace(/(<Types[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>'); out.set('[Content_Types].xml', Buffer.from(types, 'utf8')); }
  return zip([...out].map(([name, data]) => ({ name, data: data || files.get(name)() })));
}
