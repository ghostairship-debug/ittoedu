# 让一段视频带着字幕和提问进入讲演

[返回总方案](README.md) · [互通现状](../GLX_INTEROP_ASSESSMENT_20261213.md) · 媒体工作包评审稿

**建议先做一条链路。作者在 GLX 演示页给视频配可修改的字幕，选一句设置停讲，观众看到问题后点「继续」，断网也能完整播放。** 首版只新增字幕编辑、显示和从当前字幕设置互动的入口。视频、问题卡、按钮仍是可单独选中和复用的组件。一次讲演可以停多久，由人决定。

## 作者怎样操作

沿用[旧印厂轮滑夜的现场手记](../../creative-production/quality/round3/brief.md#L9)。以下假设作者另有一段弯道录像，时间仅作设计示例。

1. 插入录像，选原片第 12 至 28 秒。在视频属性里导入 SRT 或 VTT，也可在播放时标记起止并填一句。逐行可试听、改字、调时间。时间有误的行保留待修，其他行照用。现有[项目资料](../../../src/renderer/workbench/studio/StudioLibrary.tsx#L124)仅把这两种文件当文字接收。
2. 选中第 18 至 21 秒的「后来我拿它当终点」，在句首添加停讲。选本页已有的问题卡「银把手对小满意味着什么？」和继续按钮。软件一次[写入两条规则并设初始隐藏](../../../src/shared/componentInteractionData.ts#L218)。到第 18 秒暂停并显示两者，点击继续后收起两者、从暂停处续播。生成的规则仍能在[互动面板](../../../src/renderer/ui/InteractionEditor.tsx#L85)修改。
3. 时间点取设置时的原片秒数。以后改字不动规则，调句首时列出同一视频在原时间点的规则，作者可选一起移动。删字幕不连带删题。读者关闭字幕仍能看见问题。

## 时间和内容由谁维护

| 对象 | 实现与取舍 |
| --- | --- |
| 视频和字幕 | 沿用[插入与替换](../../../src/renderer/media/commitCourseMediaAuthoring.ts#L128)。在[媒体实例数据](../../../src/components/media/data.ts#L21)增加可选字幕段，保存起止秒和文本。首版一条公开文字轨，支持常用时间码与多行文字，遇到无法保留的样式或定位给出提示。同一素材可有不同剪入点和字幕。只改字幕时原播放器留在原处，替换录像后提示复核时间。 |
| 播放与定位 | 每段只认该媒体元素的 [currentTime](../../../src/components/media/runtime.ts#L117)。上例片内第 6 秒对应原片第 18 秒，倍速不改时间码。字幕按当前时间落在左闭右开区间显示，跳转直接算当前句，停讲保留当前句，出点清空。[定位封面或入点](../../../src/components/media/runtime.ts#L129)也可能产生时间采样。新增停讲功能要区分首播前的取帧定位和播放后的拖动，前者不启动停讲。 |
| 动作与舞台 | [视频到点规则](../../../src/player/components/runtime/ComponentWorldInteractions.ts#L427)按实例越过阈值触发，快进跨过也算，退回阈值之前再越过可重触发。暂停发生在收到对应播放采样时，无法保证精准停帧。问题卡入场沿用[动作实现](../../../src/player/components/runtime/ComponentWorldInteractions.ts#L251)，视频暂停后仍可完成。整场暂停、离页与重播交给[舞台](../../../src/player/components/ComponentRuntimeWorld.ts#L390)和[音频管理器](../../../src/player/AudioManager.ts#L511)。不另起倒计时，不抢翻页笔下一步。 |

## 保存和交付

- **GLX 与网页**。工程保留媒体、字幕和行为。网页复用[运行资源收集](../../../src/core/publish/componentPlatform/buildPublishedCourseV3.ts#L239)及[编译播放器](../../../src/player/componentPlatform/compiledPlayer.ts#L202)，随视频挂载字幕，沿用[元数据预载](../../../src/components/media/render.ts#L5)。普通离线版不依赖字幕原路径、工作台或联网服务。选择 16 秒只限制播放范围，交付仍可能包含整段原片。只允许公开选段时，先用已裁好的文件。
- **纸面与视频**。[长文打印](../../../src/renderer/export/componentPlatform/print/index.ts#L148)已有标题、视频初态画面与播放限制提示。演示页 PDF 保留静态画面。要让纸上也能读到问题或引语，由作者放入可见正文。单次讲演的停顿和选择没有唯一片长，首版不录制整作。

## 后续接入的条件

- **音频与讲稿**。音频组件也会上报时间，[现有触发器](../../../src/shared/contracts/interaction-v1/types.ts#L76)支持声音结束，尚无音频到点规则。需要旁白带图时，再让它复用同一字幕显示与阈值处理，以旁白为该段时钟。[呈现脚本](../../../src/shared/html/presentationScriptPages.ts#L122)的讲者说明与 [PPTX 备注](../../../src/renderer/project/pptxImport.ts#L129)留在各自来源。作者选定要公开的句子并标时，再转字幕。讲者私记不自动随网页交付。
- **设计与分镜**。[加入当前设计](../../../src/renderer/workbench/studio/StudioStoryboard.tsx#L241)现在复制已保存画板的 PNG。待[设计来源更新](creative.md)可用，允许选中镜头刷新这一张画面，保留顺序、时长、适配和字幕。来源断开仍可用上次画面。画板图层留在设计稿，[分镜 ZIP](../../../src/renderer/workbench/studio/storyboard.ts#L80)保留镜头与素材，[WebM](../../../src/renderer/workbench/studio/storyboardMedia.ts#L177)实时合成画面、逐镜字幕和未静音的视频原声。已画进成片的文字无法关掉。要在 GLX 切换字幕，后续可从分镜另出无字幕画面和按[镜头顺序](../../../src/renderer/workbench/studio/storyboard.ts#L55)计算的字幕，按成片核对时间，避免叠字。刷新源画面后由作者重新导出成片。

## 怎么验收首版

用上例改一句、保存重开，确认入出点、文字与规则仍可改。将导出的单 HTML 移到没有原文件的目录，断网实播。确认字幕出现时只停一次，等待后点继续能原位接上，回拖越过再停一次，关字幕后提问仍生效，切页无旧声。若只有[模拟时间事件的单测](../../../tests/unit/componentInteractionExperience.test.ts#L143)通过，实际媒体解码、字幕可读性和离线操作仍待验证。
