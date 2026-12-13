```css
:root {
  --ink: #17213b;
  --paper: #fffdf6;
  --leaf: #087a4a;
  --moon: #1769aa;
  --star: #a83d9b;
  --flower: #c54b16;
  --line: #26334f;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 3vh 4vw;
  color: var(--ink);
  background: var(--paper);
  font-family: "Noto Sans CJK SC", "Microsoft YaHei", sans-serif;
  font-size: clamp(22px, 3vw, 38px);
  line-height: 1.35;
}
h1 { margin: 0 0 0.25em; font-size: clamp(32px, 5vw, 60px); }
.lead { margin: 0 0 0.45em; font-weight: 700; }
.hint { margin: 0.3em 0; font-size: 0.78em; }
.pattern {
  display: flex;
  flex-wrap: wrap;
  gap: 0.18em;
  margin: 0.45em 0;
}
.cell {
  display: grid;
  place-items: center;
  min-width: 1.8em;
  min-height: 1.8em;
  border: 3px solid var(--line);
  border-radius: 0.12em;
  background: white;
  font-size: clamp(30px, 4vw, 52px);
  font-weight: 900;
}
.cell.leaf { color: var(--leaf); }
.cell.moon { color: var(--moon); }
.cell.star { color: var(--star); }
.cell.flower { color: var(--flower); }
.cell.group-end { margin-right: 0.32em; }
.row-label { font-size: 0.68em; font-weight: 800; }
.choice-area { margin-top: 0.35em; min-height: 5.4em; }
.feedback-space { min-height: 3.2em; }
.nav {
  display: flex;
  justify-content: space-between;
  margin-top: 0.35em;
  font-size: 0.72em;
}
button { font: inherit; }
```

## 第一幕｜找出最短花样

讲者意图：让孩子先从重复纹样中找规律，不把“图案又出现了”误当成最短周期。格子里的文字是可编辑的纹样；竖线标出每五格，帮助看清循环但不替孩子判断。选择后再看反馈；答错仍可改选。

```html
<section>
  <h1>织到星星那一格</h1>
  <p class="lead">小织坊要织一条重复花样。先看纹样，再选最短的一组。</p>
  <p class="hint">从左往右看。每个大格里的字就是这一格的纹样。</p>
  <div class="pattern" aria-label="十五格织带纹样">
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower">花</span>
  </div>
  <p class="row-label">选一组：它能一遍遍接起来，织出上面整条纹样吗？</p>
  <div class="choice-area">
    <guoling-native style="display:block; min-height:5.4em">
      <script type="application/json">
        {"nativeType":"choice","inputs":{"choice":{"prompt":"哪一组是能反复织出整条纹样的最短一组？","options":[{"text":"叶"},{"text":"叶、月"},{"text":"叶、月、叶"},{"text":"叶、月、叶、星、花","correct":true}],"feedback":{"success":"对！五格一组，叶、月、叶、星、花接起来正好重复。再检查更短的长度：1格不行，格1是叶、格2是月；2格不行，格2是月、格4是星；3格不行，格1是叶、格4是星；4格不行，格1是叶、格5是花。所以最短周期是5格。","failure":"先别只看开头几格像不像。候选小组要反复接上整条纹样；逐一比对：长度1在格1和2就不同，长度2在格2和4不同，长度3在格1和4不同，长度4在格1和5不同。再选能接出整条纹样的最短一组。"}}}}
      </script>
    </guoling-native>
  </div>
  <p class="feedback-space" aria-label="作答后显示反馈"></p>
  <nav class="nav" aria-label="课件翻页">
    <span>第一页</span><button data-guoling-nav="step.next">下一页 →</button>
  </nav>
</section>
```

## 第二幕｜不用一格一格数到47

讲者意图：把五格循环用于定位远处格子。整条重复纹样仍可直接编辑；孩子先作答，再用“9组是45格，余下2格”理解第47格的位置，而不是从头逐格数。

