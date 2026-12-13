"""Read-only replay of the public example's shared program in Chrome."""
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import json, zipfile, threading, subprocess

folder = Path.cwd() / 'output/q13/interaction/replay'
folder.mkdir(parents=True,exist_ok=True)
root = Path.cwd()
with zipfile.ZipFile(root / 'docs/creative-production/editions/2026-12-13/雾港夜报·闭版前二十分钟.glx') as z:
    doc = json.loads(z.read('project.json'))
source = doc['instances'][doc['global']['overlay'][0]]['data']['html']
bridge = """<script>window.courseNavigationReady=Promise.resolve({
    readLocation:()=>window.wugangPages[3],subscribe:()=>()=>{}
})</script>"""
replacement = """ const each=20*(rate(grades[1].to)-rate(grades[0].to)), change=delta===null?null:n-expected(k-delta)
 hint.textContent=delta===null?'把一张近湾签换成外岛签，准点班次会多还是少？':delta===0?'和上次一样，分配没有变化。':'刚把 '+Math.abs(delta)+' 张签从'+(delta>0?'近湾给了外岛':'外岛给了近湾')+'。每张'+(each*delta<0?'少':each*delta>0?'多':'增减')+' '+Number(Math.abs(each).toFixed(2))+' 班准点，较上次试排 '+sign(change)+' 班。'"""
host = """<!doctype html><meta charset=utf-8><title>一张签的变化</title>
<style>body{font:18px Microsoft YaHei;background:#faf9f6;color:#132a39;margin:28px}
h1{font-size:27px}p{margin-bottom:28px}main{display:flex;gap:18px}
section{width:348px;background:white;border-top:3px solid #0b6166;padding:20px}small{font-size:16px}
b{font:600 29px Consolas;display:block;margin:18px 0 12px}em{display:block;color:#0b6166;font-style:normal}
blockquote{margin:18px 0;border-left:3px solid #c0c4c2;padding-left:10px;font-size:17px;line-height:1.7}iframe{position:absolute;top:0;left:-4000px;width:1600px;height:900px}
strong{font-size:18px}section.bad{border-color:#a92812}section.bad strong{color:#a92812}
</style><h1>把一张签从近湾调给外岛，实际少了几班？</h1>
<p>原稿第 4 幕 · 以 4 张为起点，点一次「＋ 1 张」。下列读数取自编辑台运行后的页面。</p><main></main>
<script>
const variants=['原版','仅交换两期数据','交换数据后改提示算法'];
const result=[];
async function run(i) {
  let frame=document.createElement('iframe');
  const loaded=new Promise(resolve=>frame.onload=resolve);
  frame.src='/'+i;
  document.body.append(frame);
  await loaded;
  const get=selector=>frame.contentDocument.querySelector(selector);
  const read=()=>parseInt(get('#sum').textContent,10);
  const before=read();
  get('button[data-op=plus]').click();
  const after=read(),message=get('#delta').textContent,from=get('#change').textContent;
  const report=Number(message.match(/较上次试排 ([^ ]+)/)[1].replace('−','-'));
  const matches=after-before===report;
  result.push({case:variants[i],before,after,from,message,matches});
  const el=document.createElement('section');
  el.className=matches?'':'bad';
  el.innerHTML='<small>'+variants[i]+'</small><b>'+before+' → '+after+'</b><em>比四月实绩 '+from+'</em><blockquote>'+message+'</blockquote><strong>'+(matches?'提示与读数一致':'读数少 '+(before-after)+' 班，提示却说少 '+(-report)+' 班')+'</strong>';
  document.querySelector('main').append(el);
  frame.remove();
}
(async()=>{ for(let i=0;i<3;i++)await run(i);
  await fetch('/results',{method:'POST',body:JSON.stringify(result)});
  document.body.id='complete';
})()
</script>"""
class Demo(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path=='/':
            html=host
        elif self.path in ['/0','/1','/2']:
            html=source.replace('<main></main>', '<main></main>'+bridge)
            if self.path!='/0':
                html=html.replace("from:[180,200], to:[95,100]","from:[95,100], to:[180,200]").replace("from:[40,80], to:[108,180]","from:[108,180], to:[40,80]")
            if self.path=='/2':
                begin=html.index(' hint.textContent=delta===null')
                html=html[:begin]+replacement+html[html.index('\n',begin):]
        else:
            self.send_error(404);return
        self.send_response(200)
        self.send_header('Content-Type','text/html; charset=utf-8')
        self.end_headers()
        self.wfile.write(html.encode())
    def do_POST(self):
        if self.path!='/results':
            self.send_error(404);return
        result=json.loads(self.rfile.read(int(self.headers['Content-length'])))
        (folder/'shift.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding='utf-8')
        self.send_response(204)
        self.end_headers()
with HTTPServer(('127.0.0.1',0),Demo) as server:
    threading.Thread(target=server.serve_forever,daemon=True).start()
    try:
        subprocess.run(['node',str(root/'node_modules/playwright/cli.js'),'screenshot','--channel','chrome','--viewport-size','1280,445','--full-page','--timeout','12000','--wait-for-selector','#complete',f'http://127.0.0.1:{server.server_port}/',str(folder/'shift.png')],check=True)
    finally:
        server.shutdown()

