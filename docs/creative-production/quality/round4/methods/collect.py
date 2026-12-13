from pathlib import Path
import json,shutil,statistics
src=Path(__file__).resolve().parent
out=src.parent.parent/'docs/creative-production/quality/round4'
def read(p):return json.loads(p.read_text(encoding='utf-8-sig'))
def save(p,obs):p.write_text(json.dumps(obs,indent=2,ensure_ascii=False)+'\n', encoding='utf-8')
def put(p,q):
 q.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(p,q)
key=read(src/'blind-key.json')
codes=['quartz','cobalt','reed','wheat','transfer','exchange']
scores={}
for k,code in key.items():
 rows=[]
 for vote in sorted((src/'opinions').glob('*.json')):
  review=next(row for row in read(vote) if str(row['id'])==k)
  values=[review[v] for v in ['visual','originality','accuracy','interaction']]
  rows.append(dict(judge=vote.stem,score=sum(w*v for w,v in zip([3,3,2,2],values)),**review))
 scores[code]={'median':statistics.median([r['score'] for r in rows]),'votes':rows}
for folder in ['meter','opinions']:
 for p in (src/folder).iterdir():
  if p.suffix in ('.csv','.json','.py'):put(p,out/folder/p.name)
for f in ['blind-key.json','seed.glx','tool-sizes.json']:
 if (src/f).exists():put(src/f,out/f)
save(out/'opinions/scores.json',scores)
for f in ['lab.cjs','render/run.ts','reedit/run.ts','collect.py','capture-tools.ps1','verify-visual.cjs','blind.py']:
 if (src/f).exists():put(src/f,out/'methods'/f)
summary={}
for code in codes:
 root=src/'runs'/code
 stage='final' if (root/'final.glx').exists() else 'first'
 other=src/'retest'/code
 q=out/'evidence'/code
 for a,b in [(root/(stage+'.glx'),'original.glx'),(root/stage/'page.png','page.png'),(root/stage/'after.png','after.png'),(root/stage/'report.json','render.json'),(other/'report.json','reedit.json'),(other/'changed.glx','changed.glx'),(other/'rendered/after.png','resized.png'),(other/'rendered/report.json','resized.json'),(root/stage/'slides.pptx','partial.pptx'),(root/stage/'standAlone.html','play.html')]:
  put(a,q/b)
 for p in root.iterdir():
  if p.is_file() and p.suffix in ('.txt','.md','.jsonl','.json','.cjs') or p.name=='failure.glx':put(p,q/'source'/p.name)
 if stage=='final':
  put(root/'first.glx',q/'source/first.glx')
  put(root/'first/report.json',q/'source/first.json')
  if code!='transfer':
   for n in ['page.png','after.png']:put(root/'first'/n,q/'source'/n)
 log=[json.loads(l) for l in (root/'calls.jsonl').read_text().splitlines()]
 runs=[(e['stage'],e['v']) for e in log if e['name']=='render']
 calls=[e for e in log if e['name'] not in ('render','saved')]
 used=[e for e in calls if (e['stage'],e['v'])==runs[-1]]
 re=read(q/'reedit.json')
 r=read(q/'render.json')
 z=read(q/'resized.json')
 check=re['checks']
 gap=check['gaps'][0]
 note=gap['id']
 assert note in r['click']['appeared'] and note in z['click']['appeared']
 assert re['before']['title']['bounds']==dict(left=290,top=230,right=990,bottom=400)
 assert all(c['click']['hit']['id']=='title' and c['click']['event']['trusted'] and not c['external'] for c in (r,z))
 assert check['titleNative'] and check['renamed'] and check['resized'] and check['stampPreserved']
 assert all(h['restored'] for h in re['historyChecks']) and re['coldOpen']['retainedProject']
 assert re['rename']['independent'] and re['noteChecks'][0]['independent']
 for page in [r,z]:
  assert not any(o['id']==note for o in page['pages'][0]['objects'])
  assert any(o['id']==note and o['text']=='先关掉手电，再看白布上停了几只蛾。' for o in page['after']['objects'])
 summary[code]=dict(stage=stage,score=scores.get(code,{}).get('median'),versions=len(runs),allCalls=len(calls),lastCalls=len(used),titleMs=[e['ms'] for e in used if e['name']=='text.replace'],lastMs=sum(e['ms'] for e in used),renderMs=[e['ms'] for e in log if e['name']=='render'],titleHitAndShown=True,offline=True,historyAndCold=True,independent=True,oldGap=gap['before'],newGap=gap['after'],plates={v['name']:v['marginsPreserved'] for v in check['behind']},promptOut=len(r['click']['disappeared']),pptx=r['pptx']['status'])
 print(code,summary[code])
save(out/'evidence/summary.json',summary)

