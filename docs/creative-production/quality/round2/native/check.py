"""Batch native Office checks on disposable copies of completed Luna files."""
import argparse
from contextlib import contextmanager
from datetime import datetime
import json
from pathlib import Path
import re
import shutil
import site
import time
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[5]
OUT = ROOT / 'output/q14/native'
site.addsitedir(str(ROOT / 'output/q13/native/deps'))
import psutil
import pymupdf
import pythoncom
from win32com.client import DispatchEx


APPS = {'.docx': ('Word', 'Documents'), '.xlsx': ('Excel', 'Workbooks'),
        '.pptx': ('PowerPoint', 'Presentations')}
MARK = '【校样】'


def render(pdf):
    pages = []
    with pymupdf.open(pdf) as doc:
        for i, page in enumerate(doc, 1):
            image = page.get_pixmap(dpi=180, alpha=False)
            image.save(pdf.with_name(f'{i}.png'))
            pages.append(dict(page=i, pixels=[image.width, image.height],
                              mm=[round(n * 25.4 / 72, 1) for n in (page.rect.width, page.rect.height)],
                              text=page.get_text()))
    return pages


@contextmanager
def office(suffix):
    name, collection = APPS[suffix]
    # PowerPoint can return an existing server even with DispatchEx.
    if name == 'PowerPoint' and any((p.info['name'] or '').lower() == 'powerpnt.exe'
                                   for p in psutil.process_iter(['name'])):
        raise RuntimeError('PowerPoint already running. Skipped to avoid sharing the live instance.')
    app = DispatchEx(name + '.Application')
    files = getattr(app, collection)
    if app.Visible or files.Count:
        raise RuntimeError(f'{name} did not start as an empty hidden instance.')
    try:
        if name != 'PowerPoint':
            app.DisplayAlerts = False
        yield app
    finally:
        if not files.Count and not app.Visible:
            app.Quit()


@contextmanager
def opened(app, path, readonly=True):
    suffix = path.suffix.lower()
    if suffix == '.docx':
        file = app.Documents.Open(str(path), ConfirmConversions=False, ReadOnly=readonly,
                                  AddToRecentFiles=False, Visible=False)
    elif suffix == '.xlsx':
        file = app.Workbooks.Open(str(path), UpdateLinks=0, ReadOnly=readonly,
                                  IgnoreReadOnlyRecommended=True, AddToMru=False)
    else:
        file = app.Presentations.Open(str(path), -1 if readonly else 0, 0, 0)  # WithWindow=False
    try:
        if bool(file.ReadOnly) != readonly:
            raise RuntimeError(f'Unexpected read-only mode ({file.ReadOnly})')
        yield file
    finally:
        if suffix == '.pptx':
            file.Close()
        else:
            file.Close(False)


def word(app, path, pdf, result, _):
    with opened(app, path) as doc:
        doc.ExportAsFixedFormat(str(pdf), 17)
        result.update(original=doc.Content.Text, tables=doc.Tables.Count,
                      images=doc.InlineShapes.Count, shapes=doc.Shapes.Count)
    with opened(app, path, False) as doc:
        doc.Range(0, 0).InsertBefore(MARK)
        result.update(edit=dict(position=0, insert=MARK))
        doc.Save()
    with opened(app, path) as doc:
        result.update(reopened=doc.Content.Text == MARK + result['original'])


def snapshot(book):
    cells, formulas = {}, {}
    for sheet in book.Worksheets:
        for kind in (2, -4123):  # xlCellTypeConstants, xlCellTypeFormulas
            try:
                areas = sheet.UsedRange.SpecialCells(kind).Areas
            except pythoncom.com_error:  # no cells of this kind
                continue
            for area in areas:
                for cell in area.Cells:
                    addr = sheet.Name + '!' + cell.Address.replace('$', '')
                    cells[addr] = [cell.Value2, cell.Text]
                    if kind == -4123:
                        formulas[addr] = cell.Formula
    return cells, formulas


def select_input(book, cells, formulas, spec):
    if spec:
        addr, value = spec.rsplit('=', 1)
        sheet, _, cell = addr.rpartition('!')
        addr = (sheet or book.Worksheets(1).Name) + '!' + cell.replace('$', '').upper()
        if addr not in cells or addr in formulas or type(cells[addr][0]) not in (float, int):
            raise ValueError(f'{addr} is not a numeric input')
        return addr, float(value)
    candidates = [addr for addr, (v, _) in cells.items()
                  if addr not in formulas and type(v) in (float, int)]
    if not candidates:
        raise ValueError('No numeric constant found for the edit test')
    # Prefer an actual formula precedent. Excel traces dependents on the active sheet.
    addr = candidates[0]
    for candidate in candidates:
        sheet, cell = candidate.rsplit('!', 1)
        try:
            if book.Worksheets(sheet).Range(cell).DirectDependents.Count:
                addr = candidate
                break
        except pythoncom.com_error:
            continue
    return addr, cells[addr][0] + 1


def excel(app, path, pdf, result, spec):
    with opened(app, path) as book:
        app.CalculateFull()
        book.ExportAsFixedFormat(0, str(pdf))
        original, formulas = snapshot(book)
        result.update(original=original, formulas=formulas, calculation=app.Calculation,
                      sheets=[dict(name=s.Name, charts=s.ChartObjects().Count) for s in book.Worksheets])
        addr, new = select_input(book, original, formulas, spec)
    sheet, cell = addr.rsplit('!', 1)
    with opened(app, path, False) as book:
        book.Worksheets(sheet).Range(cell).Value2 = new
        app.CalculateFull()
        values, _ = snapshot(book)
        changes = {key: dict(before=original[key], after=values[key])
                   for key in formulas if values[key][0] != original[key][0]}
        result.update(edit=dict(input=addr, before=original[addr][0], after=new),
                      changed=changes)
        book.Save()
    with opened(app, path) as book:
        app.CalculateFull()
        after, saved = snapshot(book)
        result.update(after=after, formulasPreserved=saved == formulas,
                      reopened=after.get(addr, [None])[0] == new and saved == formulas and
                      all(after.get(key) == values[key] for key in formulas))


