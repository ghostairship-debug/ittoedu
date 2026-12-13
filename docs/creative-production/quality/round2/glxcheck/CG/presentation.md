# 《泥滩上的交点》呈现脚本

```css
:root {
  --mud: #d7bb8a;
  --mud-light: #f0dfbd;
  --ink: #28352c;
  --snail: #315c48;
  --wheel: #302d28;
  --rake: #964b2c;
  --paper: #fff9ec;
  --accent: #b3432d;
}

* { box-sizing: border-box; }

.slide {
  width: 1280px;
  height: 720px;
  overflow: hidden;
  position: relative;
  padding: 42px 58px;
  background:
    radial-gradient(ellipse at 18% 85%, rgba(130, 91, 48, .12), transparent 35%),
    radial-gradient(ellipse at 83% 18%, rgba(130, 91, 48, .10), transparent 30%),
    var(--mud-light);
  color: var(--ink);
  font-family: "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
}

.eyebrow {
  margin: 0 0 8px;
  color: #62533d;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: .12em;
}

h1 {
  margin: 0;
  font-size: 48px;
  line-height: 1.15;
  letter-spacing: .02em;
}

.lede {
  margin: 12px 0 0;
  font-size: 25px;
  line-height: 1.4;
}

.layout {
  display: grid;
  grid-template-columns: 1.12fr .88fr;
  gap: 28px;
  margin-top: 22px;
  align-items: stretch;
}

.field, .question {
  min-height: 400px;
  border: 2px solid rgba(67, 57, 40, .28);
  border-radius: 20px;
  background: rgba(255, 249, 236, .58);
}

.field {
  padding: 16px 18px 12px;
  display: flex;
  flex-direction: column;
}

.field-label {
  margin: 0;
  font-size: 19px;
  color: #62533d;
  font-weight: 700;
}

.field svg {
  width: 100%;
  flex: 1;
  min-height: 0;
  display: block;
}

.question {
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
}

.question h2 {
  margin: 0 0 8px;
  font-size: 30px;
  line-height: 1.2;
}

.question p {
  margin: 0 0 12px;
  font-size: 20px;
  line-height: 1.35;
}

guoling-native {
  display: block;
  width: 100%;
  min-height: 194px;
  font-size: 21px;
}

.rule {
  margin-top: auto !important;
  padding-top: 12px;
  border-top: 1px solid rgba(67, 57, 40, .25);
  color: #62533d;
  font-size: 17px !important;
}

.reveal {
  margin-top: 12px;
  padding: 12px 15px;
  border-left: 6px solid var(--accent);
  border-radius: 8px;
  background: var(--paper);
  font-size: 20px;
  line-height: 1.4;
}

.reveal strong { color: #7f321f; }

.actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 14px;
  gap: 12px;
}

button[data-guoling-nav] {
  min-height: 48px;
  padding: 9px 20px;
  border: 2px solid #34463a;
  border-radius: 999px;
  background: #34463a;
  color: white;
  font: inherit;
  font-size: 20px;
  font-weight: 700;
  cursor: pointer;
}

button[data-guoling-nav="step.previous"] {
  background: transparent;
  color: #34463a;
}

button[data-guoling-nav="step.next"],
button[data-guoling-nav="course.restart"] {
  margin-left: auto;
}

button:focus-visible {
  outline: 4px solid #d65a3d;
  outline-offset: 3px;
}

.legend {
  display: flex;
  gap: 22px;
  flex-wrap: wrap;
  margin-top: 6px;
  font-size: 17px;
  font-weight: 700;
}

.key { display: inline-flex; align-items: center; gap: 7px; }
.swatch { width: 25px; height: 5px; display: inline-block; border-radius: 4px; }
.swatch.snail { background: var(--snail); }
.swatch.rake { background: var(--rake); }
.swatch.wheel { background: var(--wheel); }

.small-note {
  margin-top: 10px;
  color: #62533d;
  font-size: 17px;
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { scroll-behavior: auto !important; animation: none !important; }
}
```

## 第一页｜竹耙和蜗牛：谁晚来？

讲者说明：先请孩子看整幅手记图，指出“细线”和“一排密纹”，再读题让他们作出初判。此时图中交会处以小纸签遮住，不先显示哪种痕迹穿过。孩子提交选择后，可按“看交点”揭开纸签；图下的证据文字也随之出现。选择项的反馈回应本次作答，并引导孩子依据新旧痕迹关系解释。需要重试时可重新选择；也可翻到下一页，之后再返回。

