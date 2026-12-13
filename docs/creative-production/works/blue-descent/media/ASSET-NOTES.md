# 《深蓝之下》素材说明

## 影像身份与真实深度

**hero-surface.jpg 是本会话生成的 AI 情境插画。** 它不是科考照片，不对应真实物种、航次、拍摄地点或具名科研设备，仅用于开场氛围，不作为现场科学证据。该文件未套用 NOAA 公共领域或 CC 许可标签。

四张科考照片均来自 NOAA Ocean Exploration，原始下载字节和嵌入元数据保持不变：

| 文件 | 来源与深度 | 署名 |
|---|---|---|
| vent-black-smoker-noaa.jpg | [2016 马里亚纳黑烟囱](https://oceanexplorer.noaa.gov/multimedia/edu-themes-vents-and-volcanoes-media-multimedia-smoker/)；所在海底区域约 3,290 米，非逐帧精确深度 | NOAA Ocean Exploration, 2016 Deepwater Exploration of the Marianas |
| jellyfish-crossota-noaa.jpg | [Enigma Seamount 的 Crossota 属水母](https://www.noaa.gov/stories/beauty-in-motion-jellyfish-thats-turning-heads)；约 3,700 米，2016-04-24 | NOAA Office of Ocean Exploration and Research, 2016 Deepwater Exploration of the Marianas |
| tubeworms-tempus-fugit-noaa.jpg | [Tempus Fugit 管虫群落](https://oceanexplorer.noaa.gov/multimedia/daily-image-media-20200714/)；2011 航次，探测区域约 2,560 米 | NOAA Ocean Exploration, Galápagos Rift Expedition 2011 |
| rov-deep-discoverer-noaa.jpg | [Deep Discoverer 与断层壁](https://oceanexplorer.noaa.gov/multimedia/deep-discoverer/)；4,755 米，2025 航次 | NOAA Ocean Exploration, 2025 Beyond the Blue |

这些是各自来源的真实深度，不能统一改标为同一次“4,000 米现场实录”。黑烟囱的 339°C 指喷口液体；Crossota 镜头不是来源已确认的生物自发光记录。

## 加工与许可

- **水母短片与封面：** jellyfish-crossota-loop.mp4 取自 [NOAA 原始发布视频](https://oceanexplorer.noaa.gov/multimedia/video-playlist-best-jellyfish/) 的 21.0–32.0 秒区间，保留 1080p，H.264 CRF 20，移除音轨并启用 faststart。成品为 329 帧、10.977633 秒，可重复播放，但没有制作无缝转场。jellyfish-crossota-poster.jpg 来自剪辑的第一解码帧。两项均写入来源、署名及加工说明。
- **NOAA 影像许可：** 所选来源图注没有另附版权限制，按 [NOAA Ocean Exploration FAQ](https://oceanexplorer.noaa.gov/faqs/) 的公共领域政策使用；保留图注署名、来源链接及元数据。该政策只适用于这里登记的 NOAA 影像。
- **字体：** noto-sans-sc-500.ttf、noto-sans-sc-700.ttf、noto-serif-sc-500.ttf 由本机 Noto SC 可变字体先生成指定字重静态实例，再按实际文字集合制作 TTF 子集。版权、许可声明及许可链接保留在 name 表。Noto-OFL.txt 原样下载自 [Noto 官方 Sans/LICENSE](https://raw.githubusercontent.com/notofonts/noto-cjk/main/Sans/LICENSE)，并与 [Serif/LICENSE](https://raw.githubusercontent.com/notofonts/noto-cjk/main/Serif/LICENSE) 比较确认完全一致，适用 SIL OFL 1.1。
- **字符覆盖：** 字集重新提取自最新 src/deck.mjs、src/programs.mjs、src/diagrams.mjs 与 src/sources.mjs，共 698 个不同输入字符，其中 580 个汉字全部覆盖。三份子集均保留源字体可用的 694 个请求字符。源字库缺少的可见字符仍为 ₀、↺、⛶，由系统字体回退；换行无需字形。

## 打包边界

最终运行资源共 **11 项**：1 张 AI 情境插画、4 张 NOAA 照片、1 段无声短片、1 张短片封面、3 份字体子集、1 份 OFL 许可。精确文件名、字节数和 SHA-256 见 media-sources.json 的 finalDeliveryFiles；建议同时附上这份说明与 JSON 清单。

以下内容只用于溯源或制作，**不必随作品打包，也不要用递归复制整个 media 目录的方式交付**：

- jellyfish-crossota-noaa-original.mp4：未修改的完整 NOAA 原始视频。
- font-characters.txt：字体制作输入及覆盖证据。
- tools/：便携 FFmpeg 与下载包、全量静态字体、中间帧、加工脚本和验证输出。

原始溯源文件保留在工作目录；本次登记没有删除或改写它们。

## 最终源码快照

以下为最终源码版本的字节数与 SHA-256。11 项运行资源已逐项核对，实际文件大小与哈希均和清单一致；本轮登记没有改写运行资源。

| 源文件 | 字节数 | SHA-256 |
|---|---:|---|
| src/deck.mjs | 19583 | `69b90cf0cc794d557c51646bf32e675dd1c5069fc70bf74360267fe63c544755` |
| src/programs.mjs | 22805 | `ea1b068a7ff74071bd0e64ba9533c8d3cb64f745d7c89fd648972ff1598a98f6` |
| src/diagrams.mjs | 19197 | `01d52925036242fcb76ac615215bcc53c3506bb07c9294270698aff94114aa42` |
| src/sources.mjs | 8832 | `cc075218f97e227eae7c82d31ff1cbcb1d405afe768cfaf74604bb892585d038` |

