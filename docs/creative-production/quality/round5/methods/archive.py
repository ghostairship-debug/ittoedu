import json,shutil,statistics,sys
from pathlib import Path
p=Path(__file__).resolve().parent
d=p.parent.parent/'docs/creative-production/quality/round5'
def load(f):
 return json.loads(f.read_text(encoding='utf-8-sig'))
def dump(f,o):
 f.parent.mkdir(parents=True,exist_ok=True); f.write_text(json.dumps(o,indent=2,ensure_ascii=False)+'\n',encoding='utf-8')
def copy(f,g):
 g.parent.mkdir(parents=True,exist_ok=True)
 shutil.copyfile(f,g)
def scores(folder,key,author):
 tag=next(t for t,c in key.items() if c==author)
 reviews=[]
 for vote in sorted(folder.glob('*.json')):
  row=next(row for row in load(vote) if str(row['id'])==tag)
  values=row['scores']
  assert len(values)==4 and all(0<=n<=10 for n in values)
  reviews.append(dict(judge=vote.stem,weighted=sum(n*w for n,w in zip(values,[3,3,2,2])),**row))
 assert len(reviews)==3
 return statistics.median([v['weighted'] for v in reviews]),reviews
def collect(code,stage,outroot):
 q=p/'runs'/code; f=q/stage
 firstEdit=code=='loam'
 if firstEdit:f=q/'attempts/first-2/render'
 target=outroot/code
 for filename,orig in [('page.png','page.png'),('after.png','after.png'),('play.html','standAlone.html'),('render.json','report.json'),('partial.pptx','slides.pptx')]:
  if (f/orig).exists():copy(f/orig,target/filename)
 copy(q/'attempts/first-2/original.glx' if firstEdit else q/(stage+'.glx'),target/'original.glx')
 if firstEdit:
  for name in ['first.glx','first.cjs','first/report.json','first/after.png','first/page.png']:copy(q/name,target/'extra'/name)
 for item in q.iterdir():
  if item.is_file() and item.suffix in ('.cjs','.txt','.md','.jsonl'):copy(q/'first-2.txt' if firstEdit and item.name=='first.cjs' else item,target/'source'/item.name)
 if stage=='final':
  for item in ['first.glx','first/report.json','first/page.png','first/after.png']:copy(q/item,target/'source'/item)
 for item in (q/'attempts').rglob('*'):
  if item.is_file() and item.suffix in ('.json','.glx','.png'):copy(item,target/'source'/item.relative_to(q))
 retest=p/'retest'/code
 if (retest/'report.json').exists():
  for file,name in [('report.json','reedit.json'),('changed.glx','changed.glx'),('rendered/after.png','resized.png'),('rendered/report.json','resized.json')]:copy(retest/file,target/name)
 log=[json.loads(l) for l in (q/'calls.jsonl').read_text().splitlines()]
 version=2 if firstEdit else max(e['v'] for e in log if e['stage']==stage)
 ops=[e for e in log if e['stage']==stage and e['v']==version and e['name'] not in ('saved','render')]
 report=load(f/'report.json')
 title=next(o['text'] for o in report['pages'][0]['objects'] if o['id']=='title')
 display=lambda page:[e['text'] for e in page['objects'] if e.get('text') and len(e['text'])<100]
 note='先关掉手电，再看白布上停了几只蛾。'
 summary=dict(title=title,titleCorrect=title=='灯熄以后',sourceBytes=(target/'source'/(stage+'.cjs')).stat().st_size,
   scripts=len(list(q.glob('*.txt'))),lastCommands=len(ops),lastCommandsMs=sum(e['ms'] for e in ops),
   lastInputsBytes=sum(len(json.dumps(e['input'],ensure_ascii=False,separators=(',',':')).encode()) for e in ops),
   tools=[e['name'] for e in ops],failures=[e['result']['message'][:180] for e in log if e.get('result',{}).get('kind')=='error'],
   renderFailures=sum(e['name']=='render' and not e['ok'] for e in log),warnings=report['warnings'],pptx=report['pptx']['status'],
   noteGap=next(obj['y'] for obj in report['after']['objects'] if obj.get('text')==note)-400,
   click=report['click']['event'].get('trusted') and report['click']['hit']['id']=='title',
   displayed=note not in display(report['pages'][0]) and note in display(report['after']),external=report['external'],
   before=display(report['pages'][0]),after=display(report['after']))
 if (target/'reedit.json').exists():
  re=load(target/'reedit.json'); z=load(target/'resized.json');check=re['checks'];gap=check['gaps'][0]
  summary.update(originalFrame=re['before']['title']['bounds'],oldGap=gap['before'],newGap=gap['after'],
   plate=[v['name'] for v in check['behind'] if v['marginsPreserved']],history=all(h['restored'] for h in re['historyChecks']),
   rename=re['rename']['independent'] and check['renamed'],resize=check['resized'],stamp=check['stampPreserved'],note=re['noteChecks'][0]['independent'],
   cold=re['coldOpen']['retainedProject'],clickAgain=z['ok'] and z['click']['hit']['id']=='title' and note in display(z['after']))
 return summary
