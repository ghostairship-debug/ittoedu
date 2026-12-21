# 选区与 GLX 原件的界面手验

本页记录待执行的桌面检查。通过组件或网关测试仍需独立确认真实桌面的高亮、提交、保存和重开。

## 准备

在独立测试工作空间内创建 Markdown 文件和 GLX v2 工程。下面的代码供 Playwright 测试的 Node 端使用，`workspace` 指向本次测试的临时工作空间。

```ts
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createGlxBytes } from '../../src/core/drivers/GlxV2Driver'
import { createNamedSelectionFixture } from '../helpers/g20NamedSelectionFixture'

await mkdir(workspace, { recursive: true })
await writeFile(join(workspace, 'selection.md'),
  '# 选区检查\n\n甲段：先预测😀，再观察。\n\n乙段：保持原样。\n')
await writeFile(join(workspace, 'named-selection.glx'),
  await createGlxBytes(createNamedSelectionFixture()))
```

沿用 `g20ExecutionUI.spec.ts` 的隔离配置与本地响应服务。只通过界面选中和发送，由服务端接收产品实际生成的引用、原件路径与工具回执。在本地模拟响应中暂停工具参数的后半段，以便在提交和回流之间切换选区。不要直接向控制器写入选区，也不要调用真实模型。

## 操作与预期

1. 打开 `selection.md`，切到正文，拖选“先预测😀”。点“AI 修改”，输入“只把这一处改为先猜想😀”。转移焦点后核对高亮和草稿。勾选“仅修改此选区”并发送，等待期间改选乙段。释放响应后，甲段只改这几个字，标题、空行、乙段和其他文字保持原样。切源码核对同一处编辑，再撤销一次。
2. 打开 `named-selection.glx`。在“原件与镜头”中切换“命名态 A”“命名态 B”和“显示全部”。A 显示 A 正文与共用说明，B 显示 B 正文与共用说明，全部视图显示三块。预览默认从 A 开始。
3. 在 A 点击正文块，检查创作助手中当前页和所选内容块的引用。要求“只把 A 正文改为 A 已修改”，发送后暂停响应，再切到 B、选中 B 正文。核对本次提交的页面仍是 `start`，块 ID 为 `first`，实际修改目标是 `first.html`。恢复响应后，A 原件应变为 `<p>A 已修改</p>`，B 原件和共用说明不变。
4. 在 A 选中两个可见块，按方向键检查两块同时移动。切回全部视图，B 的位置保持不变。撤销移动，再撤销和重做正文修改。保存、关闭、重开，核对命名状态、正文及对应原件。
5. 用同一原件做冲突检查。在响应暂停时手改目标文字，再恢复旧请求。检查人工内容得以保留，回执明确说明未应用。只读权限下重复提交，验证原件与撤销栈均未改变。

GLX 的命名状态决定可见块。两个状态共用同一个原件时，修改该原件会反映到两个状态。普通页面或块引用只描述焦点，写入还取决于已授予的权限。权限验证另见 `g20NamedSelection.test.ts` 和 `g20SelectionReplacement.test.ts`。

每轮保留选中、转焦点和回流后的界面证据，并记录实际提交的文档、修订号、选区、授权范围、工具回执及撤销深度。保存和重开分别记录。入口不可用时标记具体失败，保留能独立验证的其他项目。
