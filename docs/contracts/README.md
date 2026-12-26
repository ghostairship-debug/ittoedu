# 正式合同入口

现行工程是 **GLX v2**。从 [ProjectData 与校验](../../src/core/v2/guolingProject.ts)查看工程结构，从 [GlxV2Driver](../../src/core/drivers/GlxV2Driver.ts)查看文件的打开、恢复与保存。

| 要查的内容 | 当前依据 |
|---|---|
| 工程清单、页面、画布、联动 | `manifest`、`deck`、`canvas`、`bindings` 四份 [JSON Schema](../../artifacts/ai-capabilities/schemas/) 由[能力索引](../../artifacts/ai-capabilities/index.json)的 `protocols.project` 列出。原件在 `ProjectData.files`，大媒体按清单和驱动读取。 |
| 工程结构编辑 | [project.edit 输入与操作](../../src/core/v2/projectEdit.ts) · [文档会话](../../src/core/documents/DocumentSession.ts) |
| 原件编辑和网页运行 | [原件与画布指南](../COMPONENT_AUTHORING.md) · [网页运行指南](../RUNTIME_AUTHORING.md) · [桌面请求](../../src/shared/workbench/glxDesktop.ts) |
| 交付 | [请求和回执](../../src/shared/workbench/glxDelivery.ts) · [网页编译](../../src/core/delivery/index.ts) · [输出指南](../PUBLISHED_LESSON_V1.md) |

离线索引供查询。某次连接可调用的工具以实际授权和工具发现结果为准。旧 Project 10/11、Published 和 Component API 的退场见[切换记录](../development-plan/GLX_V2_CUTOVER.md)。旧合同原文见[历史资料](../archive/README.md#历史原文)。

[架构合同](../development-plan/ARCHITECTURE_CONTRACT.md) · [已验范围与限制](../development-plan/CURRENT_STATUS.md)
