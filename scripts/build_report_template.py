#!/usr/bin/env python3
"""Turns one of the lab's finished Word reports into a blank template the app can fill.

    python3 scripts/build_report_template.py finished.docx config.json templates/reports/out.docx

Every value on the finished report is swapped for a {{name}} marker, the result
rows are cut down to one repeating row, and the signature pictures are taken out
(a draft made by the app is never signed). The layout, fonts, logo and wording
stay exactly as the lab made them. Re-run this if the lab changes a report form.

config.json:
  fields     names for the report's fill-in fields, in the order they appear
  texts      {"text on the finished report": "name"} for values typed outside fields
  unsignAfter  text after which every picture is a signature
  signatures   who each of those pictures belongs to, in order: [{"role": "tester"}, {"role": "signatory"}]
"""
import json, re, sys, zipfile, html

src, cfg_path, out = sys.argv[1:4]
cfg = json.load(open(cfg_path))
z = zipfile.ZipFile(src)
xml = z.read('word/document.xml').decode('utf8')

def run_start(pos):
    a, b = xml.rfind('<w:r>', 0, pos), xml.rfind('<w:r ', 0, pos)
    return max(a, b)

# 1. fill-in fields -> markers
marks = list(re.finditer(r'<w:fldChar\b[^>]*w:fldCharType="(begin|separate|end)"', xml))
spans, i, n = [], 0, 0
while i < len(marks):
    if marks[i].group(1) == 'begin':
        j = i + 1
        sep = None
        while marks[j].group(1) != 'end':
            if marks[j].group(1) == 'separate': sep = marks[j]
            j += 1
        start = run_start(marks[i].start())
        end = xml.index('</w:r>', marks[j].start()) + len('</w:r>')
        inner = xml[(sep or marks[i]).end():marks[j].start()]
        rpr = re.search(r'<w:rPr>.*?</w:rPr>', inner, re.S)
        rpr = re.sub(r'<w:noProof/>', '', rpr.group(0)) if rpr else ''
        if n >= len(cfg['fields']): sys.exit(f'more fields in the document than names in the config ({n + 1})')
        spans.append((start, end, rpr, cfg['fields'][n])); n += 1
        i = j
    i += 1
if n != len(cfg['fields']): sys.exit(f'the document has {n} fields but the config names {len(cfg["fields"])}')
for start, end, rpr, key in reversed(spans):
    xml = xml[:start] + f'<w:r>{rpr}<w:t xml:space="preserve">{{{{{key}}}}}</w:t></w:r>' + xml[end:]
xml = re.sub(r'<w:bookmark(Start|End)\b[^>]*/>', '', xml)

# 2. values typed as plain text -> markers. Word sometimes splits one value over
# several runs; when a whole paragraph reads as the value, it is put back in one piece.
def rejoin(literal):
    global xml
    for m in re.finditer(r'<w:p\b.*?</w:p>', xml, re.S):
        ts = list(re.finditer(r'(<w:t(?: [^>]*)?>)([^<]*)(</w:t>)', m.group(0)))
        if len(ts) > 1 and html.unescape(''.join(t.group(2) for t in ts)).strip() == literal:
            para = m.group(0)
            for k, t in reversed(list(enumerate(ts))):
                para = para[:t.start(2)] + (html.escape(literal, quote=False) if k == 0 else '') + para[t.end(2):]
            xml = xml[:m.start()] + para + xml[m.end():]
            return
for literal, key in cfg.get('texts', {}).items():
    rejoin(literal)
    pat = re.compile(r'(<w:t(?: [^>]*)?>)' + re.escape(html.escape(literal, quote=False)) + r'\s*(</w:t>)')
    if not pat.search(xml): sys.exit(f'text not found in the document: {literal}')
    xml = pat.sub(lambda m: f'<w:t xml:space="preserve">{{{{{key}}}}}</w:t>', xml)

# 3. one repeating result row: keep the first row holding a {{r.…}} marker, drop the rest
rows = [m for m in re.finditer(r'<w:tr\b.*?</w:tr>', xml, re.S) if '{{r.' in m.group(0)]
for m in reversed(rows[1:]):
    xml = xml[:m.start()] + xml[m.end():]

# 4. signatures: each signature picture after the given text becomes an empty,
# named slot ("rIdSigTester", "rIdSigSignatory"). The picture itself is taken out
# of the file; the app puts a signature there only when that person signs.
dropped = []
if cfg.get('unsignAfter'):
    at = xml.index(html.escape(cfg['unsignAfter'], quote=False))
    head, tail = xml[:at], xml[at:]
    slots = list(cfg.get('signatures', []))
    def slot(m):
        d = m.group(0)
        dropped.append(re.search(r'r:embed="(\w+)"', d).group(1))
        if not slots: sys.exit('more signature pictures than names in the config')
        sig = slots.pop(0)
        d = re.sub(r'r:embed="\w+"', 'r:embed="rIdSig%s"' % sig['role'].capitalize(), d)
        d = re.sub(r' descr="[^"]*"', '', d)
        if 'cx' in sig:  # a wider box than the lab's picture had
            d = re.sub(r'(<(?:wp:extent|a:ext) )cx="\d+" cy="\d+"', r'\1cx="%d" cy="%d"' % (sig['cx'], sig['cy']), d)
        return d
    tail = re.sub(r'<w:drawing>.*?</w:drawing>', slot, tail, flags=re.S)
    if slots: sys.exit('fewer signature pictures than names in the config')
    xml = head + tail
rels = z.read('word/_rels/document.xml.rels').decode('utf8')
gone = set()
for rid in dropped:
    if f'r:embed="{rid}"' in xml: continue
    m = re.search(r'<Relationship\b[^>]*Id="%s"[^>]*/>' % rid, rels)
    gone.add('word/' + re.search(r'Target="([^"]+)"', m.group(0)).group(1))
    rels = rels.replace(m.group(0), '')

with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as o:
    for item in z.infolist():
        if item.filename in gone: continue
        data = z.read(item.filename)
        if item.filename == 'word/document.xml': data = xml.encode('utf8')
        if item.filename == 'word/_rels/document.xml.rels': data = rels.encode('utf8')
        if item.filename == 'docProps/core.xml':  # no author names or dates from the finished report
            data = re.sub(rb'<(dc:creator|cp:lastModifiedBy)>.*?</\1>', rb'<\1>W.H. Laboratories</\1>', data)
        o.writestr(item.filename, data)
print(out, 'markers:', sorted(set(re.findall(r'\{\{([\w.]+)\}\}', xml))), 'signature slots:', re.findall(r'rIdSig\w+', xml)[::2])
