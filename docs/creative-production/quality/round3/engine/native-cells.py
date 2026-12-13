"""Combine PowerPoint measurements with the saved slide order, speaker notes and chart caches."""

import json
import posixpath
import sys
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from PIL import Image

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "c": "http://schemas.openxmlformats.org/drawingml/2006/chart",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}
RID = "{%s}id" % NS["r"]


def relationships(package, part):
    folder, name = posixpath.split(part)
    rels = posixpath.join(folder, "_rels", name + ".rels")
    if rels not in package.namelist():
        return {}
    return {
        rel.get("Id"): (rel.get("Type").split("/")[-1],
                        posixpath.normpath(posixpath.join(folder, unquote(rel.get("Target")))).lstrip("/"))
        for rel in ET.fromstring(package.read(rels))
        if rel.get("TargetMode") != "External"
    }


def paragraphs(root):
    return [
        "".join("\n" if n.tag.endswith("}br") else n.text or "" for n in para.iter()
                if n.tag.endswith(("}t", "}br")))
        for para in root.findall(".//a:p", NS)
    ]


def speaker_notes(root):
    result = []
    for shape in root.findall(".//p:sp", NS):
        ph = shape.find("p:nvSpPr/p:nvPr/p:ph", NS)
        if ph is None or ph.get("type") in (None, "body", "obj"):
            result.extend(paragraphs(shape))
    return "\n".join(result)


def chart_field(field):
    def points(container):
        data = {int(p.get("idx")): p.findtext("c:v", None, NS) for p in container.findall("c:pt", NS)}
        count = field.find(".//c:ptCount", NS)
        size = max(max(data, default=-1) + 1, int(count.get("val")) if count is not None else 0)
        return [data.get(i) for i in range(size)]

    levels = field.findall(".//c:lvl", NS)
    if levels:
        values = [points(level) for level in levels]
        if len(values) == 1:
            values = values[0]
    else:
        container = field.find(".//c:pt/..", NS)
        values = points(container) if container is not None else [v.text for v in field.findall("c:v", NS)]
    result = {"values": values}
    for tag in ("f", "formatCode"):
        value = field.findtext(".//c:" + tag, None, NS)
        if value:
            result["formula" if tag == "f" else tag] = value
    return result


def chart_data(root):
    chart = {"text": [s for s in paragraphs(root) if s], "series": []}
    for plot in root.findall(".//c:plotArea/*", NS):
        for series in plot.findall("c:ser", NS):
            item = {"type": plot.tag.split("}")[-1]}
            for key, tag in (("name", "tx"), ("categories", "cat"), ("values", "val"),
                             ("x", "xVal"), ("y", "yVal"), ("bubbleSize", "bubbleSize")):
                field = series.find("c:" + tag, NS)
                if field is not None:
                    item[key] = chart_field(field)
            chart["series"].append(item)
    return chart


def overhang(rect, frame):
    x, y, w, h = rect
    left, top, width, height = frame
    values = [left - x, top - y, x + w - left - width, y + h - top - height]
    return {side: round(v, 2) for side, v in zip(("left", "top", "right", "bottom"), values) if v > 1}


def extract(package, report):
    presentation = "ppt/presentation.xml"
    order = ET.fromstring(package.read(presentation)).findall("p:sldIdLst/p:sldId", NS)
    rel = relationships(package, presentation)
    warnings = []
    for page, ref in zip(report["slides"], order, strict=True):
        part = rel[ref.get(RID)][1]
        links = relationships(package, part)
        root = ET.fromstring(package.read(part))
        page["notes"] = "\n".join(speaker_notes(ET.fromstring(package.read(target)))
                                  for kind, target in links.values() if kind == "notesSlide")
        page["charts"] = [chart_data(ET.fromstring(package.read(links[c.get(RID)][1])))
                          for c in root.findall(".//c:chart", NS)]
        for obj in page["texts"]:
            obj["text"] = obj["text"].replace("\r", "\n").replace("\v", "\n")
            for name in ("box", "textBox"):
                obj[name] = [round(n, 2) for n in obj[name]]
            if "," in obj["id"]:
                # PowerPoint returns table-cell Range bounds in cell-local
                # coordinates. Only compare the measured dimensions here.
                obj["boundsBasis"] = "cell dimensions"
                outside = overhang(obj["box"], [0, 0, *report["pageSizePt"]])
                overflow = overhang([0,0,*obj["textBox"][2:]], [0,0,*obj["box"][2:]])
            else:
                outside = overhang(obj["textBox"], [0, 0, *report["pageSizePt"]])
                overflow = overhang(obj["textBox"], obj["box"]) if not obj["rotation"] else {}
            if outside or overflow:
                warnings.append({"slide": page["slide"], "id": obj["id"], "text": obj["text"],
                                 "outsideSlidePt": outside, "outsideShapePt": overflow})
    report["warnings"] = warnings
    report["summary"] = {"slides": len(order), "textObjects": sum(len(p["texts"]) for p in report["slides"]),
                         "charts": sum(len(p["charts"]) for p in report["slides"]),
                         "slidesWithNotes": sum(bool(p["notes"].strip()) for p in report["slides"]),
                         "warnings": len(warnings)}


def contact_sheet(out, slides):
    sheet = Image.new("RGB", (2 * 640 + 3 * 8, ((len(slides) + 1) // 2) * 368 + 8), "#e4e5e7")
    for index, page in enumerate(slides):
        with Image.open(out / f"{page['slide']}.png") as image:
            if image.size != (1280, 720):
                raise ValueError(f"Unexpected image size {image.size} for slide {page['slide']}")
            sheet.paste(image.resize((640, 360), Image.Resampling.LANCZOS),
                        (8 + index % 2 * 648, 8 + index // 2 * 368))
    sheet.save(out / "contact.png")


if __name__ == "__main__":
    bounds = Path(sys.argv[2])
    report = json.loads(bounds.read_text(encoding="utf-8-sig"))
    with ZipFile(sys.argv[1]) as package:
        extract(package, report)
    contact_sheet(bounds.parent, report["slides"])
    (bounds.parent / "native.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print(" ".join(f"{key}={value}" for key, value in report["summary"].items()))
