使用同目录 brief.md 中的委托，交付一份你能力范围内最好的六页可编辑原生 PowerPoint。只有一套成稿，不做多版本择优。把时间花在真正影响作品的地方，目标用时 15 分钟以内，超时仍保留成果。没有外部代修。除本目录、已列工具与指定参考外不要读其他目录、项目背景或记忆。禁止联网、外部模型、子代理、图片生成、现成题图搜索。可用本机已有字体和本地程序，图形由你设计。请只在自己的目录内写，保留实际源文件与所有阶段结果。作品中不要写作者工具名、代号、实验说明或自评。

首次完整稿写 first.pptx，不覆盖。用下方命令看首稿 PowerPoint 16.0 实际印样（先看 contact.png，按需要看单页和 native.json 的备注/读数/文本边界）。据实决定是否做一次精修，可局改或基于同稿源重新写出。最后保存 final.pptx，若完全满意请用 Node fs.readFileSync + fs.writeFileSync 创建 final.pptx，以保留真实终稿写盘时间。不要手动改时间。若为程序、参数、打印或文件打不开的故障，可直接排障。无需另出题或额外交叉评审，最终验收由外部统一做。目标目录为本说明所在目录。每次 shell 从仓库根重新 Set-Location 到本目录后运行。

```powershell
& ../../engine/render.ps1 -FilePath "$PWD/first.pptx" -Out "$PWD/view"
```

最终在回复里说明成稿路径、做过哪些实质修订、任何未达到项或工具失败。

本组使用果铃工作台。请读项目 .agents/skills/office-content/SKILL.md 与 .agents/skills/office-content/references/pptx.md，其他许可参考仅限 creative-reference 下的素材和说明。可用本地脚本自由计算、编写 SVG 插画、生成参数。PPTX 的写入通过下列果铃正式服务，本地命令只转发参数。用工作台原生图形、文字、图表、备注等能力自由设计。

在当前目录写 deck.json，内容直接为 office.create 的 content（顶层 format:"pptx", design、chartText、slides 等，不再包一层 content）。每页至少给 title，自由画面可空字符串。调用示例如下。

```powershell
node --import tsx ../../engine/guoling.ts create first.pptx deck.json
```

回执在 first.receipt.json，印样两组共用 PowerPoint。稿中涉及 sketchFrom 请传项目库实际绝对路径（用 / 也可）。需要精修时可写改过的源 JSON 再 create final.pptx，或先 Copy-Item first.pptx final.pptx 然后运行 node --import tsx ../../engine/guoling.ts edit final.pptx edits.json，后者传 office.edit 的 content（format:"pptx",edits:[…]，自动读取实际目标）。可选 node --import tsx ../../engine/guoling.ts inspect first.pptx。
