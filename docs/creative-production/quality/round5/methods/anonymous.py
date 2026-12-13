from pathlib import Path
import shutil,random,json
root=Path(__file__).resolve().parent
m=json.loads((root/'selected.json').read_text())
ids=([*m])
random.SystemRandom().shuffle(ids)
key=dict(zip(['21','46','59','83'],ids))
(root/'blind').mkdir()
(root/'blind-key.json').write_text(json.dumps(key))
(root/'votes').mkdir()
for tag,code in key.items():
 for a,b in [('a','page'),('b','after')]:shutil.copyfile(root/'runs'/code/m[code]/(b+'.png'),root/'blind'/(tag+'-'+a+'.png'))
