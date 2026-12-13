```css
* { box-sizing:border-box }
body { margin:0; background:#faf8f2; color:#153e63; font-family:"Microsoft YaHei", sans-serif }
section { width:1280px; height:720px; padding:70px 84px; background:#faf8f2 }
small { color:#3e637f; font-size:24px; letter-spacing:3px }
h1 { margin:22px 0 32px; padding-bottom:22px; font:700 50px/1.3 "Microsoft YaHei"; border-bottom:2px solid #7695a5 }
guoling-native { display:block; width:1112px; height:282px; font:32px/1.6 "Microsoft YaHei"; color:#143e61 }
nav { display:flex; width:1112px; justify-content:space-between; align-items:center; border-top:1px solid #7695a5; padding-top:28px }
button { background:#143e61; color:white; font:24px/1.4 "Microsoft YaHei"; border:none; border-radius:5px; padding:9px 26px }
```

# 第一柜

```html
<section>
  <small>陶艺馆挑盘子　 /　 01　 /　 03</small>
  <h1>两样都要有</h1>
  <guoling-native><script type="application/json">{"nativeType":"choice","inputs":{"choice":{"prompt":"叶子和青花圈要同时有。哪只可以进柜？","rule":{"traits":["叶子","青花圈"],"match":"all"},"options":[["叶子","无圈"],["叶子","青花圈"],["水滴","青花圈"]],"feedback":{"success":"答对了，这只可以进柜。","failure":"再选一只，两样都要有。"}}}}</script></guoling-native>
  <nav><span></span><button data-guoling-nav="step.next">下一柜</button></nav>
</section>
```

# 第二柜

```html
<section>
  <small>陶艺馆挑盘子　 /　 02　 /　 03</small>
  <h1>这回挑出柜外的那只</h1>
  <guoling-native><script type="application/json">{"nativeType":"choice","inputs":{"choice":{"prompt":"有水滴或青花圈就收。哪只要留在柜外？","rule":{"traits":["水滴","青花圈"],"match":"any","not":true},"options":[["水滴","青花圈"],["叶子","青花圈"],["叶子","无圈"]],"feedback":{"success":"答对了，这只留在柜外。","failure":"这只可以进柜，再找找。"}}}}</script></guoling-native>
  <nav><button data-guoling-nav="step.previous">上一柜</button><button data-guoling-nav="step.next">下一柜</button></nav>
</section>
```

# 第三柜

```html
<section>
  <small>陶艺馆挑盘子　 /　 03　 /　 03</small>
  <h1>正好一样</h1>
  <guoling-native><script type="application/json">{"nativeType":"choice","inputs":{"choice":{"prompt":"叶子和青花圈，正好占一样。哪只可以进柜？","rule":{"traits":["叶子","青花圈"],"match":"exactlyOne"},"options":[["水滴","青花圈"],["叶子","青花圈"],["水滴","无圈"]],"feedback":{"success":"答对了，正好一样。","failure":"再看一眼，只能占一样。"}}}}</script></guoling-native>
  <nav><button data-guoling-nav="step.previous">上一柜</button><button data-guoling-nav="course.restart">重新开始</button></nav>
</section>
```
