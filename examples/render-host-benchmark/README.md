# 渲染宿主历史样本（Course Project V9 / Published V2）

查看成品可在浏览器中打开本地的 [Published V2 离线网页](render-host-benchmark-v2.html)。这五页展示旧版渲染宿主如何组合原生节点、场景运行时和可复用组件。

| 页 | 可观察的内容 | 对应源码 |
| --- | --- | --- |
| 01 原生节点 | 查看文字、图形与点击目标 | [工程 JSON](project-v9.json) |
| 02 Phaser 运行时 | 点击轨道两侧，观察行星位置和状态文字 | [Phaser 脚本](runtimes/phaser-runtime.js) |
| 03 Three.js 运行时 | 拖动地球、滚轮缩放并恢复视角 | [Three.js 入口](runtimes/three-runtime.entry.ts) |
| 04 DOM 表格组件 | 选择行、排序和重置 | [表格组件](components/editable-table/) |
| 05 Phaser 仪表组件 | 点击仪表的不同位置，观察指针和计数 | [仪表组件](components/phaser-meter/) |

## 查阅制品

- [V9 工程归档](render-host-benchmark-v9.h5lesson)和[工程 JSON](project-v9.json)保留作者侧结构。[发布数据](published-v2.json)和[离线网页](render-host-benchmark-v2.html)保留读者侧内容。
- [运行时目录](runtimes/)保留场景脚本和打包后的 Three.js。可在源码中查看暂停与恢复、静态捕获和销毁逻辑。[静态回退图](assets/)供对照。
- 分发包含 Three.js 的制品时请一并保留 [Three.js 0.185.1 的 MIT 许可与版权通知](THIRD_PARTY_NOTICES_V9.md)。

## 验证范围

[发布物边界检查](../../scripts/releaseArtifactBoundary.ts)的默认清单仍包含本目录的 `.h5lesson`、`published-v2.json` 和离线 HTML。该检查只涉及制品数据边界，不能证明当前编辑器可打开、修改或导出 V9 工程。

旧版生成命令已移除。原有集成测试和浏览器测试已列入 [GLX v2 测试迁移与退役清单](../../docs/development-plan/GLX_V2_TEST_MIGRATION.md)。上表供手动查看样本，交互、静态捕获和反复切页的结果需要另行实测。
