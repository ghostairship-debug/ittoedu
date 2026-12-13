from pathlib import Path
import shutil,json,random
cwd=Path(__file__).resolve().parent
names=['quartz','reed','cobalt','wheat']
random.SystemRandom().shuffle(names)
key={str(i):name for i,name in zip([31,52,68,94],names)}
(cwd/'blind').mkdir()
(cwd/'blind-key.json').write_text(json.dumps(key,indent=2))
for n,name in key.items():
 p=cwd/'runs'/name
 stage='final' if (p/'final.glx').exists() else 'first'
 for a,b in [('a','page'),('b','after')]:shutil.copyfile(p/stage/(b+'.png'),cwd/'blind'/(n+'-'+a+'.png'))
