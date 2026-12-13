from pathlib import Path
from fontTools.ttLib import TTFont
import json, hashlib, unicodedata

media = Path(__file__).resolve().parent.parent
text_path = media / "font-characters.txt"
chars = set(text_path.read_text(encoding="utf-8-sig"))
han_chars = {c for c in chars if "CJK" in unicodedata.name(c, "") and "IDEOGRAPH" in unicodedata.name(c, "")}
jobs = [
    ("noto-sans-sc-500.ttf", "noto-sans-sc-500-full.ttf", "Noto Sans SC", 500, "Body copy, labels, explanations, and standard interface text"),
    ("noto-sans-sc-700.ttf", "noto-sans-sc-700-full.ttf", "Noto Sans SC", 700, "Emphasis, key figures, and bold interface labels"),
    ("noto-serif-sc-500.ttf", "noto-serif-sc-500-full.ttf", "Noto Serif SC", 500, "Serif display headings and selected editorial text")
]
reports = []
for final_name, full_name, family, weight, purpose in jobs:
    final_path = media / final_name
    full_path = media / "tools" / "font-temp" / full_name
    font = TTFont(final_path, lazy=True)
    original = TTFont(full_path, lazy=True)
    cmap = font.getBestCmap()
    original_cmap = original.getBestCmap()
    expected = {ord(c) for c in chars if ord(c) in original_cmap}
    missing = [c for c in sorted(chars) if ord(c) not in cmap and not c.isspace()]
    missing_han = [c for c in sorted(han_chars) if ord(c) not in cmap]
    names = lambda f, n: set(r.toUnicode() for r in f["name"].names if r.nameID == n)
    preserved = {str(n): names(original,n).issubset(names(font,n)) for n in (0,13,14)}
    checks = {
        "sourceAvailableRequestedCharactersRetained": expected.issubset(cmap.keys()),
        "noMissingHanCharacters": not missing_han,
        "copyrightAndLicensePreserved": all(preserved.values()),
        "correctWeight": font["OS/2"].usWeightClass == weight,
        "staticFont": "fvar" not in font
    }
    if not all(checks.values()):
        raise RuntimeError(final_name + ": " + json.dumps(checks))
    reports.append({
        "file": final_name, "derivedFrom": "tools/font-temp/" + full_name,
        "family": family, "weight": weight, "purpose": purpose,
        "format": "TrueType", "variable": False, "bytes": final_path.stat().st_size,
        "sha256": hashlib.sha256(final_path.read_bytes()).hexdigest(),
        "requestedUniqueCharacters": len(chars), "requestedHanCharacters": len(han_chars),
        "supportedRequestedCharacters": len(expected),
        "unicodeCmapEntries": len(cmap), "glyphCount": len(font.getGlyphOrder()),
        "missingVisibleCharacters": [{"character":c,"codepoint":"U+"+format(ord(c),"04X")} for c in missing],
        "missingWhitespace": ["U+"+format(ord(c),"04X") for c in sorted(chars) if ord(c) not in cmap and c.isspace()],
        "missingHanCharacters": missing_han, "license": "SIL Open Font License 1.1",
        "licenseFile": "Noto-OFL.txt", "nameTableLicensePreserved": preserved,
        "copyright": font["name"].getDebugName(0), "checks": checks
    })
manifest_path = media / "media-sources.json"
manifest = json.loads(manifest_path.read_text(encoding="utf8"))
manifest["finalFontSubsets"] = reports
manifest["fontCharacterSet"] = {
    "file": "font-characters.txt", "encoding": "UTF-8", "uniqueCharacters": len(chars),
    "hanCharacters": len(han_chars), "sha256": hashlib.sha256(text_path.read_bytes()).hexdigest(),
    "fallbackRequiredFor": ["U+2080", "U+21BA", "U+26F6"],
    "newlineNeedsNoGlyph": True
}
manifest["fontSubsetMethod"] = {
    "tool": "fontTools.subset", "layoutFeatures": "*", "nameIDs": "*", "nameLanguages": "*",
    "ignoreMissingUnicodes": True, "notdefGlyph": True, "notdefOutline": True, "recommendedGlyphs": True,
    "brotliInstalled": False, "finalFormat": "TTF"
}
manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf8")
(media / "tools" / "font-subset-verification.json").write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf8")
print(json.dumps(reports, ensure_ascii=True))

