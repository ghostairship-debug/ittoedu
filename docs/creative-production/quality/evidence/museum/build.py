from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
from xml.sax.saxutils import escape
from datetime import datetime
out = Path("output/q13/museum").resolve()
t=lambda x:round(x*1440/25.4)
W=182
def tx(s,z=11,b=False,f="微软雅黑",rev=False,a="left",latin="Arial"):
    rpr=f'<w:rFonts w:ascii="{latin}" w:hAnsi="{latin}" w:eastAsia="{f}" w:hint="eastAsia"/>' + ('<w:b/>' if b else '') + f'<w:sz w:val="{int(z*2)}"/><w:color w:val="{"FFFFFF" if rev else "000000"}"/>'
    return f'<w:p><w:pPr><w:widowControl w:val="0"/><w:snapToGrid w:val="0"/><w:spacing w:before="0" w:after="0" w:line="{round(20*z*1.44)}" w:lineRule="exact"/><w:jc w:val="{a}"/><w:rPr>{rpr}</w:rPr></w:pPr><w:r><w:rPr>{rpr}</w:rPr><w:t xml:space="preserve">{escape(s)}</w:t></w:r></w:p>'
def cent(s,z=11,b=False,**k):return tx(s,z,b,a='center',**k)
def flag(s):return cent(s,10.5,True)
def row(h,*cs):
    return (h,cs)
def table(rows):
    pts={0,t(W)}
    for h,cs in rows:
        x=0
        for c in cs:
            x+=c[0];pts.add(t(x))
        assert abs(x-W)<0.01
    pts=sorted(pts)
    s='<w:tbl><w:tblPr><w:tblW w:w="%s" w:type="dxa"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/><w:tblCellMar>'%t(W)+''.join(f'<w:{b} w:w="0" w:type="dxa"/>' for b in ['left','right','top','bottom'])+'</w:tblCellMar></w:tblPr><w:tblGrid>'+''.join(f'<w:gridCol w:w="{j-i}"/>' for i,j in zip(pts,pts[1:]))+'</w:tblGrid>'
    for h,cs in rows:
        s+=f'<w:tr><w:trPr><w:cantSplit/><w:trHeight w:val="{t(h)}" w:hRule="exact"/></w:trPr>'
        x=0
        for c in cs:
            w,p,br,fill=(list(c)+['',''])[0:4]
            i=t(x);x+=w;j=t(x)
            s+=f'<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="{j-i}"/><w:gridSpan w:val="{pts.index(j)-pts.index(i)}"/><w:tcBorders>'
            for b,name in zip('tlbr','top left bottom right'.split()):
                typ='dashed' if b=='b' and '~' in br else 'single' if b in br.lower() else 'nil'
                z=8 if typ=='dashed' else 11 if b.upper() in br else 5
                s+=f'<w:{name} w:val="{typ}" w:sz="{z}" w:color="000000"/>'
            s+='</w:tcBorders>'+ (f'<w:shd w:val="clear" w:fill="{fill}"/>' if fill else '')+'<w:vAlign w:val="center"/></w:tcPr>'+ (p or tx('',2)) +'</w:tc>'
        s+='</w:tr>'
    return s+'</w:tbl>'
marks=['00:15','00:45','01:15','01:50','02:20','03:00','03:40']
def card(A):
    role='试听员' if A else '值班员'
    data=[
      row(8,(77,tx('老街声音馆    /    展柜听筒',10,True),'B'),(105,tx('背靠背，只说话，不看对方的卡      ·      资料虚构',9.5,a='right'),'B')),
      row(2,(182,'')),
      row(14,(144,tx('榕桥修伞铺的二十秒',24,False,'华文中宋')),(38,cent(role,15,True,rev=True),'','000000')),
      row(10,(182,tx('铺子搬走前，街坊录下了师傅试伞的声音。请和'+('值班员' if A else '试听员')+'一起，挑出唯一能播的 20 秒。',11))),
    ]
    def cue(name,s,h=9):
        data.append(row(h,(24,tx(name,11.5,True)),(158,tx(s,10.5))))
    if A:
        cue('先挑声音','伞骨撑开“啪”，收伞扣好束带“嗒”。划掉先扣好上一把、再撑开下一把的那段。')
        cue('你先开口','逐个问：“文件从___分___秒起，能播吗？”听对方复述，报对了再把答复记在下方。')
        data.append(row(2,(182,'')))
        for h,cap,values in [(10,'书签（分:秒）',marks),(9,'先后声响',['嗒  →  啪' if j==2 else '啪  →  嗒' for j in range(7)]),(12,'能播吗？',['']*7)]:
            data.append(row(h,(28,cent(cap,9,True), 'tb' if h!=10 else 'Tb'),*[(22,cent(v,14,True,latin="Consolas") if h==10 else cent(v,10),'ltb' if h!=10 else 'lTb') for v in values]))
        cue('取段规则','只从书签原位取整整 20 秒，不挪动、不拼接。问完说“报完了”，算出能播那段的终点。',10)
    else:
        cue('等候报时','试听员每报一个文件起点，你先复述确认。只查从该点起的 20 秒，跨过停机就不能播。')
        cue('换算钟点','暂停时文件也停表。按下表，从开录或复录时刻往后数，算出现场起止钟点。')
        data.append(row(2,(182,'')))
        data.append(row(15,*[(45.5,cent(v,11.5,True)+cent(["文件  00:00","文件  02:00","文件  02:00","文件  04:30"][j],10),'Tb' if j==0 else 'lTb') for j,v in enumerate(['开录  17:20:00','暂停  17:22:00','复录  17:22:30','结束  17:25:00'])]))
        data.append(row(9,(182,tx('下列时段录有顾客联系方式。重叠哪怕 1 秒也不能播，首尾刚好相接可以。',10.5),'b')))
        data.append(row(10,*[(45.5,cent(v,10.5,True,latin='Consolas'),'b' if j==0 else 'lb') for j,v in enumerate(['17:20:34—17:20:46','17:22:41—17:22:50','17:23:10—17:23:31','17:24:10—17:24:16'])]))
        cue('逐段答复','每查一段，答“能播”或“不能播”。写下能播那段的钟点，等对方说“报完了”。',9)
    assert sum(r[0] for r in data)==(95 if A else 97)
    label='文件位置（分:秒）' if A else '现场钟点（时:分:秒）'
    data.extend([row(2,(182,'')),row(14,(46,cent(label,10.5,True),'Tblr'),(11,cent('起',11,True),'Tb'),(57,'','Tb'),(11,cent('止',11,True),'Tbl'),(57,'','Tbr')),
      row(12,(24,tx('口头核对',11,True)),(158,tx('读出你写的文件起止。听对方报现场起止，再听他换回文件时间。起止都相同才算选定。' if A else '听对方读文件起止。报出你写的现场起止，再按表换回文件起止，请对方核对两头。',10.5)))])
    return data
rows=card(True)+[row(6.5,(182,'')),row(7,(182,cent('沿虚线剪开，先分卡再读题',9),'~')),row(13.5,(182,''))]+card(False)
wp='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
doc=f'<w:document xmlns:w="{wp}"><w:body>'+table(rows)+tx('',2)+f'<w:sectPr><w:pgSz w:w="{t(210)}" w:h="{t(297)}"/><w:pgMar w:top="{t(12)}" w:left="{t(14)}" w:right="{t(14)}" w:bottom="{t(8)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>'
with ZipFile(out/'E.docx','w',ZIP_DEFLATED) as zipf:
    zipf.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    zipf.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    zipf.writestr('word/document.xml',doc)
print(datetime.now().isoformat())
