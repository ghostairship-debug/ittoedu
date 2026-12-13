# 《纸桥实验室》呈现脚本

```css
:root {
  font-family: "Noto Sans SC", "Microsoft YaHei", sans-serif;
  color: #18324a;
  background: #f4fbff;
}

* {
  box-sizing: border-box;
}

.scene {
  min-height: 680px;
  padding: 42px 54px;
  border: 8px solid #d8f1ff;
  border-radius: 32px;
  background:
    radial-gradient(circle at 92% 10%, #fff2a8 0 58px, transparent 59px),
    linear-gradient(145deg, #ffffff 0%, #effaff 100%);
}

.kicker {
  color: #397da8;
  font-size: 18px;
  font-weight: 800;
  letter-spacing: 0.08em;
}

h1 {
  margin: 10px 0 14px;
  color: #163f61;
  font-size: 42px;
  line-height: 1.15;
}

.lead {
  max-width: 850px;
  margin: 0 0 28px;
  font-size: 24px;
  line-height: 1.5;
}

.card {
  padding: 24px;
  border: 3px solid #c6e9f7;
  border-radius: 24px;
  background: #fff;
  box-shadow: 0 8px 0 #d9f1fb;
}

button {
  min-height: 54px;
  padding: 13px 22px;
  border: 0;
  border-radius: 18px;
  color: #14354d;
  background: #ffd95b;
  box-shadow: 0 5px 0 #e5ae2a;
  font: inherit;
  font-size: 20px;
  font-weight: 800;
  cursor: pointer;
}

button:hover {
  background: #ffe477;
}

button:focus-visible {
  outline: 4px solid #2169a0;
  outline-offset: 4px;
}

button.secondary {
  color: #16445f;
  background: #c9efff;
  box-shadow: 0 5px 0 #89cfe8;
}

button.secondary:hover {
  background: #dcf6ff;
}

nav {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 30px;
}

.paper {
  width: 260px;
  height: 76px;
  margin: 0 auto;
  border: 4px solid #54a8d2;
  border-radius: 10px;
  background: #dff6ff;
}

.paper.wavy {
  height: 94px;
  border: 0;
  background: repeating-linear-gradient(
    135deg,
    #69bfdf 0 16px,
    #dff6ff 16px 32px
  );
  clip-path: polygon(
    0 50%, 12.5% 8%, 25% 50%, 37.5% 92%,
    50% 50%, 62.5% 8%, 75% 50%, 87.5% 92%,
    100% 50%, 100% 100%, 0 100%
  );
}

.paper-label {
  margin: 12px 0 0;
  color: #397da8;
  font-size: 18px;
  font-weight: 800;
  text-align: center;
}

.compare {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 22px;
  margin: 26px 0;
}

.record {
  min-height: 190px;
  text-align: center;
}

.record h2 {
  margin: 0 0 18px;
  font-size: 25px;
}

.evidence {
  margin-top: 20px;
  padding: 16px;
  border-radius: 16px;
  color: #174764;
  background: #e8f8ff;
  font-size: 25px;
  font-weight: 800;
}

.coins {
  margin-top: 8px;
  color: #a87500;
  font-size: 21px;
  letter-spacing: 0.08em;
}

.conclusion {
  margin: 24px 0;
  padding: 24px;
  border-left: 10px solid #ffcc3d;
  border-radius: 16px;
  background: #fff7d6;
  font-size: 25px;
  line-height: 1.5;
}

.limit {
  padding: 20px 24px;
  border: 3px dashed #80bed6;
  border-radius: 20px;
  background: #f2fbff;
  font-size: 21px;
  line-height: 1.5;
}

@media (max-width: 700px) {
  .scene {
    min-height: 600px;
    padding: 26px 22px;
  }

  h1 {
    font-size: 34px;
  }

  .lead {
    font-size: 21px;
  }

  .compare {
    grid-template-columns: 1fr;
  }
}
```

## 第1页｜先猜一猜

讲者说明：邀请孩子先观察两种纸的形状并作出自己的猜想。此页只收集初判，不给出答案、对错判断或评分；不要求解释原因。