```html
<div class="slide">
  <p class="eyebrow">野外手记 · 01 / 03</p>
  <h1>竹耙和蜗牛：谁晚来？</h1>
  <p class="lede">新留下的印会盖住旧印。先看看这片泥滩，再作判断。</p>

  <div class="layout">
    <section class="field" aria-label="泥滩手记图：竹耙纹与蜗牛线相遇">
      <p class="field-label">观察窗 A　·　泥面痕迹示意</p>
      <svg viewBox="0 0 680 330" role="img" aria-label="蜗牛细线与竹耙密纹在泥面交会，交点暂被纸签遮住">
        <rect x="8" y="8" width="664" height="314" rx="22" fill="#d7bb8a"/>
        <path d="M42 244 C145 231 207 229 292 207 C375 185 476 196 628 139"
              fill="none" stroke="#315c48" stroke-width="13" stroke-linecap="round"/>
        <g stroke="#964b2c" stroke-width="8" stroke-linecap="round">
          <path d="M336 87 L365 252"/><path d="M354 84 L383 249"/>
          <path d="M372 81 L401 246"/><path d="M390 78 L419 243"/>
          <path d="M408 75 L437 240"/><path d="M426 72 L455 237"/>
          <path d="M444 69 L473 234"/><path d="M462 66 L491 231"/>
        </g>
        <circle cx="400" cy="198" r="30" fill="#f0dfbd" stroke="#62533d" stroke-width="3" stroke-dasharray="7 6"/>
        <path d="M373 178 L427 178 L427 218 L373 218 Z" rx="7" fill="#fff9ec" stroke="#62533d" stroke-width="2"/>
        <text x="400" y="204" text-anchor="middle" font-size="17" font-weight="700" fill="#62533d">稍后看</text>
        <text x="52" y="286" font-size="18" font-weight="700" fill="#315c48">蜗牛细线</text>
        <text x="510" y="90" font-size="18" font-weight="700" fill="#7f321f">竹耙密纹</text>
      </svg>
      <div class="legend">
        <span class="key"><i class="swatch snail"></i>蜗牛细线</span>
        <span class="key"><i class="swatch rake"></i>竹耙密纹</span>
      </div>
    </section>

    <section class="question" aria-label="初判：哪一种痕迹晚来">
      <h2>你的初判</h2>
      <p>竹耙和蜗牛，哪一种痕迹晚留下？先选一个想法。</p>
      <guoling-native style="width:100%; height:210px">
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "哪一种痕迹晚留下？",
                "options": [
                  {"text":"竹耙晚留下","correct":true},
                  {"text":"蜗牛晚留下"},
                  {"text":"还不能确定"}
                ],
                "feedback": {
                  "success":"你的判断和交点线索一致。按“新印盖住旧印”的规则，等会儿揭开交点来核对。",
                  "failure":"先记下这个想法。等会儿观察交点，看看有没有痕迹完整穿过去。"
                }
              }
            }
          }
        </script>
      </guoling-native>
      <p class="rule">观察时记住：找出哪一种痕迹穿过交点，哪一种在交点断开。</p>
    </section>
  </div>

  <div data-guoling-reveal="竹耙与蜗牛的交点证据">
    <div class="reveal">
      <strong>交点揭开：</strong>竹耙纹完整穿过，蜗牛细线在交点处断开。按“新印盖住旧印”，竹耙比蜗牛晚留下。
    </div>
    <button data-guoling-nav="step.next">看交点证据</button>
  </div>

  <div class="actions">
    <button data-guoling-nav="step.next">下一页：玩具车</button>
  </div>
</div>
```

## 第二页｜玩具车和蜗牛：另一处交点

讲者说明：把注意力带到另一处泥面痕迹。这一页只比较玩具车和蜗牛，不把竹耙画进这个观察窗。先请孩子判断谁晚来，再揭开交点。证据出现后，强调“车和竹耙都晚于蜗牛”并不等于已经知道车和竹耙谁先谁后。