def shapes(items):
    for item in items:
        if item.Type == 6:  # msoGroup
            yield from shapes(item.GroupItems)
        else:
            yield item


def slide_data(slide):
    texts, pictures, charts, tables = [], [], [], []
    for shape in shapes(slide.Shapes):
        if shape.HasTextFrame and shape.TextFrame.HasText:
            texts.append(shape.TextFrame.TextRange.Text)
        if shape.Type in (11, 13, 28, 29):
            pictures.append(dict(name=shape.Name, alt=shape.AlternativeText))
        if shape.HasChart:
            charts.append(shape.Name)
        if shape.HasTable:
            table = shape.Table
            tables.append([[table.Cell(row, col).Shape.TextFrame.TextRange.Text
                            for col in range(1, table.Columns.Count + 1)]
                           for row in range(1, table.Rows.Count + 1)])
    notes = [s.TextFrame.TextRange.Text for s in slide.NotesPage.Shapes
             if (s.Type != 14 or s.PlaceholderFormat.Type == 2) and s.HasTextFrame and s.TextFrame.HasText]
    return dict(slide=slide.SlideIndex, shapes=slide.Shapes.Count, texts=texts, notes=notes,
                pictures=pictures, charts=charts, tables=tables)


def powerpoint(app, path, pdf, result, _):
    with ZipFile(path) as archive:
        result.update(embedded=[n for n in archive.namelist() if n.startswith('ppt/embeddings/')])
    with opened(app, path) as deck:
        deck.ExportAsFixedFormat(str(pdf), 2, 2, 0, 1, 1, 0, None)
        slides = [slide_data(s) for s in deck.Slides]
        result.update(slides=slides, slideCount=len(slides))
    with opened(app, path, False) as deck:
        slide = deck.Slides(1)
        target = next((s for s in shapes(slide.Shapes) if s.HasTextFrame and s.TextFrame.HasText), None)
        if target is None:
            target = slide.Shapes.AddTextbox(1, 10, 10, 120, 36)
        target.TextFrame.TextRange.InsertBefore(MARK)
        result.update(edit=dict(slide=1, shape=target.Name, insert=MARK))
        expected = slide_data(slide)
        deck.Save()
    with opened(app, path) as deck:
        changed = slide_data(deck.Slides(1))
        result.update(reopened=deck.Slides.Count == len(slides) and
                      changed['texts'] == expected['texts'] and changed['notes'] == slides[0]['notes'] and
                      any(t.startswith(MARK) for t in changed['texts']))


def run(tag, args):
    started = time.monotonic()
    result = dict(tag=tag, start=datetime.now().astimezone().isoformat(), ok=False)
    folder = OUT / tag
    folder.mkdir(parents=True, exist_ok=True)
    pdf = folder / 'proof.pdf'
    report = folder / 'result.json'
    try:
        files = [p for p in (args.acp / tag).iterdir() if p.is_file() and not p.name.startswith('~$')
                 and p.suffix.lower() in APPS and (not args.file or p.name == args.file)]
        if len(files) != 1:
            raise ValueError(f'Expected one Office file, found {len(files)}: {[p.name for p in files]}')
        source = files[0]
        suffix = source.suffix.lower()
        result.update(source=str(source.resolve()), copy='edit' + suffix)
        path = folder / result['copy']
        shutil.copyfile(source, path)
        pdf.unlink(missing_ok=True)
        for old in folder.glob('*.png'):
            if old.stem.isdecimal():
                old.unlink()
        try:
            with office(suffix) as app:
                result.update(renderer=APPS[suffix][0] + ' ' + app.Version)
                check = {'.docx': word, '.xlsx': excel, '.pptx': powerpoint}[suffix]
                check(app, path, pdf, result, args.inputs.get(tag))
        finally:
            if pdf.exists():
                pages = render(pdf)
                result.update(pages=pages, pageCount=len(pages))
        result['ok'] = bool(result.get('pageCount') and result['reopened'] and
                            (suffix != '.xlsx' or result['changed']))
    except Exception as exc:
        result.update(error=f'{type(exc).__name__}: {exc}')
    result.update(seconds=round(time.monotonic() - started, 2))
    report.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print(tag, result.get('renderer', ''), result.get('pageCount', 0), 'pages',
          'reopened', result.get('reopened'), 'changed', len(result.get('changed', {})),
          result['seconds'], 's', 'OK' if result['ok'] else result.get('error', 'CHECK'), flush=True)
    return result['ok']


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tags', nargs='+')
    parser.add_argument('--acp', type=Path, default=OUT.parent / 'acp')
    parser.add_argument('--file', help='exact filename if there are multiple documents')
    parser.add_argument('--input', action='append', default=[], metavar='TAG=[SHEET!]CELL=NUMBER')
    args = parser.parse_args()
    if any(Path(t).name != t or t in ('.', '..') for t in args.tags):
        parser.error('Use folder names as tags')
    args.inputs = dict(item.split('=', 1) for item in args.input)
    checks = [run(tag, args) for tag in args.tags]
    raise SystemExit(0 if all(checks) else 1)
