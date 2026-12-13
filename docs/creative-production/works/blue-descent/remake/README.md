# 深蓝之下 · Runtime-first 重制

从海面到海底的 20 幕科学特稿。持续水体承接观察光、海洋雪和热液过程。独立原生对象承载正文、档案照片、视频和判断反馈。不同航次的档案保留实际地点、深度和许可。

- [创作策划](01-创作策划.md)与[呈现脚本](02-呈现脚本.md)
- [场景与原生对象](scenes.mjs) · [持续水体源码](stage-world.mjs) · [操作与正式导航](controls.mjs)
- [原始 r121 项目与历史核验](../README.md) · [素材与许可](../media/ASSET-NOTES.md)
- [交付文件与验收记录](../../../../../output/runtime-first-blue-descent-20261120/RESULT.md)

## 从源码重建

在仓库根目录准备播放器、Renderer 和 Electron 的源码构建。装配脚本通过独立的正式 Gateway 新建工程，调用原生保存和导出。`--samples` 生成只含 05、10、14 的三幕对照副本。每次运行用新的输出目录。

```powershell
node scripts/prepare-source-launch.mjs renderer electron
node docs/creative-production/works/blue-descent/remake/assemble.mjs --out output/blue-descent-rebuild/full
node docs/creative-production/works/blue-descent/remake/assemble.mjs --samples --out output/blue-descent-rebuild/samples
```

播放使用正式场景身份推进。操作区单独接收拖动和键盘输入，持续水体消费小型运行事件。时间轴、镜头插值和粒子位置在该实例运行周期内维护。原生正文和档案内容可在工作台中独立修改。