```html
<div class="slide">
  <p class="eyebrow">野外手记 · 02 / 03</p>
  <h1>玩具车和蜗牛：谁晚来？</h1>
  <p class="lede">换一处观察窗。这里有两道车轮印，还有一条蜗牛细线。</p>

  <div class="layout">
    <section class="field" aria-label="泥滩手记图：车轮印与蜗牛线相遇">
      <p class="field-label">观察窗 B　·　泥面痕迹示意</p>
      <svg viewBox="0 0 680 330" role="img" aria-label="两道平行车轮印与蜗牛细线相交，交点暂被纸签遮住">
        <rect x="8" y="8" width="664" height="314" rx="22" fill="#d7bb8a"/>
        <path d="M44 104 C177 124 236 144 315 172 C420 209 500 226 632 244"
              fill="none" stroke="#315c48" stroke-width="13" stroke-linecap="round"/>
        <g fill="none" stroke="#302d28" stroke-width="11" stroke-linecap="round">
          <path d="M211 54 C280 113 350 174 484 286"/>
          <path d="M242 34 C311 93 381 154 515 266"/>
        </g>
        <circle cx="340" cy="167" r="31" fill="#f0dfbd" stroke="#62533d" stroke-width="3" stroke-dasharray="7 6"/>
        <rect x="313" y="147" width="54" height="40" rx="7" fill="#fff9ec" stroke="#62533d" stroke-width="2"/>
        <text x="340" y="173" text-anchor="middle" font-size="17" font-weight="700" fill="#62533d">稍后看</text>
        <text x="48" y="82" font-size="18" font-weight="700" fill="#315c48">蜗牛细线</text>
        <text x="468" y="82" font-size="18" font-weight="700" fill="#302d28">两道车轮印</text>
      </svg>
      <div class="legend">
        <span class="key"><i class="swatch snail"></i>蜗牛细线</span>
        <span class="key"><i class="swatch wheel"></i>玩具车轮印</span>
      </div>
    </section>

    <section class="question" aria-label="初判：哪一种痕迹晚来">
      <h2>你的初判</h2>
      <p>玩具车和蜗牛，哪一种痕迹晚留下？</p>
      <guoling-native style="width:100%; height:210px">
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "哪一种痕迹晚留下？",
                "options": [
                  {"text":"玩具车晚留下","correct":true},
                  {"text":"蜗牛晚留下"},
                  {"text":"还不能确定"}
                ],
                "feedback": {
                  "success":"你的判断和交点线索一致。等会儿揭开交点，看看车轮印和蜗牛线各是什么样。",
                  "failure":"先记下这个想法。等会儿观察交点，找找有没有痕迹在这里断开。"
                }
              }
            }
          }
        </script>
      </guoling-native>
      <p class="rule">这里只比较车印与蜗牛线；先判断，再看交点。</p>
    </section>
  </div>

  <div data-guoling-reveal="车轮印与蜗牛的交点证据">
    <div class="reveal">
      <strong>交点揭开：</strong>车轮印完整穿过，蜗牛细线在交点处断开。因此，车比蜗牛晚留下。我们知道车和竹耙都晚于蜗牛，但还不知道车和竹耙谁先谁后。
    </div>
    <button data-guoling-nav="step.next">看交点证据</button>
  </div>

  <div class="actions">
    <button data-guoling-nav="step.previous">上一页：竹耙</button>
    <button data-guoling-nav="step.next">下一页：并置比较</button>
  </div>
</div>
```

## 第三页｜车和竹耙：还缺哪条线索？

讲者说明：这一幕把两处已知交点放在同一张手记图里，便于比较；蜗牛线分别与车轮印、竹耙纹相交，车轮印与竹耙纹之间留有明显空隙，没有交点。邀请孩子尝试三种意见。每次选择都给出对应反馈，可以改选并比较不同可能。收束时回看证据的边界：两者都晚于蜗牛，不足以证明车和竹耙的相对次序。

