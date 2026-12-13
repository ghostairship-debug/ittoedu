# Astra 的 96 与 87 分相差在哪里

**两份首稿脚本已写定不同的构图和点击后的画面。** 三位评审都认为 cobalt 的花叶、亮星分散注意力，揭晓后仍留着点击提示。两作的笔画鳞纹都得到肯定。现有记录能定位差异出现在哪一步，无法判断引入 `object.compose` 是否导致降分。

## 九分如何构成

[三份盲评及分数](../round4/opinions/scores.json)中，quartz（52）对 cobalt（31）逐评为 96 对 87、97 对 87、94.5 对 90。按各项中位数复算，视觉 9.5 对 8.5、原创 9.5 对 8.5、交互 9.5 对 8，折合各差 3 分，准确性均为 10。三人都提到提示残留，两人还提到任务左端靠近飞粉。**即使只把 cobalt 的交互项补到 9.5，按原权重也只到 90。** 这是固定其他分项的算术推演，无法预测重评结果。

## 最早能确认的选择

下表按每次脚本内的文档调用编号，排除保存和渲染。两边均先写整份脚本，调用顺序只说明何时写入文档。

| 作品 | 第一次执行已写入 | 后续改动及原图 |
| --- | --- | --- |
| [quartz 首稿](../round4/evidence/quartz/source/first-1.txt#L231) | 第 3 次写入中轴对称整蛾，第 6 次将鳞纹裁进原生字形。第 9、10 次把提示和任务都放入同一个 700 × 52 的区域，顶边 y=416。第 13 次明确写出提示退出、任务进入。 | 第二次首稿只补生命周期方法。[首稿点击后](../round4/evidence/quartz/source/after.png)已完成原位替换。精修把字纹单元从 8 × 10 调至 10 × 12，调整暗部、增加两侧星点。首次精修改层序后[点击命中衬底](../round4/evidence/quartz/source/failure-report.json)，第二次恢复层序、改为分组。[终稿](../round4/evidence/quartz/page.png)与[点击后](../round4/evidence/quartz/after.png)沿用首稿构图和交互。 |
| [cobalt 首稿](../round4/evidence/cobalt/source/first-1.txt#L70) | 第 3 次已把双蛾、5 朵花、17 颗大星、130 个飞粉点和光标写进整页背景。第 5 次单独插入 y=491 的提示。第 7 次才调用 compose，给标题加字纹、衬底和 y=416 的任务，只指定任务显现。 | [精修](../round4/evidence/cobalt/source/final-1.txt#L70)补生命周期方法，缩小两蛾并外移，光标左移 11 px，馆签下加暗衬。花叶、亮星、飞粉及提示逻辑未改。[终稿](../round4/evidence/cobalt/page.png)与[点击后](../round4/evidence/cobalt/after.png)可见提示和光标一起留下。即使单独隐藏提示文字，画入背景的光标仍在。 |

## 哪些判断经得起反例

- **工具执行与提示引导可分开查。** [quartz 说明](../round4/evidence/quartz/source/run.md)和 [cobalt 说明](../round4/evidence/cobalt/source/run.md)都示范了单向显现，后者额外介绍 compose 和 `reveal:true`。两作终稿都命中原生标题，[quartz](../round4/evidence/quartz/render.json)出现一个对象、消失一个，[cobalt](../round4/evidence/cobalt/render.json)出现一个、消失零个，与脚本一致。未发现播放器吞掉退出动作。工具介绍可能影响前期设计，但背景已由独立调用提交，不能说 compose 执行时生成了花叶。
- **预览确有缺失。** 两份说明的 `mount` 示例都漏了 `update()`，两份最早脚本也都漏写。cobalt [首稿报告](../round4/evidence/cobalt/source/first.json)虽为 `ok:true`，却有生命周期警告，[首图](../round4/evidence/cobalt/source/page.png)是白底报错，[点击图](../round4/evidence/cobalt/source/after.png)已能看见提示残留。quartz [留存首图](../round4/evidence/quartz/source/page.png)对应第二次执行。两者精修前可用的完整画面不同，无法证明修好首图就会改变构图。也没有证据证明作者实际查看了哪张图。
- **改框给出反向证据。** 标题从 700 × 170 改为 732 × 202 后，底边到 y=432。[quartz 衬底仍为原尺寸](../round4/evidence/quartz/resized.json)，任务仍在 y=416，间距为 −16 px。[cobalt 衬底同步变大](../round4/evidence/cobalt/resized.json)，任务到 y=448，仍相距 16 px。此时任务框与固定提示框纵向重合 13 px，[截图](../round4/evidence/cobalt/resized.png)中两行字仍可分辨。盲评分无法替代改框验收。
- **抽样与用时不能给出因果。** [计量](../round4/meter/usage.csv)显示同模型同档各一作，历时 585.3 与 280.9 秒。[调用记录](../round4/meter/calls.csv)含四次与两次保存、渲染，quartz 的额外尝试包含修错。三票只复评了同一对作品。若要区分提示与工具，可先固定工具、预算和可正常运行的示例，只变更是否提醒作者设计揭晓后的画面，比较独立首稿里残留指令的频率。若两边相近，就缺少支持该提示解释的证据。构图偏好需另看多次独立创作，不能用这对作品规定单蛾优于双蛾。
