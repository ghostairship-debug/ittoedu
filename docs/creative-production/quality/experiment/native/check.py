"""Read Luna files after handoff, keep all editable copies under output/q13/native."""
import argparse
import json
from pathlib import Path
import shutil
import site
import subprocess
import tempfile
import time
from datetime import datetime
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[5]
OUT = ROOT / 'output/q13/native'
ACP = OUT.parent / 'acp'
OUT.mkdir(parents=True, exist_ok=True)
site.addsitedir(str(OUT / 'deps'))
import pymupdf
from PIL import Image
from win32com.client import DispatchEx


def render(pdf):
    pages, images = [], []
    with pymupdf.open(pdf) as doc:
        for i, page in enumerate(doc, 1):
            pix = page.get_pixmap(dpi=120)
            image = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
            if len(doc) > 1:
                image.save(pdf.with_name(f'{pdf.stem}-{i}.png'))
            images.append(image)
            pages.append(dict(mm=[round(n * 25.4 / 72, 1) for n in page.rect[2:]],
                              lines=[dict(y_mm=round(line['bbox'][1] * 25.4 / 72, 1),
                                          text=''.join(s['text'] for s in line['spans']))
                                     for b in page.get_text('dict', flags=0)['blocks']
                                     for line in b.get('lines', [])]))
    canvas = Image.new('RGB', (max(i.width for i in images),
                               sum(i.height for i in images) + 12 * (len(images) - 1)), '#cccccc')
    y = 0
    for im in images:
        canvas.paste(im, (0, y))
        y += im.height + 12
    canvas.save(pdf.with_suffix('.png'))
    return pages


def word(path, pdf):
    app = DispatchEx('Word.Application')
    doc = None
    try:
        app.DisplayAlerts = 0
        doc = app.Documents.Open(str(path), False, False, False)
        doc.ExportAsFixedFormat(str(pdf), 17)
        before = doc.Content.Text
        doc.Range(0, 0).InsertBefore('校样')
        doc.Save()
        doc.Close(False)
        doc = app.Documents.Open(str(path), False, True, False)
        return dict(renderer='Word ' + str(app.Version), original=before,
                    edit='insert 校样 at start', reopened=doc.Content.Text == '校样' + before)
    finally:
        if doc is not None:
            doc.Close(False)
        app.Quit()


def excel(path, pdf, args):
    app = DispatchEx('Excel.Application')
    book = None
    try:
        app.DisplayAlerts = False
        book = app.Workbooks.Open(str(path), 0, False)
        sheet = book.Worksheets(args.sheet)
        cells = [c for c in sheet.UsedRange if c.Value2 is not None]
        formulas = {c.Address.replace('$', ''): c.Formula for c in cells if c.HasFormula}

        def snapshot():
            return {c.Address.replace('$', ''): [c.Value2, c.Text] for c in cells}

        book.ExportAsFixedFormat(0, str(pdf))
        original = snapshot()
        west, pool = sheet.Range(args.west), sheet.Range(args.pool)
        start = pool.Value2
        cases = []
        # 36 / 5 is non-integral. Equality needs an auxiliary change to one reservoir.
        for n, reservoir in [(8, start), (7, start - 1), (0, start), (10**9, start), (8, start)]:
            if pool.Value2 != reservoir:
                pool.Value2 = reservoir
            west.Value2 = n
            cases.append(dict(west=n, first_pool=reservoir, values={
                addr: value for addr, value in snapshot().items() if addr in formulas}))
        book.Save()
        book.Close(False)
        book = app.Workbooks.Open(str(path), 0, True)
        sheet = book.Worksheets(args.sheet)
        cells = [c for c in sheet.UsedRange if c.Value2 is not None]
        after = snapshot()
        return dict(renderer='Excel ' + str(app.Version), original=original, formulas=formulas,
                    calculation=app.Calculation, west=args.west, first_pool=args.pool, cases=cases,
                    reopened=after.get(args.west, [None])[0] == 8 and
                    all(sheet.Range(addr).Formula == f for addr, f in formulas.items()), after=after)
    finally:
        if book is not None:
            book.Close(False)
        app.Quit()


def impress(path, pdf):
    with ZipFile(path) as archive:
        names = archive.namelist()
        slides, notes = [], []
        for i in range(1, 1 + sum(n.startswith('ppt/slides/slide') and n.endswith('.xml') for n in names)):
            slide = ET.fromstring(archive.read(f'ppt/slides/slide{i}.xml'))
            slides.append({t: len(slide.findall('.//{*}' + t)) for t in ['chart','sp','pic','tbl']})
            name = f'ppt/notesSlides/notesSlide{i}.xml'
            note = ET.fromstring(archive.read(name)) if name in names else []
            notes.append('\n'.join(''.join(t.text or '' for t in p.findall('.//{*}t'))
                                   for s in note.findall('.//{*}sp') if s.find('.//{*}ph[@type="body"]') is not None
                                   for p in s.findall('.//{*}p')) if name in names else '')
    pdf.with_suffix('.notes.txt').write_text('\n\n'.join(f'{i}\n{n}' for i, n in enumerate(notes, 1)), 'utf-8')
    with tempfile.TemporaryDirectory(dir=OUT) as tmp:
        profile = Path(tmp) / 'profile'
        for include_notes in (False, True):
            fmt = 'pdf:impress_pdf_Export'
            if include_notes:
                fmt += ':{"ExportNotesPages":{"type":"boolean","value":"true"},"ExportOnlyNotesPages":{"type":"boolean","value":"true"}}'
            subprocess.run(['soffice.com', '-env:UserInstallation=' + profile.as_uri(), '--headless',
                            '--convert-to', fmt, '--outdir', tmp, str(path)], check=True, timeout=90)
            out = pdf.with_suffix('.notes.pdf') if include_notes else pdf
            (Path(tmp) / path.with_suffix('.pdf').name).replace(out)
            if include_notes:
                render(out)
    return dict(renderer=subprocess.check_output(['soffice.com', '--version']).decode().strip(),
                slides=slides, notes=notes, embedded=[n for n in names if n.startswith('ppt/embeddings/') and not n.endswith('/')])


def run(label, args):
    started = datetime.now().astimezone().isoformat()
    t = time.monotonic()
    source, = [p for p in (ACP / label).iterdir() if p.suffix.lower() in ('.docx', '.xlsx', '.pptx')
               and not p.name.startswith('~$') and (args.file is None or p.name == args.file)]
    path = OUT / (label + '-copy' + source.suffix)
    pdf = OUT / (label + '.pdf')
    shutil.copyfile(source, path)
    if path.suffix.lower() == '.docx':
        result = word(path, pdf)
    elif path.suffix.lower() == '.xlsx':
        result = excel(path, pdf, args)
    else:
        result = impress(path, pdf)
    result.update(start=started, source=str(source.relative_to(ROOT)), pages=render(pdf))
    result.update(seconds=round(time.monotonic() - t, 2))
    (OUT / (label + '.json')).write_text(json.dumps(result, ensure_ascii=False, indent=2), 'utf-8')
    print(label, result['renderer'], len(result['pages']), 'pages', result.get('reopened'), result['seconds'], 's', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('labels', nargs='+')
    parser.add_argument('--file', help='Use this filename in a folder containing reference copies')
    parser.add_argument('--west', default='C9')
    parser.add_argument('--pool', default='C3')
    parser.add_argument('--sheet', type=int, default=1)
    args = parser.parse_args()
    for label in args.labels:
        run(label, args)
