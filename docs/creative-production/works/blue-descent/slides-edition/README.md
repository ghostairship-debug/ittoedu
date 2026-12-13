# 深蓝之下 · 潜航讲台

10 张正式 Slides，从水面、暮光和暗海进入热液循环与四份 NOAA 科考档案，最后把三段亲自做过的观测带进一次证据判断。右侧的标题、正文、图注和档案媒体是可以独立修改的工作台对象。底部航线还可以回到任何观测点。

左侧共用水体、镜头、鱼体、海雪与热液舞台。下潜时水线经过镜头，同一条鱼在场内进出并可直接拖向腹面。热液循环先沿同一个羽流位置呈现实拍局部，另页的原生黑烟囱照片承接末帧。右侧遮光片经过阅读窗时提交正式导航。管虫、水母和潜器档案使用独立的光学快门转场。切页与返回沿工作台的正式场景身份，鱼的光量、同一颗粒和手记保留在本次播放会话中。

## 使用和续改

- 在工作台打开 GLX 后可直接编辑各页文字、图注、图片和视频。全局 Underlay 是共用观测窗，Overlay 放航线和转场遮光，局部 Source 处理实验操作。预览或导出后可以拖鱼、点选海雪、调节压强、标记照片与回看手记。
- 工作台导出的单 HTML 支持离线播放。网页包使用其自带的 `index.html`，发布到任意静态 HTTP 源即可。出处链接在终页，可联网查看。
- `scenes.mjs` 定义原生对象及来源，`world.mjs` 提供共享舞台和窄操作层，`instruments.mjs` 提供讲台操作与遮光转场，`assemble.mjs` 走正式工作台创建、保存和导出。

在仓库根目录运行 `node docs/creative-production/works/blue-descent/slides-edition/assemble.mjs`，正式交付会落在 `output/blue-slides-20261121/final/delivery`。加 `--sample` 可构建三页独立样片。`verify.mjs` 接受产物的 manifest，检查真实 Chromium 播放与独立工作台冷开编辑。

## 命名状态版

热液页的「下渗」「受热反应」「涌出混合」和证据页的「待取证」及三种取证方式都可以在正式状态目录中直接打开。每个状态的说明是独立原生文字。热液画面读取实际正式状态，回访航线沿用最近一次确认的状态。观测手记、连续光量和海雪进度在本次播放会话中共享。

运行 `node docs/creative-production/works/blue-descent/slides-edition/state-edition.mjs` 从已验的 r72 副本构建命名状态版，也可以使用 `--base` 指定基线 manifest。GLX、单 HTML、网页包落在 `output/blue-slides-20261121/state-edition/delivery`。`verify-states.mjs` 检查正式状态直达、操作和回访，以及独立 GLX 副本中状态说明的改写保存与冷开。

水面和鱼体为[创作示意](../commercial/media/生成素材.md)。NOAA 的[原始档案、署名和资产](../media/ASSET-NOTES.md)各有地点、时间和独立的科考深度。4000 米是组合航线终点。Crossota 档案沿用无声 1280×720 选段，音景为可选的合成声。
