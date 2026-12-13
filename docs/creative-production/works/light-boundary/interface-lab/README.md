# 玻璃里的闪电 · 界面实验室

暗色实验台上的三次观察。

- **留住光**。拖动青色亮环，入射角从法线开始量。超过临界角后，对应长边接触处发生全反射。
- **送达**。挡片沿导轨进入装置。调整亮环和发射器高度，让光绕过挡片后曝光，感光板从实际落点显影。
- **换掉边界**。装置保留曝光时的发射高度和方向。浸润液到达本次曝光的反射点时，光路和临界角同步改变。可反向拖动琥珀色亮环或用前沿滑块重看，也可解锁发射器再试另一条路线。

个人观测记录使用本次曝光在干、湿两种边界上的角度和光路。便于首次试走的参数是发射高度保持初始值，光束方向设为 **−18.5°**。光在长边的入射角则是 **71.5°**。两种角度使用不同的参照线。

## 源码与重建

- `stage.html`、`style.css` 定义页面、字号、交互台和观测记录。可修改现场说明、操作结构和色彩变量。
- `lab.js` 管理连续实验、输入、脉冲、回放和记录。可改变引导节奏和状态联动。
- `renderer.js` 绘制玻璃切边、金属、挡片、液面、光路和印样。封面使用本作新生成的[玻璃微距静物图](assets/hero.webp)。[生成提示词](assets/生成素材.md)
- `../src/optics.js` 是光学解算源。沿用初版的二维斯涅尔定律和菲涅耳强度模型，玻璃折射率 1.50，浸润液折射率 1.47。脉冲和显影使用演示速度。

```powershell
node docs/creative-production/works/light-boundary/interface-lab/build.mjs output/commercial-works-20261121/glass-source/interface-lab.html
node docs/creative-production/works/light-boundary/interface-lab/assemble.mjs output/commercial-works-20261121/glass-source/interface-lab.html output/commercial-works-20261121/glass-new
```

第一条命令生成可直接离线打开的单 HTML。第二条通过正式工作台入口，在新的目标目录生成 GLX 和工作台离线 HTML。GLX 的连续装置从正式 `entry.html` 源文档编辑，试验数据保留在当前浏览会话。[本作交付文件](../../../../../output/commercial-works-20261121/glass-v3/) · [原生交互模板《偏振片对照》](template/index.html) · [模板修改说明](template/README.md)

## 参考

- 局部折射、独立高光与可读的前景层。 [Aave Labs](https://aave.com/design/building-glass-for-the-web) · [Nicholas Gamolin](https://nicholasgamolin.com/experiments/glass)
- 观众操作本身生成可携带的观察结果。 [Tellart《Chrome Web Lab》](https://www.tellart.com/projects/chrome-web-lab-making-the-internet-physical/)
- 入射角、临界角、反射与折射定义。 [OpenStax](https://openstax.org/books/university-physics-volume-3/pages/1-4-total-internal-reflection) · [PhET Bending Light](https://phet.colorado.edu/en/simulations/bending-light)
