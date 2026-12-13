"""从第二轮生产台账重建离线画廊。仓库根目录执行
python -B docs/creative-production/quality/round2/gallery/build.py

Office 印样需要本机 native/check.py 的 proof.pdf、Poppler 的 pdftoppm 和 Pillow。
缺少本机 PDF 时沿用已随画廊保存的页图。GLX 直接引用实玩截图。
"""
import json
from pathlib import Path
import subprocess
import tempfile
from xml.etree import ElementTree
from zipfile import ZipFile


HERE = Path(__file__).resolve().parent
BASE = HERE.parent
RUNS = BASE / 'metrics' / 'runs'
NATIVE = BASE.parents[3] / 'output' / 'q14' / 'native'
PREVIEWS = HERE / 'pages'


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def link(path):
    return path.relative_to(BASE).as_posix() if path and path.is_file() else None


def heading(file):
    # 只从已交付的原件取标题，不读委托。Office 取首页首段或工作簿表头。
    with ZipFile(file) as package:
        if file.suffix == '.glx':
            return json.loads(package.read('project.json'))['title']
        xml = {'.docx': 'word/document.xml', '.pptx': 'ppt/slides/slide1.xml',
               '.xlsx': 'xl/sharedStrings.xml'}[file.suffix]
        if xml not in package.namelist():
            xml = 'xl/worksheets/sheet1.xml'
        root = ElementTree.fromstring(package.read(xml))
        return next((t.text.strip() for t in root.iterfind('.//{*}t')
                     if t.text and t.text.strip()), file.name)


def office_pages(tag):
    pdf = NATIVE / tag / 'proof.pdf'
    pages = sorted(PREVIEWS.glob(f'{tag}-*.webp'))
    if pdf.is_file():
        from PIL import Image
        with tempfile.TemporaryDirectory() as scratch:
            subprocess.run(['pdftoppm', '-png', '-scale-to-x', '700', '-scale-to-y', '-1',
                            str(pdf), str(Path(scratch) / 'page')], check=True)
            rendered = []
            for path in sorted(Path(scratch).glob('page-*.png')):
                page = int(path.stem.split('-')[-1])
                target = PREVIEWS / f'{tag}-{page:03}.webp'
                with Image.open(path) as image:
                    image.save(target, quality=90)
                rendered.append(target)
            pages = sorted(rendered)
    return [[link(p), f'第 {i} 页'] for i, p in enumerate(pages, 1)]


def glx_frames(tag):
    folder = BASE / 'glxcheck' / tag
    record = folder / 'record.json'
    frames = {p.stem: p for p in sorted(folder.glob('*.jpg')) if p.stem != 'edited'}
    # 依交接稿实际操作顺序排列。另存、重开后的副本不混进来。
    order = []
    if record.exists():
        for key, run in read_json(record).items():
            if key != 'edited' and isinstance(run, dict):
                order.extend(step.get('frame') for step in run.get('steps', []))
    order = dict.fromkeys(order + list(frames))
    return [[link(frames[k]), k] for k in order if k in frames]


def sample(tag, row, verdict):
    name, first = row.get('file'), row.get('firstFile')
    file = RUNS / name if name else None
    saved = link(file)
    glx = tag.endswith('G')
    record = BASE / 'glxcheck' / tag / 'README.md' if glx else BASE / 'native' / 'evidence' / f'{tag}.json'
    return {
        'id': tag, 'title': heading(file) if saved else '暂无原件',
        'file': saved, 'first': link(RUNS / first) if first and first != name else None,
        'evidence': link(RUNS / row['evidence']) if row.get('evidence') else None,
        'record': link(record),
        'calculation': link(BASE / 'calculation' / f'{tag}.md') if tag.endswith('X') else None,
        'blind': verdict.get('blind'),
        'reviews': [link(BASE / 'reviews' / file) for file in verdict.get('reviews', [])],
        'pages': (glx_frames(tag) if glx else office_pages(tag)) if saved else [],
        'run': row.get('status'), 'draft': row.get('firstFullMs'), 'end': row.get('endMs'),
        'rework': row.get('reworkCount'), 'tokens': (row.get('usage') or {}).get('totalTokens'),
        'status': verdict.get('status'), 'reason': verdict.get('reason'),
    }


def main():
    PREVIEWS.mkdir(exist_ok=True)
    source = read_json(BASE / 'metrics' / 'measurements.json')
    path = BASE / 'verdicts.json'
    verdicts = read_json(path) if path.exists() else {}
    samples = {tag: sample(tag, row, verdicts.get(tag, {})) for tag, row in source.items()}
    data = json.dumps(samples, ensure_ascii=False, separators=(',', ':')).replace('<', r'\u003c')
    template = (HERE / 'gallery.html.in').read_text(encoding='utf-8')
    output = BASE / '作品对照.html'
    output.write_text(template.replace('/* SAMPLES */', data), encoding='utf-8')
    saved = [s for s in samples.values() if s['file']]
    missing = [s['id'] for s in saved if not s['pages']]
    print(f'{len(saved)}/{len(samples)} files, {len(verdicts)} verdicts, '
          f'{sum(len(s["pages"]) for s in saved)} views, {output.stat().st_size:,} HTML bytes, '
          f'{sum(p.stat().st_size for p in PREVIEWS.glob("*.webp")):,} preview bytes')
    if missing:
        print('No preview for:', ', '.join(missing))


if __name__ == '__main__':
    main()