```html
<div class="slide">
  <p class="eyebrow">野外手记 · 03 / 03</p>
  <h1>车和竹耙：还缺哪条线索？</h1>
  <p class="lede">两种痕迹都比蜗牛晚；可车印和耙纹之间，没有相交。</p>

  <div class="layout">
    <section class="field" aria-label="并置观察图：蜗牛线分别与车轮印和竹耙纹相交，车印和耙纹不相交">
      <p class="field-label">观察窗 C　·　把两处线索放在一起</p>
      <svg viewBox="0 0 680 330" role="img" aria-label="蜗牛细线分别被竹耙纹和玩具车轮印截断；车轮印和竹耙纹之间没有交点">
        <rect x="8" y="8" width="664" height="314" rx="22" fill="#d7bb8a"/>
        <path d="M48 249 C124 236 170 221 232 205"
              fill="none" stroke="#315c48" stroke-width="13" stroke-linecap="round"/>
        <path d="M271 195 C345 174 392 159 462 147"
              fill="none" stroke="#315c48" stroke-width="13" stroke-linecap="round"/>
        <path d="M502 137 C558 125 595 113 635 101"
              fill="none" stroke="#315c48" stroke-width="13" stroke-linecap="round"/>
        <g stroke="#964b2c" stroke-width="8" stroke-linecap="round">
          <path d="M223 92 L254 225"/><path d="M241 88 L272 221"/>
          <path d="M259 84 L290 217"/><path d="M277 80 L308 213"/>
          <path d="M295 76 L326 209"/><path d="M313 72 L344 205"/>
        </g>
        <g fill="none" stroke="#302d28" stroke-width="11" stroke-linecap="round">
          <path d="M470 49 C496 85 518 113 548 152"/>
          <path d="M500 34 C526 70 548 98 578 137"/>
        </g>
        <circle cx="252" cy="207" r="24" fill="none" stroke="#fff9ec" stroke-width="4"/>
        <circle cx="490" cy="142" r="24" fill="none" stroke="#fff9ec" stroke-width="4"/>
        <text x="72" y="285" font-size="18" font-weight="700" fill="#315c48">蜗牛细线</text>
        <text x="267" y="57" font-size="18" font-weight="700" fill="#7f321f">竹耙密纹</text>
        <text x="525" y="62" font-size="18" font-weight="700" fill="#302d28">两道车轮印</text>
        <path d="M394 88 L435 119" stroke="#62533d" stroke-width="2" stroke-dasharray="5 5"/>
        <text x="365" y="77" font-size="16" font-weight="700" fill="#62533d">两者没有交点</text>
      </svg>
      <div class="legend">
        <span class="key"><i class="swatch snail"></i>蜗牛细线</span>
        <span class="key"><i class="swatch rake"></i>竹耙密纹</span>
        <span class="key"><i class="swatch wheel"></i>玩具车轮印</span>
      </div>
      <p class="small-note">白圈标出两处已知交点；中间没有车印与耙纹的交点。</p>
    </section>

    <section class="question" aria-label="选择你对车和竹耙先后的判断">
      <h2>你怎么判断？</h2>
      <p>车和竹耙，谁最后留下？选一个想法；之后可以改选。</p>
      <guoling-native style="width:100%; height:265px">
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "车和竹耙，谁最后留下？",
                "options": [
                  {"text":"车最后","feedback":"这是一种可能：蜗牛先、竹耙后来、车再后来。它不违反已知交点；但现有线索没有证明车晚于竹耙。要确认，需要车印和耙纹的直接交点证据，或能比较两者时间的可靠记录。"},
                  {"text":"竹耙最后","feedback":"这也是一种可能：蜗牛先、车后来、竹耙再后来。它同样不违反已知交点；但现有线索没有证明竹耙晚于车。要确认，需要车印和耙纹的直接交点证据，或能比较两者时间的可靠记录。"},
                  {"text":"还定不下来","correct":true,"feedback":"这是最贴合现有证据的判断：车和竹耙都晚于蜗牛，但它们没有相交，我们看不到谁盖住谁。“车最后”和“竹耙最后”都可能，却都未被证明。还需要直接交点证据，或可靠的先后时间记录。"}
                ]
              }
            }
          }
        </script>
      </guoling-native>
      <p class="rule">每次选择都可重新比较：一种可能，不等于已有证据证明。</p>
    </section>
  </div>

  <div class="reveal" data-guoling-reveal="收束：证据能告诉我们什么">
    <strong>收束：</strong>交点能告诉我们先后；没有直接比较的地方，就先把判断留空。车和竹耙都比蜗牛晚，但谁更晚，还需要新的证据。
  </div>

  <div class="actions">
    <button data-guoling-nav="step.previous">上一页：看车轮印</button>
    <button data-guoling-nav="course.restart">从头再看</button>
  </div>
</div>
```