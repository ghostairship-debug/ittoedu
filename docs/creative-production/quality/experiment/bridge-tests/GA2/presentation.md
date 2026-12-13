# 《纸桥实验室》呈现脚本

```css
:root {
  font-family: "Trebuchet MS", "Noto Sans", sans-serif;
  color: #17324d;
  background: #eef9ff;
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-width: 320px;
  background:
    radial-gradient(circle at 12% 16%, #fff3a8 0 5%, transparent 5.2%),
    radial-gradient(circle at 88% 82%, #d8f5d3 0 8%, transparent 8.2%),
    #eef9ff;
}

.lab {
  width: min(100%, 1100px);
  min-height: 620px;
  margin: 0 auto;
  padding: clamp(22px, 5vw, 56px);
  display: grid;
  align-content: center;
  gap: 22px;
}

.topline {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #41627e;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: .04em;
}

.sticker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  border: 2px solid #b8d6e8;
  border-radius: 999px;
  background: #fff;
}

h1 {
  max-width: 800px;
  margin: 0;
  color: #17324d;
  font-size: clamp(36px, 7vw, 68px);
  line-height: 1.04;
  letter-spacing: -.035em;
}

.lead {
  max-width: 760px;
  margin: 0;
  color: #31536e;
  font-size: clamp(19px, 2.7vw, 26px);
  line-height: 1.5;
}

.card {
  padding: clamp(18px, 3vw, 30px);
  border: 3px solid #c6e1ef;
  border-radius: 26px;
  background: #fff;
  box-shadow: 0 9px 0 #d7eaf4;
}

.question {
  font-size: clamp(21px, 3vw, 30px);
  font-weight: 900;
  line-height: 1.35;
}

.choice-row, .record-grid, .actions {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.pick {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  min-height: 58px;
  padding: 12px 18px;
  border: 3px solid #b8d6e8;
  border-radius: 18px;
  background: #f5fbff;
  color: #17324d;
  font-size: 20px;
  font-weight: 800;
  cursor: pointer;
}

.pick:has(input:checked) {
  border-color: #2879c8;
  background: #e4f3ff;
  box-shadow: 0 0 0 4px #c8e7ff;
}

.pick input {
  width: 22px;
  height: 22px;
  accent-color: #2879c8;
}

button, .nav-button {
  min-height: 54px;
  padding: 12px 20px;
  border: 0;
  border-radius: 16px;
  background: #1769aa;
  color: #fff;
  font: inherit;
  font-size: 19px;
  font-weight: 900;
  cursor: pointer;
  box-shadow: 0 5px 0 #104c7c;
}

button:hover, .nav-button:hover { background: #0e5a98; }
button:active, .nav-button:active {
  transform: translateY(3px);
  box-shadow: 0 2px 0 #104c7c;
}

button:focus-visible, summary:focus-visible, input:focus-visible {
  outline: 4px solid #ffbf3f;
  outline-offset: 4px;
}

button.secondary, .nav-button.secondary {
  border: 3px solid #b8d6e8;
  background: #fff;
  color: #1769aa;
  box-shadow: 0 5px 0 #d7eaf4;
}

.diagram {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 18px;
}

.bridge-card {
  min-height: 180px;
  padding: 18px;
  border: 3px solid #c6e1ef;
  border-radius: 22px;
  background: #fbfeff;
}

.bridge-card strong {
  display: block;
  margin-bottom: 18px;
  font-size: 20px;
}

.paper {
  height: 52px;
  margin: 18px auto 8px;
  width: min(90%, 300px);
  border: 4px solid #e5a63a;
  border-radius: 9px;
  background: #ffe3a6;
}

.paper.flat { height: 22px; margin-top: 32px; }

.wave {
  width: min(90%, 300px);
  height: 48px;
  margin: 20px auto 8px;
  background: repeating-linear-gradient(
    135deg, #ffe3a6 0 16px, #e5a63a 16px 20px, #fff3d4 20px 35px
  );
  clip-path: polygon(0 50%, 12% 10%, 25% 50%, 38% 90%, 50% 50%, 63% 10%, 75% 50%, 88% 90%, 100% 50%, 100% 100%, 0 100%);
}

.coin-row {
  display: flex;
  justify-content: center;
  gap: 6px;
  margin: 12px auto 0;
}

.coin {
  width: 25px;
  height: 25px;
  border: 3px solid #c78319;
  border-radius: 50%;
  background: #ffd45b;
  box-shadow: inset 0 0 0 3px #ffe99d;
}

.record {
  flex: 1 1 280px;
  border: 3px solid #b8d6e8;
  border-radius: 20px;
  background: #fff;
  overflow: hidden;
}

.record summary {
  padding: 18px;
  color: #1769aa;
  font-size: 20px;
  font-weight: 900;
  cursor: pointer;
}

.record-body {
  padding: 0 18px 20px;
  color: #17324d;
  font-size: 22px;
  font-weight: 800;
  line-height: 1.45;
}

.record-body p { margin: 8px 0; }

.result {
  display: inline-block;
  margin-top: 10px;
  padding: 8px 14px;
  border-radius: 14px;
  background: #fff0b8;
  color: #593a00;
  font-size: 28px;
}

.note {
  color: #41627e;
  font-size: 17px;
  line-height: 1.5;
}

.boundary {
  border-left: 8px solid #f0b632;
  border-radius: 12px;
  padding: 16px 20px;
  background: #fff8dd;
  color: #493900;
  font-size: clamp(19px, 2.5vw, 25px);
  font-weight: 800;
  line-height: 1.45;
}

@media (max-width: 620px) {
  .lab { min-height: 100vh; }
  .diagram { grid-template-columns: 1fr; }
  .topline { align-items: flex-start; flex-direction: column; }
}
```

