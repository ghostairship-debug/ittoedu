# 第五轮回滚与第六轮隔离记录

2026-12-14。主工作区 `D:/果铃工作台`，原分支 `main`，提交 `e2e65ee50`。第五轮改动处于未提交状态，和更早的工作共享同一目录。依据开工前源码快照和各文件的实际增量逐项回退。没有按整个目录或分支覆盖，没有清理未跟踪目录，没有动暂存区。

## 主工作区留下什么

- [第五轮研究归档](file:///D:/果铃工作台/docs/creative-production/quality/round5/README.md)保留原始委托、预登记、作者输出、失分稿、耗时与 Token、盲评、播放和工程文件。正文、实现记录和材质实验入口注明版本已撤回。原先放在常用参考入口的设计文章已随研究归档。
- [回滚路径清单](file:///D:/果铃工作台/output/q17/rollback/files.json)列出 35 项还原和 8 项从活动路径移出。实验时的文件见 [experiment](file:///D:/果铃工作台/output/q17/rollback/experiment)，恢复后的对应文件见 [restored](file:///D:/果铃工作台/output/q17/rollback/restored)，小文件的[对照差异](file:///D:/果铃工作台/output/q17/rollback/source-review.diff)方便人工复核。两处目录及原始运行记录均为本地材料。回滚脚本记录当时状态，不适合再次运行。
- [开工清单](file:///D:/果铃工作台/output/q17/before.status)和收尾的 `git status --short` 都是 195 项，路径和状态一致。这个对照只能证明文件状态集合。另以第五轮开工前的 [src 副本](file:///D:/果铃工作台/output/q17/base/src)核对，`git diff --no-index --stat output/q17/base/src src` 返回 0。共用 Skill 和能力资源与开工时打包内容一致。三份原来未跟踪的共用测试和参考索引缺独立原文，按可识别的第五轮增量撤回并独立复查，不能证明逐字相同。未发现其他会话改动被覆盖。

## 验证范围

[能力清单](file:///D:/果铃工作台/output/q17/rollback/check.log)检查通过。[四个相关测试文件](file:///D:/果铃工作台/output/q17/rollback/tests.log)共 24 项通过。仓库[全局目标审计](file:///D:/果铃工作台/output/q17/rollback/goal-audit.log)仍报告 `G09.professional-canvas` 对应的 `PptxFileEditor.tsx` 与既有证据版本不一致。该文件不在回滚清单内，和第五轮开工时一致。未重新验收该项，也未更改既有 Office 验收记录。

## 新研发位置

隔离工作树位于 [creative-leverage-r6](file:///C:/Users/74755/.codex/worktrees/creative-leverage-r6/果铃工作台)，分支 `codex/creative-leverage-r6`。研究脚本、报告和证据只写在该工作树内。宿主实验基于前轮未提交能力的冻结副本，不能把 Git HEAD 单独视作同一版本。没有修改主工作区产品以接入新能力，未提交、合并或发布。见[第六轮结论](README.md)。
