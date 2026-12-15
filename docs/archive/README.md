# 历史资料与恢复

开发只在主目录进行。当前入口见[开发状态](../development-plan/CURRENT_STATUS.md)。2026 年 12 月 15 日清理后，历史代码、旧文档、实验与代表稿按原路径在本地 Git 查阅。

## 历史原文

| 需要的内容 | 本地 Git 位置 |
|---|---|
| 整合后的完整源码、创作案例、旧测试和研究文档 | 标签 `archive/integrated-20261215` |
| 合并开发树之前的主目录 | 标签 `archive/before-consolidation-20261215` |
| 附加工作树各自的最后状态，含单独保全的改动 | `refs/archive/20261215/worktrees/<名称>` |
| 原有开发分支及其提交 | `refs/archive/20261215/branches/<原分支名>` |
| 第六至八轮创作对照 | `refs/archive/20261215/worktrees/creative-leverage-r6` |
| 历史交付物、代表稿与独立实验样本 | `refs/archive/20261215/creative-deliveries`、`refs/archive/20261215/retired-worktree-samples` |
| 旧压缩包中独有的源码、课件、补丁和恢复索引 | `refs/archive/20261215/historical-sources` |
| 深蓝之下的历史样例包 | `refs/archive/20261215/reference-bundle` |
| 10 月 6 日保全的历史工作树 | `refs/archive/20261006-main-consolidation/` 下的引用 |

在项目根目录按需查看，以下命令不会切换分支或覆盖工作文件。

```powershell
git for-each-ref --format="%(refname) %(objectname:short)" refs/archive/20261215
git show archive/integrated-20261215:docs/development-plan/NEXT_EXECUTION.md
git -c core.quotepath=false ls-tree -r --name-only refs/archive/20261215/creative-deliveries
```

需要导出原件时，可对选中的引用和路径使用 `git archive`，输出到新位置。归档引用仅在本机，普通远端克隆不包含这些引用。已清理的临时构建、调试副本和旧运行日志没有全量归档。历史文档中的绝对路径、测试结果和授权只适用于记录当时。

## 本机恢复资料

存在未保存内容、未决写入或绑定不明的恢复记录及其关联文件沿用原位置，未提交用户配置。保留的 `docs/archive/local`、`output`、`scratch` 仍可能含此类记录。清理时区分运行日志与文档恢复数据，勿按目录年龄整批删除。