## 第一页｜先猜猜看

讲者意图：先让孩子带着问题观察两种纸形并作出自己的预测。此页不评分、不判断对错，也不显示实验记录。两个单选项只用于本页的预测表达，不承诺跨页保存。

```html
<div class="lab">
  <div class="topline">
    <span class="sticker">🧪 纸桥实验室</span>
    <span>先观察，再猜一猜</span>
  </div>

  <h1>哪一种纸桥，能托住更多硬币？</h1>
  <p class="lead">欢迎来到纸桥实验室！想一想：同一张纸，平平地放，还是折成波纹，哪一种能托住更多硬币？</p>

  <div class="diagram" aria-label="两种纸桥形状示意">
    <div class="bridge-card">
      <strong>平平的纸</strong>
      <div class="paper flat"></div>
    </div>
    <div class="bridge-card">
      <strong>折成波纹的纸</strong>
      <div class="wave"></div>
    </div>
  </div>

  <div class="card">
    <div class="question">先选一个你的猜测：</div>
    <div class="choice-row" style="margin-top:16px">
      <label class="pick"><input type="radio" name="guess"> 平纸</label>
      <label class="pick"><input type="radio" name="guess"> 波纹纸</label>
    </div>
    <p class="note">这只是预测，不计分，也不用担心猜得对不对。我们等会儿再看实验记录。</p>
  </div>

  <div class="actions">
    <button data-guoling-nav="step.next">看看记录 →</button>
  </div>
</div>
```

## 第二页｜打开两条记录

讲者意图：让孩子按自己的顺序分别打开记录，并亲眼对照其中的数字。两条记录互相独立，可反复打开。记录明确标为虚构示例，不补写未提供的实验步骤或条件；“同条件”仅沿用内容策划中的表述。

```html
<div class="lab">
  <div class="topline">
    <span class="sticker">🔎 实验记录</span>
    <span>点开两条记录，自己比较</span>
  </div>

  <h1>每次点开一条记录</h1>
  <p class="lead">读读这条记录托住了几枚硬币。两条记录都可以再次打开。</p>

  <div class="record-grid">
    <details class="record">
      <summary>📄 打开平纸的记录</summary>
      <div class="record-body">
        <p>同条件实测：平纸托住</p>
        <span class="result">2 枚硬币</span>
        <div class="coin-row" aria-label="两枚硬币示意">
          <span class="coin"></span><span class="coin"></span>
        </div>
      </div>
    </details>

    <details class="record">
      <summary>📄 打开波纹纸的记录</summary>
      <div class="record-body">
        <p>同条件实测：波纹纸托住</p>
        <span class="result">9 枚硬币</span>
        <div class="coin-row" aria-label="九枚硬币示意">
          <span class="coin"></span><span class="coin"></span><span class="coin"></span>
          <span class="coin"></span><span class="coin"></span><span class="coin"></span>
          <span class="coin"></span><span class="coin"></span><span class="coin"></span>
        </div>
      </div>
    </details>
  </div>

  <p class="note">这是用于本作品的虚构记录，不是真实实验报告。记录只提供这里写出的结果。</p>

  <div class="actions">
    <button class="secondary" data-guoling-nav="step.previous">← 回到预测</button>
    <button data-guoling-nav="step.next">说说这次发现 →</button>
  </div>
</div>
```

## 第三页｜这次发现到哪里为止

讲者意图：总结本次两条记录中的数字差异，同时明确结论边界，不把记录推广为适用于所有纸张、纸桥、材料或条件的规律。提供回看记录与重新开始的实际导航。

```html
<div class="lab">
  <div class="topline">
    <span class="sticker">💡 发现与边界</span>
    <span>一次记录，不是所有情况</span>
  </div>

  <h1>这是这次记录里的发现</h1>

  <div class="card">
    <p class="lead">在这次记录里，平纸托住了 <strong>2 枚硬币</strong>，波纹纸托住了 <strong>9 枚硬币</strong>。</p>
    <div class="diagram" aria-label="本次记录数字对照">
      <div class="bridge-card">
        <strong>平纸</strong>
        <div class="paper flat"></div>
        <div class="result">2 枚硬币</div>
      </div>
      <div class="bridge-card">
        <strong>波纹纸</strong>
        <div class="wave"></div>
        <div class="result">9 枚硬币</div>
      </div>
    </div>
  </div>

  <div class="boundary">
    这只说明这次记录里的数字不一样。不能据此推断所有纸张、所有纸桥、所有材料或所有条件下都会有同样结果。
  </div>

  <p class="lead">想再看一次吗？可以返回，重新打开两条记录。</p>

  <div class="actions">
    <button class="secondary" data-guoling-nav="step.previous">← 返回看记录</button>
    <button data-guoling-nav="course.restart">从头再来 ↺</button>
  </div>
</div>
```