```html
<section>
  <h1>不用一格一格数到47</h1>
  <p class="lead">小织坊继续编织同一条纹样。找找第47格是什么。</p>
  <div class="pattern" aria-label="重复的五格循环">
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower">花</span>
  </div>
  <p class="hint">每5格一组：叶、月、叶、星、花。后面照样重复。</p>
  <div class="choice-area">
    <guoling-native style="display:block; min-height:5.4em">
      <script type="application/json">
        {"nativeType":"choice","inputs":{"choice":{"prompt":"按这个规律一直编下去，第47格是什么？","options":[{"text":"叶"},{"text":"月","correct":true},{"text":"星"},{"text":"花"}],"feedback":{"success":"对！47 = 9 × 5 + 2。9组是45格；第46格是新一组第1格“叶”，第47格是第2格“月”。只要算它在五格循环里的位置，不必逐格数到47。","failure":"想一想47除以5：47 = 9 × 5 + 2，前9组是45格。余下的2格是新一组里的第2格，不是把余数直接当图案；第46格是第1格“叶”，第47格是第2格。再选一次。"}}}}
      </script>
    </guoling-native>
  </div>
  <p class="feedback-space" aria-label="作答后显示反馈"></p>
  <nav class="nav" aria-label="课件翻页">
    <button data-guoling-nav="step.previous">← 上一页</button>
    <button data-guoling-nav="step.next">下一页 →</button>
  </nav>
</section>
```

## 第三幕｜从织带右端往回看

讲者意图：让孩子在完整的24格织带上看清右端三格，再按实际方向从右向左读。格号依然从左端开始；本页依据五格循环，24、23、22格依次是星、叶、月。

```html
<section>
  <h1>从织带右端往回看</h1>
  <p class="lead">织带一共24格，格号从左端开始。看清右端，再向左读。</p>
  <div class="row-label">格号（从左端起）</div>
  <div class="pattern" aria-label="24格织带格号">
    <span class="cell">01</span><span class="cell">02</span><span class="cell">03</span><span class="cell">04</span><span class="cell group-end">05</span>
    <span class="cell">06</span><span class="cell">07</span><span class="cell">08</span><span class="cell">09</span><span class="cell group-end">10</span>
    <span class="cell">11</span><span class="cell">12</span><span class="cell">13</span><span class="cell">14</span><span class="cell group-end">15</span>
    <span class="cell">16</span><span class="cell">17</span><span class="cell">18</span><span class="cell">19</span><span class="cell group-end">20</span>
    <span class="cell">21</span><span class="cell">22</span><span class="cell">23</span><span class="cell">24</span>
  </div>
  <div class="row-label">织带纹样</div>
  <div class="pattern" aria-label="24格织带纹样，最右端为星">
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span><span class="cell flower group-end">花</span>
    <span class="cell leaf">叶</span><span class="cell moon">月</span><span class="cell leaf">叶</span><span class="cell star">星</span>
  </div>
  <p class="hint">织带右端 →　从右往左看前三格　←</p>
  <div class="choice-area">
    <guoling-native style="display:block; min-height:5.4em">
      <script type="application/json">
        {"nativeType":"choice","inputs":{"choice":{"prompt":"从右端开始，向左看前三格，依次是什么？","options":[{"text":"星、叶、月","correct":true},{"text":"月、叶、星"},{"text":"星、花、星"}],"feedback":{"success":"对！24 = 4 × 5 + 4，所以第24格是循环第4项“星”；第23格是“叶”，第22格是“月”。从右端向左依次是星、叶、月，格号仍从左端起。","failure":"从右端看要先读第24格，不是把循环正向读过去。24 = 4 × 5 + 4，所以第24格是“星”；往左的第23格是“叶”，第22格是“月”。按24、23、22格再试一次。"}}}}
      </script>
    </guoling-native>
  </div>
  <p class="feedback-space" aria-label="作答后显示反馈"></p>
  <nav class="nav" aria-label="课件翻页">
    <button data-guoling-nav="step.previous">← 上一页</button>
    <span>第三页</span>
  </nav>
</section>
```