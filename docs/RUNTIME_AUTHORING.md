# 网页原件的运行与编辑

独立网页和 GLX 中的网页都可使用 HTML、CSS、JavaScript 和 SVG。交互规则、局部状态和动画写在网页原件里。页面顺序、跨页导航、画布位置和镜头由[工程](COMPONENT_AUTHORING.md)管理。旧 Runtime API 2/3 和 Component API 5 的宿主接口见[历史资料](archive/README.md#历史原文)。

## 预览与手改

- 模块引用和资源路径按实际文件组织。源码入口见[模块解析](../src/shared/html/modules/moduleGraph.ts)和[工程预览](../src/main/workbench/glx/GlxPreview.ts)。预览有[沙箱限制](../src/shared/html/v2/glxPreviewSandbox.ts)，网页不能假定可以调用桌面内部接口。
- 点选编辑需要找到对应的源文字、属性或数据。动态内容找不到唯一来源时，可从「编辑原件 → 展开源码」改实际生成它的逻辑。保留脚本和已有交互。见[直编入口](../src/shared/html/v2/directEditFacade.ts)。
- 区分网页运行时的读者输入和作者设定的初值。要改变下一次打开时的内容，修改原件或对应数据并保存。需要读者续读时，查看「交付」中的本机进度选项。

## 网页读取工作表

在 GLX 的「数据联动」中给当前网页开放工作表「报名」的 `D3`。再设离线试算，输入格 `C3` 取 0 至 5 的整数，结果格为 `D3`。此时网页可以同时显示实报和试算结果。

```html
<p>实报 <output id="actual"></output>，按 3 人试算 <output id="estimate"></output></p>
<script>
  const sheet = window.workbook.sheet('报名')
  document.querySelector('#actual').textContent = sheet.cell('D3')
  document.querySelector('#estimate').textContent = sheet.trial({ C3: 3 }).D3
</script>
```

`cell` 读取已开放的实报，`trial` 查导出时预计算的结果，不修改工作簿。未开放的格子和范围外的输入会报错。这个示例依赖工程提供的读数接口，单独取出 HTML 时还需处理数据来源。见[读者接口](../src/core/delivery/workbook.ts)和[选页交付实例](../tests/e2e/glxStage3ScopedDelivery.spec.ts)。

## 试运行和交付

在工程中点「试运行」，检查实际按钮、输入和跳转。多页作品默认按访问加载，依赖未访问页后台脚本时可在网页交付中选「打开时加载所有页面」。需要离线使用时，用真实导出物在原工作空间之外复查关键操作和资源。见[网页编译](../src/core/delivery/index.ts)和[输出指南](PUBLISHED_LESSON_V1.md)。
