# 局部排版与互动

普通 HTML、CSS 可以表达完整构图。标题、说明、照片、图表与操作按含义和共享关系排列。对照材料可以一屏并列，长段阅读保留自然滚动，局部活动给反馈留出空间。既有原件按实际来源局部续改。需要独立拖动时，见[原件与画布块](material-assembly.md)。以下例子说明机制，主题和呈现可以自由设计。
原生表单和 CSS 状态互动也可以直接表达。下面的单选按钮属于同一表单、共用 `name`，反馈由 `:checked` 决定；原生重置恢复默认选择，不需要脚本。

```html
<style>
  .choice-demo .feedback { display: none; }
  .choice-demo #choice-a:checked ~ .answer-a,
  .choice-demo #choice-b:checked ~ .answer-b { display: block; }
</style>
<form class="choice-demo">
  <fieldset>
    <legend>选择一个观察结果</legend>
    <input type="radio" id="choice-a" name="observation" checked>
    <label for="choice-a">甲组</label>
    <input type="radio" id="choice-b" name="observation">
    <label for="choice-b">乙组</label>
    <p class="feedback answer-a">当前选择：甲组。</p>
    <p class="feedback answer-b">当前选择：乙组。请说明你的观察依据。</p>
    <button type="reset">恢复默认选择</button>
  </fieldset>
</form>
```

保留表单、label、同组单选和对应的 CSS 关系。需要局部修改时，使用 `file.read` 读取当前工程中的实际页面或外部样式，再用 `file.patch` 沿原文与路径修改，带 `source:"project"`。不要为改一个标签覆盖整页。

局部互动拥有自己的内容和状态时，也可使用标准 iframe 引用同目录或子目录的独立 HTML。下面两段源文可以在普通浏览器中作为一组文件使用。

```html
<section style="display:grid;grid-template-columns:1fr 1fr;gap:24px">
  <p>先预测，再点击按钮观察记录。</p>
  <iframe src="experiment.html" title="观察实验"
          style="width:100%;height:180px;border:0"></iframe>
</section>
```

对应的 `experiment.html` 使用普通 HTML、CSS 和 JS，例如：

```html
<!doctype html>
<html lang="zh"><body style="margin:0;font:24px sans-serif">
  <button id="observe">观察次数：0</button>
  <script>
    let count = 0;
    const button = document.getElementById('observe');
    button.addEventListener('click', () => button.textContent = '观察次数：' + ++count);
  </script>
</body></html>
```

也可以用标准 `iframe srcdoc` 内嵌局部文档。尺寸由外层 CSS 或宽高属性表达。独立 HTML 的资源相对其目录解析，srcdoc 中的资源相对外层文件解析。共享脚本或状态的内容可保留在同一个程序里。交付单文件时仍要检查相关资源能否脱离原目录运行。
# 两个完整局部体验

需要理解操作、构图和反馈如何共同表达内容时，可读取并运行 [原文取证与时间判断](examples/text-evidence.html) 或 [预测与变量关系](examples/variable-relation.html)。它们是完整可运行局部片段，不是所有作品必套的题材、页数或技术模板。

原文例使用《论语·为政》2.4的真实章句，原文、年龄顺序与判断在同一视线中。选择句子改变时间高亮和解释；选择判断时反馈说明当前证据是否足够及支持范围，避免将作者自述误当人人必须遵守的年龄标准。原文来源为 [中国哲学书电子化计划](https://ctext.org/text.pl?if=en&node=1121&remap=gb)，不是课件摘要。

变量例保持宽为3厘米，以同一长值驱动长方形、面积、坐标点和实际记录；预测后将长从4调至8可检验面积是否变为2倍。图表单位、初始值、状态及复位均明确；这是准确几何演示，不冒称实测数据。可改问题、图形、初始参数和反馈，保各消费者用同一状态。

两个例子均有初始画面、真实操作、可解释反馈和复位。独立预览用于检查片段，放进作品后保留可编辑源文和周围人工布局。正式尺寸、输入和导航按本次承诺实际检查。
