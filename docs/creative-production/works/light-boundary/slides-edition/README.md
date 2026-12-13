# 玻璃里的闪电 · 界面实验室 Slides

六张正式原生 Slide 共用一个光学实验台。封面照片、幕标题、操作说明、图例和图注可以在工作台直接编辑。实时玻璃、光路、液面、曝光、观测印样和光纤脉冲由同一个全局 Runtime 绘制。

| 原生页 | 观众能做什么 | 跨页动作 |
| --- | --- | --- |
| 开场 | 看见光导倒角，打开实验台 | 斜边玻璃闸掠过微距照，揭幕时以玻璃长边为画面锚点拉出装置 |
| 留住光 | 拖动青色亮环，比较入射角与临界角 | 金属遮板掠过，正式切到下一页后挡片沿导轨落入光路 |
| 送达 | 绕过挡片并曝光，保留确切方向、高度和路径 | 液体前沿抵达这束光的原反射点，琥珀色弯面盖住换页接缝 |
| 换掉边界 | 在原生「固定角度对照」和「解锁改走另一侧」之间切换。直接拖动琥珀色亮环，也可重播浸润 | 纸面卷边扫过工作台，显出实际记录的两张接触印样 |
| 观测记录 | 阅读自己的干湿对照，回到原反射点或进入应用 | 一道玻璃薄片扫过，进入应用幕 |
| 从实验到应用 | 默认观察光纤脉冲。切换至屏幕光学贴合，对照盖板下的空气隙和透明胶。可返回本人记录 | 原生「光纤导光」和「屏幕光学贴合」切换正式命名状态。返回记录采用反向扫过 |

开场后沿蓝绿色亮环调角。首次试走可保留发射器的中间高度，将方向设为 **−18.5°**。这时玻璃长边入射角为 **71.5°**，和发射方向使用不同参照线。让脉冲命中感光板以后沿原反射点加液。保持入射角 71.5°，用鼠标或液面滑条在空气界面 **41.8°** 和浸润界面 **78.5°** 的临界角之间往返。「固定角度对照」恢复本次原曝光的高度和方向。「解锁改走另一侧」可以改线和重新曝光，并记住上次试走的高度、方向。液面和本人原印样在两态之间保留。从观测记录返回时会回到上次比较态。减弱动效下同样能操作、比较和留记录。

## 实际应用与来源

- **光纤导光。** 恢复早期正式版「光怎样走得更远」的尾声和底片修订版保留的光纤剖面。采用旧尾声的同心纤芯、包层及折返脉冲，将二维长边全反射连接到传输光信号。 [早期正式稿装配](../production/src/assemble.mjs#L59) · [旧剖面绘制](../production/src/fieldnotes-fibre.html) · [底片修订稿装配](../production/rework/src/assemble.mjs#L63) · [Corning 光纤原理](https://www.corning.com/worldwide/en/innovation/the-glass-age/science-of-glass/how-it-works-optical-fiber.html)
- **屏幕光学贴合。** 用透明光学胶填满盖板和显示层之间的空气隙，可以减弱这些内部界面的反光。盖板外表面仍能反光，减反膜依赖薄膜干涉。光学胶是屏幕的实际贴合材料，前面实验使用的高折射率浸润液负责演示接触介质改变时的光路变化。 [EIZO 光学贴合](https://www.eizo.com/library/basics/eizo_optical_bonding/) · [Edmund Optics 光学镀膜](https://www.edmundoptics.com/knowledge-center/application-notes/lasers/an-introduction-to-optical-coatings/)

## 接手与重建

- 修改页内原生内容时，在工作台选择相应 Slide 的文字、图例或照片。作者批量构图源位于 [scenes.mjs](scenes.mjs)。
- 调整光路动作、复盘或反馈，编辑当前工程中「全局 Overlay → 界面实验台」的 Source。仓库可读源在 [experiment.js](experiment.js)、[runtime.css](runtime.css) 和 [transition.js](transition.js)。[初版光学解算](../src/optics.js) 继续由本作复用。
- 在第四幕的工作台状态编辑器可分别修改「固定角度对照」与「解锁改走另一侧」的原生提示和切换按钮。第六幕的「光纤导光」「屏幕光学贴合」保有各自的原生图文。光纤脉冲绘制见 [fibre.js](fibre.js)。
- 正式页和应用幕状态由宿主维护。前景材质盖住画面后执行正式跳转，反向使用同一材质的反方向。往返第六幕保留当前播放会话的个人记录。
- [微距图与原生图例来源](assets/生成素材.md)

```powershell
node docs/creative-production/works/light-boundary/slides-edition/assemble.mjs output/native-slides-20261121/glass-new
```

在新目录构建会用工作台正式创建可编辑 GLX，并从同一保存版本导出离线单 HTML 和网页包。双击单 HTML 即可体验从封面到观测记录的整条路线。

二维模型假定空气、玻璃、浸润液的折射率分别为 1.00、1.50 和 1.47，脉冲和显影使用演示时间。局部界面的临界角定义见 [OpenStax](https://openstax.org/books/university-physics-volume-3/pages/1-4-total-internal-reflection)。
