---
name: build-courseware-project
description: 将用户指定的已有 HTML 或多文件网页导入可编辑的果铃工程，保留原稿、布局与交互。新作和已有工程续改各走对应方法。
---

# 从已有 HTML 交付果铃工程

先确认用户指定的入口和输出位置。保留正文、配色、排版、资源、脚本和导航，直接采用已有作品。用户要求新创作时用 `orchestrate-courseware`，修改已有工程用 `edit-content`，避免重导覆盖手改。

## 通过工作台导入

在已授权工作区内，用 `workflow` 提交已有 HTML 的入口相对路径。例如工作区里有 `课例/lesson.html` 及其相对依赖，用户要新建并保存 `斜抛运动.glx`，直接传入

```json
{"action":"start","program":{"from":"课例/lesson.html","create":"斜抛运动.glx","finish":true}}
```

`create` 是完整的工程相对文件名。用户同时要求离线网页时，在 `program` 里加 `"offline":"斜抛运动.html"`。还需继续检查、修改或做其他操作时省略 `finish`。工作台负责读取可用的当前稿与引用文件、建立工程、装配并保存。采用回执中的实际路径，分别核对工程和读者版状态。遇到停止或结果未知，先查现有任务和输出，避免重复创建。

已有网页可使用标准 HTML、CSS、SVG、脚本、模块和嵌入文档。保留共享状态和局部互动，允许自由设计。不要求作者添加私有标记、登记表、模板或页编号。缺资源或脚本失效时按具体诊断局部处理，保留原件和可用内容，不用截图或假按钮替代交互。

## 按需要继续

- 工作台文件选择器、插入页面、另存和提取原件见 [build-method.md](references/build-method.md)。
- 已有 React、Vue 或第三方构建产物见[外部网页](references/external-case-build.md)。
- 页面与资源关系见 [HTML 输入与分页](references/html-draft-contract.md)，可编辑范围见[承载方式](references/representation-capabilities.md)。
- 需要交互验证或导出验收时见[验证边界](references/validation-boundaries.md)。明确说明实际检查过的路径和未解决的缺口。

工具发现与文件使用按需查阅工作台的[共享指南](../workbench-usage/SKILL.md)。内置工具通过 `file.read` 传 `source:"skill"`、`sourceId:"workbench-usage"` 和指南内的相对 `path`，安装版沿本次目录返回的完整名称读取。
