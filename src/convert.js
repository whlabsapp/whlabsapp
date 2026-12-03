// The lab's own document converter. Turns what customers send (PDFs, Word and
// Excel files, saved emails, text) into plain text so the AI step only has to
// read text. Scans and photos have no text to extract; those are passed on as
// they are for the AI to read as images.
import zlib from 'node:zlib';

const ext = (name) => (String(name).match(/\.([A-Za-z0-9]+)$/) || [])[1]?.toLowerCase() || '';
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const tidy = (text) => text.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

// ---- zip (docx and xlsx are zip files of XML) ----

export function unzip(buffer) {
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip file');
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(at) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(at + 10);
    const size = buffer.readUInt32LE(at + 20);
    const nameLen = buffer.readUInt16LE(at + 28);
    const extraLen = buffer.readUInt16LE(at + 30);
    const commentLen = buffer.readUInt16LE(at + 32);
    const local = buffer.readUInt32LE(at + 42);
    const name = buffer.toString('utf8', at + 46, at + 46 + nameLen);
    files.set(name, () => {
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const raw = buffer.subarray(start, start + size);
      return method === 0 ? raw : zlib.inflateRawSync(raw, { maxOutputLength: 50 * 1024 * 1024 });
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

function docxText(buffer) {
  const files = unzip(buffer);
  const xml = files.get('word/document.xml')?.().toString('utf8');
  if (!xml) throw new Error('no document inside');
  const para = (p) => unxml(p.replace(/<w:instrText[\s\S]*?<\/w:instrText>/g, '').replace(/<w:tab\/>/g, '\t').replace(/<w:br[^>]*\/>/g, '\n').replace(/<(?!\/?w:t[ >])[^>]+>/g, '').replace(/<\/?w:t[^>]*>/g, ''));
  const out = [];
  // tables become rows of cells separated by " | "; everything else is paragraphs
  for (const block of xml.split(/(<w:tbl>[\s\S]*?<\/w:tbl>)/)) {
    if (block.startsWith('<w:tbl>')) {
      for (const row of block.match(/<w:tr[ >][\s\S]*?<\/w:tr>/g) || []) {
        const cells = (row.match(/<w:tc>[\s\S]*?<\/w:tc>/g) || []).map((c) => (c.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []).map(para).join(' ').trim());
        if (cells.some(Boolean)) out.push(cells.join(' | '));
      }
    } else {
      for (const p of block.match(/<w:p[ >][\s\S]*?<\/w:p>/g) || []) { const t = para(p).trim(); if (t) out.push(t); }
    }
  }
  return out.join('\n');
}

function xlsxText(buffer) {
  const files = unzip(buffer);
  const shared = [];
  const sst = files.get('xl/sharedStrings.xml')?.().toString('utf8') || '';
  for (const si of sst.match(/<si>[\s\S]*?<\/si>/g) || []) shared.push(unxml((si.match(/<t[^>]*>([\s\S]*?)<\/t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join('')));
  const out = [];
  for (const name of [...files.keys()].filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()) {
    const xml = files.get(name)().toString('utf8');
    for (const row of xml.match(/<row[ >][\s\S]*?<\/row>/g) || []) {
      const cells = (row.match(/<c [\s\S]*?(?:<\/c>|\/>)/g) || []).map((c) => {
        const v = (c.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        if (v === undefined) return unxml((c.match(/<t[^>]*>([\s\S]*?)<\/t>/) || [])[1] || '');
        return /t="s"/.test(c) ? shared[Number(v)] || '' : unxml(v);
      });
      if (cells.some((x) => x.trim())) out.push(cells.join(' | '));
    }
  }
  return out.join('\n');
}

// ---- saved emails (.eml) ----

function decodeBody(body, encoding) {
  const enc = (encoding || '').toLowerCase();
  if (enc === 'base64') return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  if (enc === 'quoted-printable') return Buffer.from(body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16))), 'binary').toString('utf8');
  return body;
}
function emlPart(raw) {
  const split = raw.search(/\r?\n\r?\n/);
  const head = split < 0 ? raw : raw.slice(0, split);
  const body = split < 0 ? '' : raw.slice(split).replace(/^\r?\n\r?\n/, '');
  const headers = {};
  for (const line of head.replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) { const m = line.match(/^([\w-]+):\s*(.*)$/); if (m) headers[m[1].toLowerCase()] = m[2]; }
  return { headers, body };
}
function emlText(buffer) {
  const top = emlPart(buffer.toString('utf8'));
  const find = (part, want) => {
    const type = part.headers['content-type'] || 'text/plain';
    const boundary = (type.match(/boundary="?([^";]+)"?/i) || [])[1];
    if (boundary) {
      for (const piece of part.body.split(`--${boundary}`).slice(1)) {
        if (piece.startsWith('--')) break;
        const found = find(emlPart(piece.replace(/^\r?\n/, '')), want);
        if (found) return found;
      }
      return null;
    }
    return type.toLowerCase().startsWith(want) ? decodeBody(part.body, part.headers['content-transfer-encoding']) : null;
  };
  let text = find(top, 'text/plain');
  if (!text) { const html = find(top, 'text/html'); if (html) text = unxml(html.replace(/<(br|\/p|\/div|\/tr)[^>]*>/gi, '\n').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ')); }
  const h = top.headers;
  return [`From: ${h.from || ''}`, `To: ${h.to || ''}`, `Date: ${h.date || ''}`, `Subject: ${h.subject || ''}`, '', text || ''].join('\n');
}

// ---- PDF ----

async function pdfPages(buffer) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(buffer), useSystemFonts: true, isEvalSupported: false, verbosity: 0 }).promise;
  const pages = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent();
    // rebuild lines from each fragment's position on the page
    const lines = new Map();
    for (const item of content.items) {
      if (!item.str || !item.str.trim()) continue;
      const y = Math.round(item.transform[5] / 3) * 3;
      if (!lines.has(y)) lines.set(y, []);
      lines.get(y).push([item.transform[4], item.str]);
    }
    pages.push([...lines.entries()].sort((a, b) => b[0] - a[0]).map(([, parts]) => parts.sort((a, b) => a[0] - b[0]).map((p) => p[1]).join(' ').replace(/\s+/g, ' ').trim()).join('\n'));
  }
  await doc.destroy();
  return pages;
}

// Returns one of:
//   { mode: 'text', text, pages }      text was extracted here; the AI reads only this
//   { mode: 'pdf', pages }             a scan: the PDF itself goes to the AI
//   { mode: 'image', mediaType }       a photo: the image goes to the AI
//   { mode: 'skip', reason }           kept with the job but not read
export async function convert(name, buffer) {
  const e = ext(name);
  try {
    if (e === 'pdf') {
      const pages = await pdfPages(buffer);
      const letters = pages.map((p) => p.replace(/\s/g, '').length);
      // every page needs real text; one scanned page means the whole file is read as images
      if (pages.length && letters.every((n) => n >= 80)) return { mode: 'text', pages: pages.length, text: tidy(pages.map((p, i) => (pages.length > 1 ? `--- page ${i + 1} ---\n${p}` : p)).join('\n\n')) };
      return { mode: 'pdf', pages: pages.length };
    }
    if (IMAGE_TYPES[e]) return { mode: 'image', mediaType: IMAGE_TYPES[e] };
    if (e === 'docx') return { mode: 'text', text: tidy(docxText(buffer)) };
    if (e === 'xlsx') return { mode: 'text', text: tidy(xlsxText(buffer)) };
    if (e === 'eml') return { mode: 'text', text: tidy(emlText(buffer)) };
    if (e === 'txt' || e === 'csv') return { mode: 'text', text: tidy(buffer.toString('utf8')) };
  } catch (err) {
    return { mode: 'skip', reason: `could not be opened (${err.message})` };
  }
  return { mode: 'skip', reason: 'this kind of file cannot be read automatically; it is kept with the job' };
}
