# 玻璃里的闪电

[正式版：三次曝光、实时分光和个人底片](production/README.md)

果铃 Slides 实时互动试作。打开[离线 HTML](玻璃里的闪电.html)直接玩，或在果铃中打开[可编辑工程](玻璃里的闪电.glx)。打开实验后拖动亮环改变光的方向。第二段起也可以上下拖动发射头，方向键可作微调。音效需主动开启。

1. **留住光。** 从漏光起步。扳过临界角时，出射光消失，原来较暗的反射光获得能量。边界保留入射角与法线供观察。
2. **送达。** 挡光片挡住直线。让光沿玻璃长边反射后绕过挡片，调整末端落点，再发射脉冲。脉冲逐段经过这次操作生成的路径，感光片从实际命中点向两侧显影。
3. **让旧解失效。** 折射液沿刚才实际发生全反射的那一侧推进。液面经过反射点时，计算转用玻璃与折射液的临界角，光射进液体。原路线可叠加对照，观众可以换一侧反射，也可以改变发射高度以移开接触点。

画面以二维光线模型解释玻璃界面上的折射和全反射。玻璃折射率取 1.50，折射液取 1.47，光强分配用未偏振光的菲涅耳反射率。漏出的光画到液体边界为止。脉冲速度和感光片显影速度经过演示处理。 [OpenStax 全反射](https://openstax.org/books/university-physics-volume-3/pages/1-4-total-internal-reflection)

## 工程

开场和回顾由果铃可编辑对象组成。三段实验使用同一个 HTML Source，光线计算、舞台绘制、运动层和输入状态在 [src](src/) 内各有对应源码。从仓库根目录可重新生成独立场景并组装工程和离线导出。

```powershell
node docs/creative-production/works/light-boundary/src/make-stage.mjs output/light-boundary-rebuild/stage.html
node docs/creative-production/works/light-boundary/src/assemble.mjs output/light-boundary-rebuild/stage.html output/light-boundary-rebuild/delivery
```
