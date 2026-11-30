"""Turns the lab's Process Traveler template (exported from Google Sheets as .xlsx)
into public/traveler-template.json, so the app prints the same grid cell for cell.

    python3 scripts/build_traveler_template.py process.xlsx public/traveler-template.json 46 27 18.75
    python3 scripts/build_traveler_template.py welding.xlsx public/traveler-welding.json 32 18 15.75
    python3 scripts/build_traveler_template.py asme.xlsx    public/traveler-asme.json    81 19 15.75 37

Arguments: the .xlsx, the output, last row and last column of the printed area,
the height (pt) Sheets gives rows with no set height, and optionally the row
each further page starts on. Run it again whenever the lab changes a template."""
import json
import sys

import openpyxl
from openpyxl.utils import get_column_letter as L

LAST_ROW, LAST_COL = int(sys.argv[3]), int(sys.argv[4])
BREAKS = [int(x) for x in sys.argv[6:]]
PX_PER_PT = 96 / 72
BORDER_PX = {None: 0, 'hair': 1, 'thin': 1, 'dotted': 1, 'dashed': 1, 'medium': 2, 'thick': 3, 'double': 3}

ws = openpyxl.load_workbook(sys.argv[1]).active
default_h = float(sys.argv[5])
cols = [round((ws.column_dimensions[L(c)].width or ws.sheet_format.defaultColWidth or 8.43) * 7 + 5) for c in range(1, LAST_COL + 1)]
rows = [round((ws.row_dimensions[r].height or default_h) * PX_PER_PT) for r in range(1, LAST_ROW + 1)]

origin, covered = {}, set()
for m in ws.merged_cells.ranges:
    if m.min_row > LAST_ROW or m.min_col > LAST_COL:
        continue
    origin[(m.min_row, m.min_col)] = (min(m.max_row, LAST_ROW), min(m.max_col, LAST_COL))
    for r in range(m.min_row, m.max_row + 1):
        for c in range(m.min_col, m.max_col + 1):
            if (r, c) != (m.min_row, m.min_col):
                covered.add((r, c))

def side(cell, name):
    b = getattr(cell.border, name, None) if cell.border else None
    return BORDER_PX.get(b.style if b else None, 1)

cells = []
for r in range(1, LAST_ROW + 1):
    for c in range(1, LAST_COL + 1):
        if (r, c) in covered:
            continue
        cell = ws.cell(r, c)
        r2, c2 = origin.get((r, c), (r, c))
        far = ws.cell(r2, c2)
        out = {'a': f'{L(c)}{r}', 'r': r, 'c': c}
        if r2 > r: out['rs'] = r2 - r + 1
        if c2 > c: out['cs'] = c2 - c + 1
        # a merged cell takes its top/left edge from the first cell and bottom/right from the last
        b = [side(cell, 'top'), max(side(far, 'right'), side(ws.cell(r, c2), 'right')), max(side(far, 'bottom'), side(ws.cell(r2, c), 'bottom')), side(cell, 'left')]
        if any(b): out['b'] = b
        v = cell.value
        if isinstance(v, bool):
            out['chk'] = True
        elif isinstance(v, float) and 0 < v < 1:
            out['v'] = f'{v:.3f}'[1:]          # .505 specimen sizes, shown as the sheet shows them
        elif v is not None:
            out['v'] = str(v).replace('&amp;', '&')
        if cell.fill.fill_type == 'solid' and cell.fill.fgColor.rgb not in (None, '00000000', 'FFFFFFFF') and isinstance(cell.fill.fgColor.rgb, str):
            out['bg'] = '#' + cell.fill.fgColor.rgb[-6:]
        f, al = cell.font, cell.alignment
        out['fs'] = f.sz or 10
        if f.b: out['bold'] = True
        if f.u: out['u'] = True
        if al.horizontal: out['ha'] = al.horizontal
        if al.vertical: out['va'] = al.vertical
        if al.wrap_text or (isinstance(v, str) and '\n' in v): out['wrap'] = True
        cells.append(out)

json.dump({'cols': cols, 'rows': rows, 'breaks': BREAKS, 'cells': cells}, open(sys.argv[2], 'w'), separators=(',', ':'))
print(f'{len(cells)} cells, {sum(cols)} px wide, {sum(rows)} px tall')
