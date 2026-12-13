# 《织到星星那一格》三页原生互动讲演呈现脚本

## 共用样式

```css
:root {
  --ink: #142b3b;
  --paper: #fffdf7;
  --blue: #135e8a;
  --blue-soft: #e4f2f8;
  --gold: #f3c74e;
  --line: #426073;
  --good: #176b43;
  --good-bg: #e4f4e9;
  --try: #82400c;
  --try-bg: #fff0d8;
  --cell-w: 104px;
  --cell-h: 112px;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  padding: 30px 38px 24px;
  width: 1280px;
  height: 720px;
  overflow: hidden;
  background: var(--paper);
  color: var(--ink);
  font-family: "Aptos", "Arial", sans-serif;
}

.screen {
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 4px solid var(--ink);
  padding-bottom: 10px;
}

h1 {
  margin: 0;
  font-size: 36px;
  line-height: 1.08;
  letter-spacing: 0.02em;
}

.page-mark, .direction {
  font-size: 21px;
  font-weight: 800;
}

.instruction {
  margin: 0;
  font-size: 27px;
  line-height: 1.2;
  font-weight: 750;
}

.weave {
  display: flex;
  align-items: stretch;
  justify-content: center;
  gap: 5px;
  width: 100%;
}

.cell {
  min-width: var(--cell-w);
  min-height: var(--cell-h);
  border: 3px solid var(--line);
  border-radius: 12px;
  background: white;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 2px;
  position: relative;
}

.cell .symbol {
  font-size: 43px;
  line-height: 1;
  font-weight: 900;
}

.cell .name {
  font-size: 20px;
  line-height: 1.05;
  font-weight: 800;
}

.cell .number {
  font-size: 16px;
  line-height: 1;
  font-weight: 800;
  color: #334c5a;
}

.leaf { background: #e8f4e7; }
.moon { background: #fff4cc; }
.star { background: #e5f1fa; }
.flower { background: #f8e8f0; }

.divider {
  align-self: center;
  font-size: 30px;
  font-weight: 900;
  padding: 0 4px;
}

.keyline {
  margin: 0;
  text-align: center;
  font-size: 20px;
  font-weight: 700;
}

.question-area {
  display: grid;
  grid-template-columns: 1fr 1.15fr;
  gap: 20px;
  align-items: stretch;
  min-height: 0;
  flex: 1;
}

.question-copy {
  border-left: 8px solid var(--blue);
  padding: 12px 16px;
  background: var(--blue-soft);
  border-radius: 8px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 10px;
}

.question-copy h2 {
  margin: 0;
  font-size: 27px;
  line-height: 1.15;
}

.question-copy p {
  margin: 0;
  font-size: 20px;
  line-height: 1.28;
}

.choice-wrap {
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

guoling-native {
  display: block;
  width: 100%;
  min-height: 220px;
  border: 3px solid var(--line);
  border-radius: 12px;
  padding: 12px;
  background: white;
}

.nav {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 48px;
  border-top: 2px solid #9aadb7;
  padding-top: 8px;
}

.nav button {
  min-width: 180px;
  min-height: 44px;
  padding: 7px 18px;
  border: 3px solid var(--ink);
  border-radius: 10px;
  background: white;
  color: var(--ink);
  font-size: 21px;
  font-weight: 850;
}

.nav .hint {
  font-size: 16px;
  font-weight: 700;
  text-align: center;
}

.feedback-note {
  border-radius: 9px;
  padding: 8px 12px;
  font-size: 18px;
  line-height: 1.2;
  font-weight: 750;
}

.success-note {
  color: var(--good);
  background: var(--good-bg);
  border: 2px solid var(--good);
}

.retry-note {
  color: var(--try);
  background: var(--try-bg);
  border: 2px solid var(--try);
}

.reverse-weave {
  direction: rtl;
}

.reverse-weave .cell {
  direction: ltr;
}

@media (max-width: 900px) {
  body { padding: 18px; }
  h1 { font-size: 29px; }
  .instruction { font-size: 22px; }
  .cell { min-width: 72px; min-height: 92px; }
  .cell .symbol { font-size: 34px; }
  .cell .name { font-size: 16px; }
  .question-area { grid-template-columns: 1fr 1fr; gap: 12px; }
}
```

## 第1页｜找出最短循环段

