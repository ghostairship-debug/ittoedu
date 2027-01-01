# 果铃工作台

果铃是人和 AI 共同创作、编辑和管理文件的桌面工作台。可以直接编辑独立网页、Markdown 和 Office 文稿，也可以把网页、Word、PPT、Excel、图片和音视频放在同一份 **GLX v2** 工程里。工程保留原件、画布和联动关系，读者可用浏览器打开导出的网页。

## 启动

Windows 10/11 x64，安装 Node.js LTS 和 npm。在仓库根目录双击 [启动果铃工作台.cmd](启动果铃工作台.cmd)，首次启动会按需安装依赖和 Electron，并检查构建。也可以在根目录用命令行启动。

```powershell
npm ci
npm start
```

首次准备依赖用 `npm ci`。`npm start` 构建桌面版后启动，`npm run start:quick` 检查并按需更新构建后启动，开发调试用 `npm run dev`。命令见 [package.json](package.json)。

本地打包前用 `npm run build` 检查能力清单与类型，构建桌面端，核验产物字体，并运行随包资源、启动、HTML 与代码动画创作测试。`npm run dist:win` 在这些检查通过后生成 Windows x64 便携版和目录版。全量单元与集成测试用 `npm test`，正式发布验收用 `npm run verify:release`。

## 先试一份作品

打开资料所在文件夹作为工作空间。已有网页可直接打开。需要组合多个原件时，在文件树选「新建 果铃工程」，点「插入原件」或「导入网页」，编辑后点「试运行」。按 Ctrl+S 保存 `.glx`。在「交付」里选读者网页、可编辑工程或单个原件。详见[用户指南](docs/USER_GUIDE.md)。

当前工程使用 GLX v2。旧版 Project 10/11 工程不再自动转换。请保留旧稿，用能打开它的旧版取出原件，再在新工程中组合。旧版试用包和本机导览的界面、格式只对应制作当时。

## 后台 MCP 连接

已有桌面构建时可单独启动后台宿主。新检出目录先安装依赖并运行 `npm run build:desktop`。将示例路径换成实际工作空间的绝对目录。

```powershell
npm run --silent mcp:server -- --workspace "D:\作品" --ready-json
```

使用[启动器](scripts/launch-mcp-server.ts)返回的实际 endpoint 和工作空间连接。复用已有宿主时，实际授权目录可能与请求目录不同。[连接样例](scripts/connect-mcp.ts)用 `file.read` 和 `file.list` 读取已有 GLX v2 工程，指定 `--apply` 时调用 `project.edit`，指定 `--save` 时用工程句柄调用 `file.save`。客户端断开后共享宿主继续运行。

## 文档入口

| 目的 | 入口 |
|---|---|
| 操作、创作与交付 | [用户指南](docs/USER_GUIDE.md) · [文档导航](docs/README.md) |
| 已验证的开发版能力与限制 | [当前状态](docs/development-plan/CURRENT_STATUS.md) · [GLX v2 集成验收](docs/development-plan/GLX_V2_INTEGRATION.md) · [两件独立网页的同稿交接](docs/development-plan/benchmarks/creation-handoff-1226.md) |
| 下一阶段 | [新会话启动提示词](docs/development-plan/NEXT_EXECUTION.md#launch) · [当前开发入口](docs/development-plan/NEXT_EXECUTION.md#active-frontier) · [通用创作框架与交互内容首发方案](docs/development-plan/INTERACTIVE_CREATION_PLAN.md)（待开工） |
| 工程、运行和交付 | [源合同](docs/contracts/README.md) · [原件与画布](docs/COMPONENT_AUTHORING.md) · [网页运行](docs/RUNTIME_AUTHORING.md) · [输出指南](docs/PUBLISHED_LESSON_V1.md) |
| 开发约定 | [开发入口](AGENTS.md) · [核心原则与授权边界](DEVELOPMENT.md) · [技术与操作参考](docs/development-plan/README.md) |
| 历史记录 | [变更日志](CHANGELOG.md) · [归档索引](docs/archive/README.md) |
