"""Archive completed sessions only. Render final originals, never modify the works."""
from pathlib import Path
import json,random,shutil,subprocess,sys
from zipfile import ZipFile
from xml.etree import ElementTree as ET
from datetime import datetime,timezone
root=Path(__file__).resolve().parents[1]
d=root.parents[1]/'docs/creative-production/quality/round3'
data=lambda p:json.loads(p.read_text('utf-8-sig'))
def write(p,obj):p.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n','utf8')
m=root/'meter'
key=m/'assignment.json'
if not key.exists():write(key,{code:str(i) for code,i in zip(['jade','coral','amber','umber'],random.SystemRandom().sample(range(10,99),4))})
assign=data(key)
blind=root/'blind'
blind.mkdir(exist_ok=True)
native=root/'nativecheck/input'
native.mkdir(exist_ok=True,parents=True)
for f in ['brief.md','answer.md']:shutil.copyfile(root/'sealed'/f,d/f)
shutil.copyfile(d/'brief.md',blind/'brief.md')
meter=data(m/'usage.json')
for agent in meter:
 code=agent['code']
 folder=root/'studio'/code
 if not agent['completed_at'] or not (folder/'final.pptx').exists(): print('pending',code);continue
 id=assign[code]
 dest=d/'decks'/id
 anonym=blind/id
 dest.mkdir(parents=True,exist_ok=True)
 anonym.mkdir(exist_ok=True)
 for version in ['first','final']:
  base=dest/version
  orig=folder/(version+'.pptx')
  if not orig.exists():continue
  copy=dest/orig.name
  if not copy.exists():shutil.copyfile(orig,copy)
  if not (base/'native.json').exists():
   view=folder/('view' if version=='first' else 'final-view')
   if version=='final' and not view.exists():view=folder/'view-final'
   if (view/'native.json').is_file() and (view/'native.json').stat().st_mtime>=orig.stat().st_mtime:
    shutil.copytree(view,base,dirs_exist_ok=True)
   else:
    log=subprocess.run(['pwsh','-NoProfile','-File',str(root/'engine/render.ps1'),'-FilePath',str(copy),'-Out',str(base)],capture_output=True,encoding='utf8',errors='replace',timeout=90)
    print(id,version,log.returncode,log.stdout[:208])
    if log.returncode:print(log.stderr[:300]);continue
  if version!='final':continue
  report=data(base/'native.json')
  for p in base.glob('*.png'):shutil.copyfile(p,anonym/p.name)
  notes='\n\n'.join(f"第{slide['slide']}页\n{slide['notes']}" for slide in report['slides'])
  (anonym/'notes.txt').write_text(notes+'\n','utf8')
  if not (native/copy.name.replace('final',id)).exists():shutil.copyfile(copy,native/(id+'.pptx'))
  print(code,id,report['summary'],len(notes))
  with ZipFile(copy) as z:
   tags={'shape':'sp','picture':'pic','chartOrTable':'graphicFrame','group':'grpSp'}
   t=[ET.fromstring(z.read('ppt/slides/slide%d.xml'%i)) for i in range(1,len(report['slides'])+1)]
   totals=[{k:len(s.findall('.//{http://schemas.openxmlformats.org/presentationml/2006/main}'+v)) for k,v in tags.items()} for s in t]
   write(dest/'objects.json',dict(pages=totals,embeddings=[n for n in z.namelist() if n.startswith('ppt/embeddings/') and n.endswith('.xlsx')]))
 src=dest/'source'
 src.mkdir(exist_ok=True)
 for f in folder.iterdir():
  if not f.is_file() or f.name in ['brief.md','run.md'] or f.name.endswith('.receipt.json'):continue
  if f.suffix.lower() in ['.cjs','.js','.mjs','.py','.ts','.ps1','.json','.svg','.jsonl','.md','.txt']:
   shutil.copyfile(f,src/f.name)