讲者说明：请先让学生观察十格织纹，不要提前说出循环长度或答案。重点是核对候选片段能否从头到尾接上两组相同纹样。若孩子选了“叶、月、叶”，引导其继续看第4、5格和下一轮的开头；循环不是在第二片叶子处重新开始，而是在“花”之后接回第一片叶子。

```html
<div class="screen">
  <div class="topline">
    <h1>织纹里的重复秘密</h1>
    <div class="page-mark">第 1 页 / 3</div>
  </div>

  <p class="instruction">仔细看一看：哪一小段纹样按原来的次序重复出现？</p>

  <div class="weave" aria-label="前十格织纹：叶、月、叶、星、花，叶、月、叶、星、花">
    <div class="cell leaf"><span class="number">1</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">2</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">3</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">4</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">5</span><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="divider" aria-hidden="true">｜</div>
    <div class="cell leaf"><span class="number">6</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">7</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">8</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">9</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">10</span><span class="symbol">✿</span><span class="name">花</span></div>
  </div>

  <p class="keyline">对照第 1—5 格和第 6—10 格：两组能不能一格一格对上？</p>

  <div class="question-area">
    <div class="question-copy">
      <h2>选出能完整重复、而且最短的一段。</h2>
      <p>先自己判断，再点选。每片叶子都要看它在整段里的位置。</p>
    </div>
    <div class="choice-wrap">
      <guoling-native>
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "哪一段是最短的完整循环段？",
                "options": [
                  { "text": "❧ 叶、☾ 月、❧ 叶、✦ 星、✿ 花", "correct": true },
                  { "text": "❧ 叶、☾ 月、❧ 叶", "correct": false },
                  { "text": "❧ 叶、☾ 月", "correct": false },
                  { "text": "☾ 月、❧ 叶、✦ 星、✿ 花", "correct": false }
                ],
                "feedback": {
                  "success": "正确！前五格和后五格完全相同：叶、月、叶、星、花。两片叶子是循环段里的两个不同位置；织完“花”以后，才回到下一轮的第一片叶子。",
                  "failure": "再看两组对齐的位置。把“叶、月、叶”当成一段容易让人误以为第二片叶子就要重来；但它后面还有“星、花”，而第6格才接回第1格的叶。请找一段能从头到尾对齐两组、并且再短就接不上的片段，再选一次。"
                }
              }
            }
          }
        </script>
      </guoling-native>
    </div>
  </div>

  <div class="nav">
    <span class="hint">先观察位置，再判断重复从哪里接回开头。</span>
    <button data-guoling-nav="step.next">下一页 →</button>
  </div>
</div>
```

## 第2页｜找出第47格

讲者说明：让学生把余数对应到循环段中的位置，而不是直接把余数当作答案。正确推理是47 = 5 × 9 + 2；前45格是9个完整循环段，余下两格依次为叶、月，所以第47格是月。点选前不揭示结果；选错后请孩子回到可见的五格循环段数一数。

```html
<div class="screen">
  <div class="topline">
    <h1>把五格循环继续织下去</h1>
    <div class="page-mark">第 2 页 / 3</div>
  </div>

  <p class="instruction">照这个规律一直织下去：第 47 格会是什么？</p>

  <div class="weave" aria-label="两个完整循环段和继续延伸的省略号">
    <div class="cell leaf"><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="divider" aria-hidden="true">｜</div>
    <div class="cell leaf"><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="divider" aria-label="后面还有相同循环">……</div>
  </div>

  <p class="keyline">每段 5 格；想一想 47 格里有几个完整循环，还剩几格。</p>

  <div class="question-area">
    <div class="question-copy">
      <h2>第 47 格是什么纹样？</h2>
      <p>把余下的格子对应回循环段：余数表示这一轮走到第几格。</p>
    </div>
    <div class="choice-wrap">
      <guoling-native>
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "第47格会织成哪一种纹样？",
                "options": [
                  { "text": "❧ 叶", "correct": false },
                  { "text": "☾ 月", "correct": true },
                  { "text": "✦ 星", "correct": false },
                  { "text": "✿ 花", "correct": false }
                ],
                "feedback": {
                  "success": "正确！47 = 5 × 9 + 2。9个完整循环到第45格；第46格是余下部分的第1格“叶”，第47格是第2格“月”。",
                  "failure": "先算 47 = 5 × 9 + 2：9个完整循环到第45格，余数2表示再看循环段的第2格，不是第9格，也不是纹样名称。余下两格依次是叶、月；第46格是叶，第47格是月。回到五格循环段数一数，再选一次。"
                }
              }
            }
          }
        </script>
      </guoling-native>
    </div>
  </div>

  <div class="nav">
    <button data-guoling-nav="step.previous">← 上一页</button>
    <span class="hint">把余数对回循环段的位置。</span>
    <button data-guoling-nav="step.next">下一页 →</button>
  </div>
</div>
```

