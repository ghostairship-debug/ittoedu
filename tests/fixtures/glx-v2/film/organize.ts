// Recorded single-turn response. The benchmark replays only the source patch offline.
const replacements = {
  "a": "<div id=\"rawA\" class=\"fill\"><table><thead><tr><th>单号 / 场次</th><th>客群</th><th>预约</th><th>取消</th><th>有效预约</th><th>扫码</th><th>手签</th><th>到场</th></tr></thead><tbody></tbody></table></div>",
  "b": "<div id=\"rawB\" class=\"fill\"><table><thead><tr><th>单号 / 场次</th><th>客群</th><th>预约</th><th>取消</th><th>有效预约</th><th>扫码</th><th>手签</th><th>到场</th></tr></thead><tbody></tbody></table></div>",
  "js": "id('raw'+key).querySelector('tbody').innerHTML=items.map(r=>tr([r.no+'　'+r.film,r.group,r.book,r.cancel,r.valid,r.scan,r.here-r.scan,r.here])).join('');"
}
const render = "id('raw'+key).innerHTML='<table><thead><tr><th>单号 / 场次</th><th>客群</th><th>预约</th><th>取消</th><th>有效预约</th><th>扫码</th><th>手签</th><th>到场</th></tr></thead><tbody>'+items.map(r=>tr([r.no+'　'+r.film,r.group,r.book,r.cancel,r.valid,r.scan,r.here-r.scan,r.here])).join('')+'</tbody></table>';"

export function organizeFilm(source: string) {
  for (const [from, to] of [['<div id="rawA" class="fill"></div>', replacements.a],
    ['<div id="rawB" class="fill"></div>', replacements.b], [render, replacements.js]]) {
    if (source.split(from).length !== 2) throw new Error('外部原稿与整理回执不匹配')
    source = source.replace(from, () => to)
  }
  return source
}
