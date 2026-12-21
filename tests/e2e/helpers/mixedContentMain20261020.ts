import { legacyHtml } from '../../helpers/legacyHtml'

// Original mixed-content examples. Only the historical input has an authoring wrapper.
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='
export const shell = (body: string) => `<!doctype html><html><head><style>html,body{margin:0;width:100%;height:100%;font:24px Arial}h1{margin:0}p{margin:12px 0}img{width:120px;height:80px}iframe{display:block;width:520px;height:200px;border:0}#stage{width:520px;height:200px;display:grid;grid-template-rows:auto 1fr auto}</style></head><body>${body}</body></html>`
export const fixtures = {
  ordinary: shell(`<h1>Independent title</h1><p>Ordinary body</p><img alt="Figure" src="data:image/png;base64,${png}">`),
  mixed: shell(`<h1>Independent title</h1><p>Ordinary body</p><img alt="Figure" src="data:image/png;base64,${png}"><iframe title="Local activity" src="activity.html"></iframe>`),
  srcdoc: shell(`<h1>Independent title</h1><iframe title="Local activity" srcdoc="&lt;button onclick=&quot;this.nextElementSibling.value++&quot;&gt;Add&lt;/button&gt;&lt;output&gt;0&lt;/output&gt;"></iframe>`),
  global: shell('<h1 id="title">Global title</h1><button id="add">Add</button><output id="count">0</output><script>let count=0;document.getElementById("add").onclick=()=>{document.getElementById("count").value=++count;document.getElementById("title").textContent="Global "+count}</script>'),
  stage: shell('<h1>Independent title</h1><section id="stage" data-gl-layout="stage" data-gl-variants="wide compact"><header data-gl-slot="heading">Local heading</header><div data-gl-slot="body">Body</div><div data-gl-slot="feedback">Feedback</div><nav data-gl-slot="actions"><button>Apply</button></nav></section>'),
  json: shell('<h1>JSON document</h1><script type="application/json">{"hello":"world"}</script><p>Ordinary body</p>'),
  headJson: shell('<h1>Head JSON document</h1><p>Ordinary body</p>').replace('</head>', '<script type="application/ld+json" id="metadata">{"name":"Head data"}</script></head>'),
  form: shell('<h1>Form title</h1><form id="activity"><label>Answer<input name="answer" required></label><button>Check</button></form>'),
  css: shell('<h1>CSS activity</h1><section><input id="toggle" type="checkbox"><label for="toggle">Show feedback</label><p class="feedback">Shared CSS feedback</p><style>#toggle:not(:checked)~.feedback{display:none}</style></section>'),
  records: legacyHtml(shell('<p id="recorded">Baseline</p>'), { text: { kind: 'text', binding: { kind: 'dom', path: [{ tag: 'body', index: 1 }, { tag: 'p', index: 0, attributes: { id: 'recorded' } }], textIndex: 0, baseline: 'Baseline' }, overrides: { text: 'Human text', geometry: { translateX: 12 } } } }),
}

export const activity = '<!doctype html><html><body><button id="add">Add</button><output>0</output><script>let n=0;document.querySelector("button").onclick=()=>document.querySelector("output").value=++n</script></body></html>'
