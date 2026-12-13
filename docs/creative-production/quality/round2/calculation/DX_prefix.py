"""Single-variable diagnostic on a disposable .xlsx. This is not the scored original."""
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

from DX import inputs, solve
from excel_audit import Q14, audit

if __name__ == "__main__":
    work = Q14 / "calc"
    work.mkdir(exist_ok=True)
    source = Q14 / "acp/DX/三轮问答晋级榜.xlsx"
    with NamedTemporaryFile(dir=work, suffix=".xlsx", delete_on_close=False) as temp:
        temp.close()
        with ZipFile(source) as original, ZipFile(temp.name, "w") as modified:
            for info in original.infolist():
                data = original.read(info)
                if info.filename == "xl/worksheets/sheet1.xml":
                    data = data.replace(b"<f>RANK.EQ(", b"<f>_xlfn.RANK.EQ(")
                modified.writestr(info, data)
        audit("DX-prefix", "现场榜单", inputs, [("青柠首轮改为零", {}, {"B6": 0})],
              solve, display_cells=("F6", "G6", "G10"), source=Path(temp.name))
