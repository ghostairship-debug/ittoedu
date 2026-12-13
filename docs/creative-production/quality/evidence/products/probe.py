"""Run from this directory, e.g. python -X utf8 probe.py A then B then reopen."""
from pathlib import Path
from xml.dom import minidom as dom
from zipfile import ZipFile, ZIP_DEFLATED
from subprocess import run
import sys, json, time

here = Path(__file__).resolve().parent
original = next((here.parents[2] / "docs/creative-production/editions/2026-12-13").glob("*.pptx"))
page = "ppt/slides/slide2.xml"
lead = "四月和五月全港都开行了二百八十班船，"
tail = "五月准点的少了十七班，两条航线都变慢了"
profile = "-env:UserInstallation=" + (here / "lo-profile").as_uri()

def alltags(node, tag):
    return node.getElementsByTagNameNS("*", tag)

def first(node, tag):
    return alltags(node, tag)[0]

def content(node):
    return "".join(t.firstChild.data for t in alltags(node, "t") if t.firstChild)

def shape(doc, text):
    (s,) = [item for item in alltags(doc, "sp") if content(item) == text]
    return s

def settext(s, new):
    t, = alltags(s, "t")
    t.firstChild.data = new

def save(src, dest, edit):
    with ZipFile(src) as source, ZipFile(dest, "w", ZIP_DEFLATED) as out:
        for part in source.namelist():
            data = source.read(part)
            if part == page:
                d = dom.parseString(data)
                edit(d)
                data = d.toxml(encoding="utf-8")
            out.writestr(part, data)

def title(doc):
    s = shape(doc, "全港准点率下降，两条航线都变慢了")
    if mode == "A":
        settext(s, lead + tail)
        return
    settext(s, lead)
    first(s, "off").setAttribute("y", str(100 * 12700))
    first(s, "ext").setAttribute("cy", str(84 * 12700))
    for attr in ("rPr", "endParaRPr"):
        first(s, attr).setAttribute("sz", "3650")
    first(s, "spcPts").setAttribute("val", "4100")
    p = first(s, "p")
    lower = p.cloneNode(deep=True)
    settext(lower, tail)
    p.parentNode.appendChild(lower)

def convert(src, fmt, output):
    output.mkdir(exist_ok=True)
    run(["soffice.com",profile,"--headless","--convert-to",fmt,"--outdir",str(output),str(src)], check=True,timeout=55)
    return output / (src.stem + "." + fmt.split(":")[0])

def inspect(src):
    with ZipFile(src) as z:
        d = dom.parseString(z.read(page))
        sign = next(s for s in alltags(d,"sp") if content(s) in ["值班编辑", "校对小组", "校对二组"])
        head = next(s for s in alltags(d,"sp") if "两条航线都变慢了" in content(s))
        chartparts = [p for p in z.namelist() if p.startswith("ppt/charts/chart") and p.endswith(".xml")]
        return dict(path=src.name, title=content(head), titleSize=first(head,"rPr").getAttribute("sz"),
                    author=content(sign),angle=first(sign,"xfrm").getAttribute("rot"),
                    color=[e.getAttribute("val") for e in alltags(sign,"srgbClr")],
                    font=[e.getAttribute("typeface") for e in alltags(sign,"ea")],
                    authorId=first(sign,"cNvPr").getAttribute("id"),
                    notes=content(dom.parseString(z.read("ppt/notesSlides/notesSlide2.xml"))),
                    charts=chartparts, nativeTables=len(alltags(d,"tbl")))

def render(src):
    pdf = convert(src,"pdf",here)
    run(["pdftoppm","-f","2","-l","2","-scale-to","1152","-singlefile","-png",str(pdf),str(here / src.stem)], check=True)

mode = sys.argv[1]
start = time.monotonic()
records = []
if mode in ["A","B"]:
    if mode == "A":
        save(original, here / "signed.pptx", lambda d:settext(shape(d,"值班编辑"), "校对小组"))
        records = [inspect(original), inspect(here/"signed.pptx")]
        render(here/"signed.pptx")
    dest = here/(mode+".pptx")
    save(here/"signed.pptx", dest, title)
elif mode == "reopen":
    re = convert(here / "B.pptx", "pptx", here / "roundtrip")
    records = [inspect(re)]
    dest = here/"reedit.pptx"
    save(re, dest, lambda d: settext(shape(d, "校对小组"), "校对二组"))
else:
    raise ValueError(mode)
records.append(inspect(dest))
render(dest)
out = json.dumps({"elapsed_seconds":round(time.monotonic()-start,2),"records":records},indent=2,ensure_ascii=False)
print(out)
(here/(mode+".json")).write_text(out,encoding="utf8")