## 第3页｜从右端往回看

讲者说明：强调织造顺序始终从第1格开始，观察方向改变不会改变格号或已织好的图案。从右端向左读时，依次看第24、23、22格，答案是星、叶、月。若孩子把第24格当作循环起点，提醒其先从织造起点判断每格位置，再从右端按格号递减读取。

```html
<div class="screen">
  <div class="topline">
    <h1>织好了，从右端往左看</h1>
    <div class="page-mark">第 3 页 / 3</div>
  </div>

  <p class="instruction">织纹已经织好。现在从右端向左端看：第 24、23、22 格依次是什么？</p>

  <div class="direction">织造方向：第 1 格 → 第 24 格（织造顺序不变）</div>

  <div class="weave reverse-weave" aria-label="24格完整织纹；右端依次为第24格星、第23格叶、第22格月；织造仍从左端第1格开始">
    <div class="cell star"><span class="number">24</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell leaf"><span class="number">23</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">22</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">21</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">20</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">19</span><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="cell leaf"><span class="number">18</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">17</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">16</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">15</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">14</span><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="cell leaf"><span class="number">13</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">12</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">11</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">10</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">9</span><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="cell leaf"><span class="number">8</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">7</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">6</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell star"><span class="number">5</span><span class="symbol">✦</span><span class="name">星</span></div>
    <div class="cell flower"><span class="number">4</span><span class="symbol">✿</span><span class="name">花</span></div>
    <div class="cell leaf"><span class="number">3</span><span class="symbol">❧</span><span class="name">叶</span></div>
    <div class="cell moon"><span class="number">2</span><span class="symbol">☾</span><span class="name">月</span></div>
    <div class="cell leaf"><span class="number">1</span><span class="symbol">❧</span><span class="name">叶</span></div>
  </div>

  <p class="keyline">从织造起点编号；现在由右端开始读，格号依次递减。</p>

  <div class="question-area">
    <div class="question-copy">
      <h2>选出从右端向左读到的三格。</h2>
      <p>按顺序读第 24 格、第 23 格、第 22 格。观察方向变了，织纹本身没有重织。</p>
    </div>
    <div class="choice-wrap">
      <guoling-native>
        <script type="application/json">
          {
            "nativeType": "choice",
            "inputs": {
              "choice": {
                "prompt": "第24格、第23格、第22格依次是什么？",
                "options": [
                  { "text": "✦ 星、❧ 叶、☾ 月", "correct": true },
                  { "text": "❧ 叶、☾ 月、❧ 叶", "correct": false },
                  { "text": "☾ 月、❧ 叶、✦ 星", "correct": false },
                  { "text": "✿ 花、✦ 星、❧ 叶", "correct": false }
                ],
                "feedback": {
                  "success": "正确！织造仍从第1格起按五格循环。第24格是星；从右端再向左一格是第23格叶，再一格是第22格月。观察方向改变，不会改写织造顺序。",
                  "failure": "先看右端的格号，再向左每次移动一格：先读第24格，再读第23格，最后读第22格。不要把从右向左观察误当成反向重新织造，也不要把第24格当作新循环的第1格。对照编号和纹样，再选一次。"
                }
              }
            }
          }
        </script>
      </guoling-native>
    </div>
  </div>

  <div class="nav">
    <button data-guoling-nav="step.previous">← 上一页</button>
    <span class="hint">看清格号，再按观察方向读取。</span>
    <button data-guoling-nav="course.restart">↺ 从头开始</button>
  </div>
</div>
```

**制作说明：**三页共用同一组样式与可编辑文字、格子和选择题内容；纹样不依赖外部图片。选择题均在作答后给出反馈，错误反馈提示具体核对方法，并允许重新选择。第一页不显示上一页按钮以保持整作起点；第二、三页提供上一页，前两页提供下一页，末页提供从头开始。