```html
<div class="scene">
  <div class="kicker">纸桥实验室 · 先观察，再猜想</div>
  <h1>同一张纸，哪种形状更能承重？</h1>
  <p class="lead">想一想：纸平平地放着，还是折成波纹形，能承住更多硬币？选一个你的猜想。</p>

  <div class="compare">
    <div class="card">
      <div class="paper" aria-hidden="true"></div>
      <p class="paper-label">平平的纸</p>
    </div>
    <div class="card">
      <div class="paper wavy" aria-hidden="true"></div>
      <p class="paper-label">折成波纹形的纸</p>
    </div>
  </div>

  <guoling-native style="display:block; min-height:190px;">
    <script type="application/json">
      {"nativeType":"choice","inputs":{"choice":{"prompt":"你猜哪一种纸能承住更多硬币？","graded":false,"options":[{"text":"平平放着的纸"},{"text":"折成波纹形的纸"}]}}}
    </script>
  </guoling-native>

  <nav aria-label="页面导航">
    <button data-guoling-nav="step.next">看看实测记录 →</button>
  </nav>
</div>
```

## 第2页｜打开两次实测记录

讲者说明：让孩子分别主动点开两条记录，再比较结果。每次点击揭示一条实测记录，记录均按策划所述的同条件实验呈现；不补充未提供的实验条件。可先看其一，再看另一条。

```html
<div class="scene">
  <div class="kicker">纸桥实验室 · 两次实测</div>
  <h1>分别点开，看看记录</h1>
  <p class="lead">每次点开一条记录。看完两条后，比较平纸和波纹纸各承住了多少枚硬币。</p>

  <div class="compare">
    <section class="card record" aria-label="平纸实测记录区域">
      <h2>平纸</h2>
      <div class="paper" aria-hidden="true"></div>
      <p class="paper-label">同一张纸，平放</p>
      <button class="secondary" data-guoling-nav="step.next">点开：平纸记录</button>
      <p class="evidence" aria-label="平纸同条件实测记录" data-guoling-reveal="平纸实测记录">
        同条件实测记录：承重 <strong>2 枚硬币</strong>
        <span class="coins" aria-hidden="true">● ●</span>
      </p>
    </section>

    <section class="card record" aria-label="波纹纸实测记录区域">
      <h2>波纹纸</h2>
      <div class="paper wavy" aria-hidden="true"></div>
      <p class="paper-label">同一张纸，折成波纹形</p>
      <button class="secondary" data-guoling-nav="step.next">点开：波纹纸记录</button>
      <p class="evidence" aria-label="波纹纸同条件实测记录" data-guoling-reveal="波纹纸实测记录">
        同条件实测记录：承重 <strong>9 枚硬币</strong>
        <span class="coins" aria-hidden="true">● ● ● ● ● ● ● ● ●</span>
      </p>
    </section>
  </div>

  <p class="lead">两条记录都看过了吗？把 2 枚和 9 枚放在一起比较。</p>

  <nav aria-label="页面导航">
    <button class="secondary" data-guoling-nav="step.previous">← 返回猜一猜</button>
    <button data-guoling-nav="step.next">继续看这次发现 →</button>
  </nav>
</div>
```

## 第3页｜这次发现了什么？

讲者说明：把结论和两条记录对应起来，并明确结论适用范围只到本次实验。提供返回实测记录与重新开始的入口，方便孩子回看猜想、证据和结论。

```html
<div class="scene">
  <div class="kicker">纸桥实验室 · 对照记录，说明发现</div>
  <h1>这次实验发现了什么？</h1>

  <div class="compare">
    <div class="card record">
      <h2>平纸</h2>
      <div class="paper" aria-hidden="true"></div>
      <p class="evidence">2 枚硬币</p>
    </div>
    <div class="card record">
      <h2>波纹纸</h2>
      <div class="paper wavy" aria-hidden="true"></div>
      <p class="evidence">9 枚硬币</p>
    </div>
  </div>

  <p class="conclusion">
    在这次实测中，折成波纹形的纸承住的硬币比平放的纸多。
  </p>

  <p class="limit">
    这是这次纸张、支撑和硬币实验中的发现。形状可能影响承重；但不能只根据这次实验，就说所有折纸或所有桥都一定会这样。
  </p>

  <nav aria-label="回看与重新开始">
    <button class="secondary" data-guoling-nav="step.previous">← 返回实测记录</button>
    <button data-guoling-nav="course.restart">返回猜一猜，重新开始</button>
  </nav>
</div>
```