for f in ('selected.json','blind-key.json','pairs-key.json','seed.glx'):copy(p/f,d/f)
for f in ('lab.cjs','revision.cjs','render/run.ts','reedit/run.ts','archive.py','anonymous.py','local.cjs','capture/probe.cjs','suite.log','camera.log','cameraCPU.log','caps.log','repair.log'):copy(p/f,d/'methods'/f)
for folder in ('votes','meter','ablation','pairs','transfer','probe'):
 for item in (p/folder).rglob('*'):
  if not item.is_file() or folder=='pairs' and item.suffix!='.json' or folder=='probe' and item.suffix=='.png':continue
  copy(item,d/item.relative_to(p))
selected=load(p/'selected.json')
meter={k['code']:k for k in load(p/'meter/usage.json')}
notes={'oak':'提示和指针退场，任务原位出现。','bay':'同一页画层与笔画纹理。实图经 Chrome 软件渲染。','shale':'任务揭开，提示仍在。重复显现动作留下运行警告。','flint':'改稿后叠字消失，标题仍是“夜间开放”。'}
cards=[]; data={}
for k in ['oak','bay','shale','flint']:
 s=collect(k,selected[k],d/'evidence')
 score,votes=scores(p/'votes',load(p/'blind-key.json'),k)
 data[k]={**s,'score':score,'votes':votes}
 t=meter[k]
 cards.append(dict(id=k,phase='改前' if k in ('oak','shale') else '改后',model='Astra' if k in ('oak','bay') else 'Luna',
   score=score,seconds=round(t['complete_seconds'],1),requests=t['requests'],tokens=t['total_tokens'],net=t['uncached_input_plus_output_tokens'],notes=notes[k]))
 print(k,score,s['title'],s['lastCommands'],s['lastInputsBytes'],s['plate'],s['newGap'],s['clickAgain'])
dump(d/'evidence/summary.json',data)
(d/'data.js').write_text('window.results = '+json.dumps(cards,ensure_ascii=False,indent=2)+';\n',encoding='utf-8')
if (p/'edit-key.json').exists():
 out={}
 for f in ('edit-votes','revision-meter'):
  for file in (p/f).glob('*.*'):copy(file,d/f/file.name)
 copy(p/'edit-key.json',d/'edit-key.json')
 for k in ['sand','loam']:
  s=collect(k,'first',d/'edits')
  score,rows=scores(p/'edit-votes',load(p/'edit-key.json'),k)
  out[k]={**s,'score':score,'votes':rows}
  print(k,score,s['title'],s['lastCommands'],s['lastInputsBytes'],s['failures'])
 dump(d/'edits/summary.json',out)
