"""Read anonymized reviews and produce the local viewer data, never touch originals."""
from pathlib import Path
import json,csv,statistics,shutil
from decimal import Decimal as Q
root=Path(__file__).resolve().parents[1]
d=root.parents[1]/'docs/creative-production/quality/round3'
def read(p):return json.loads(p.read_text('utf-8-sig'))
def write(p,data):p.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n','utf8')
out=d/'metrics'
out.mkdir(exist_ok=True)
review=d/'reviews'
review.mkdir(exist_ok=True)
m=root/'meter'
for file in (root/'opinions').glob('*.*'):
 if file.suffix in ['.md','.json']:shutil.copyfile(file,review/file.name)
key=read(m/'assignment.json')
rows=read(m/'usage.json')
weights=[25,20,25,20,10]
valuations={}
for path in sorted((root/'opinions').glob('*.json')):
 scores=read(path)
 assert set(scores)==set(key.values())
 assert all(len(v)==5 and min(v)>=0 and max(v)<=10 for v in scores.values())
 valuations[path.stem]={k:float(sum(Q(str(n))*w/10 for n,w in zip(v,weights))) for k,v in scores.items()}
decks=[]
for row in rows:
 for col in ['thread_id','parent_thread_id']:row.pop(col,None)
 assert row['completed_at']
 i=key[row['code']]
 row['id']=i
 row['mode']='果铃' if row['code'] in ['jade','umber'] else '裸跑'
 a=d/'decks'/i
 author='GPT-6 Luna' if 'luna' in row['model'] else 'GPT-6.3 Astra'
 def info(ver):return read(a/ver/'native.json')
 first,final=info('first'),info('final')
 for ver,summary in [('first',first),('final',final)]:
  for k in ['queueMs','powerPointMs']:row[ver+'_'+k]=summary[k]
  row[ver+'_warnings']=summary['summary']['warnings']
  row[ver+'_notesChars']=sum(len(s['notes']) for s in summary['slides'])
 row['charts']=final['summary']['charts']
 row['textObjects']=final['summary']['textObjects']
 row['score']=round(statistics.median([v[i] for v in valuations.values()]),3) if valuations else None
 for j,s in valuations.items():row['judge_'+j]=s[i]
 decks.append(dict(id=i,author=author,mode=row['mode'],score=row['score'],seconds=round(row['complete_seconds'],1),tokens=row['total_tokens'],firstSeconds=round(row['first_seconds'],1),output=row['output_tokens'],cached=row['cached_input_tokens'],notes=[s['notes'] for s in final['slides']],firstNotes=[s['notes'] for s in first['slides']]))
 print(i,author,row['mode'],*(row[k] for k in ['score','first_seconds','final_seconds','complete_seconds','input_tokens','cached_input_tokens','output_tokens','reasoning_output_tokens','total_tokens','uncached_input_plus_output_tokens','first_queueMs','final_queueMs','final_notesChars','charts','final_warnings','notes']))
rows.sort(key=lambda x:x['id'])
write(out/'usage.json',rows)
write(out/'scores.json',dict(weights=weights,judges=valuations,medians={r['id']:r['score'] for r in rows}))
print(valuations)
shutil.copyfile(m/'totals.json',out/'totals.json')
with (out/'usage.csv').open('w',encoding='utf-8-sig',newline='') as f:
 writer=csv.DictWriter(f,fieldnames=rows[0].keys())
 writer.writeheader()
 writer.writerows(rows)
(d/'data.js').write_text('window.DECKS = '+json.dumps(sorted(decks,key=lambda t:t['id']),ensure_ascii=False,indent=2)+';\n','utf8')
for left,right in [('26','85'),('66','47'),('26','47'),('26','66')]:
 a,b=[next(r for r in rows if r['id']==n) for n in [left,right]]
 print(left,'-',right,{k:(round(a[k]-b[k],3),round((a[k]/b[k]-1)*100,1)) for k in ['score','complete_seconds','first_seconds','total_tokens','output_tokens','uncached_input_tokens','uncached_input_plus_output_tokens'] if a[k]!=None and b[k]})

