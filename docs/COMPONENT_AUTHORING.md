# GLX v2 原件与画布

要做一个可复用的互动，可以把它写成独立网页，再放进 GLX。也可以直接插入 Office 文件、SVG、图片和音视频。单独使用的网页可直接打开编辑。旧 Component API 5 的组件包、挂载和实例接口已随[旧栈退场](development-plan/GLX_V2_CUTOVER.md)，历史正文见[归档](archive/README.md#历史原文)。

## 改原件还是改位置

工程结构见 [ProjectData](../src/core/v2/guolingProject.ts)。一份网页可以放在多个位置，每个位置有自己的尺寸、坐标和层级。

| 要改什么 | 从哪里改 |
|---|---|
| 网页文字、图像、脚本、Office 内容 | 找到页面或放置对象的 `path`，编辑对应原件。共用同一原件的地方会一起变化。网页直编见[源码定位和写回](../src/shared/html/v2/directEditFacade.ts)。 |
| 仅一处的大小和位置 | 改 `canvas.blocks` 中对应对象的 `frame`。例如用 `block.move` 移动已有放置，保留同一路径的其他放置。 |
| 仅一处的内容 | 在属性中用「新增独立副本」后编辑副本。复制的是这份原件，引用的外部脚本、数据和图片仍可能共享。 |
| 页序、入口、镜头和状态 | 页序和入口在 `deck`，镜头、状态和讲解路线在 `canvas`。用工程操作调整，保留其他页面对目标的引用。 |
| 跨原件读数 | 在「数据联动」配置 `bindings`，见[联动实现](../src/core/v2/guolingLinkage.ts)和[网页读数](RUNTIME_AUTHORING.md#网页读取工作表)。 |

## 通过工具修改当前稿

1. 用 `file.read` 打开目标工程，保留工程句柄，使用 `file.list` 查看工程内文件。以当前会话中的原件和修订为准，避免覆盖未保存的手改。
2. 改页面、画布或联动时，查看 [project.edit](../src/core/v2/projectEdit.ts) 的操作定义。用 `operationId`、`expectedRevision` 和 `operations` 提交同一次修改。多份工程打开时还需指定 `project`。改网页正文或 Office 内容时，使用对应原件的编辑入口。
3. 检查提交回执和实际变化。作用范围涉及共享原件时，同时看看另一个使用处。需要保存时，用整份工程的句柄调用 `file.save`，核对保存位置和是否仍有未保存修改。示例见[后台连接](../scripts/connect-mcp.ts)。

[用户指南](USER_GUIDE.md) · [合同索引](contracts/README.md) · [网页运行](RUNTIME_AUTHORING.md) · [输出](PUBLISHED_LESSON_V1.md)
