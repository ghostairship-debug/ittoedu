# 局改差异编辑修复

2026-11-08，Asia/Shanghai。产品源提交 `0063c9835bf4`，buildId `2026-11-07T21-46-39-602Z-0063c9835bf4`。已完成修复、针对验证和产品内真实模型对照；未push、发布或重装。

本次修复工具合同发现与失败接力：明确小改文字／JSON使用已有 `edits`，省略intent即可；old只需唯一的短片段，未变字段及身份由软件保留。旧调用的 `intent:"edits"` 仍准确拒绝，但回执新增 `repair.inputChanges:{intent:"content"}`，要求保留原path／edits，仅修错误字段，不退回全文重写或重读。单项和内容批量共用该schema，Skill与生成目录同步。没有改writer、CAS、保存或互动语义，也未添加read回执策略。

## 原因与真实对照

原来32.380秒局改的具体损耗：先生成错误intent用了7.065秒，失败后又完整重写v3题目数据用了11.062秒；旧一次写入7.105秒。新版当时读取更少，仍被返工和重抄抵消。该原始失败继续保存在 `output/creation-architecture-20261108/ordinary-E7VJa2/`。

本轮将同一个真实人工修改快照 `ordinary-E7VJa2/humanCandidate.glx` 分别复制到新工作区／profile／会话，用同一句原局改提示运行产品内GPT OAuth **GPT-6 Luna High**，没有提示工具名称或强迫采用路径。两次都由UI发送，没有重跑首创。快照在新工作区是clean状态，不冒称重新完成一次live未保存人工编辑；此前未保存人工稿验证仍按其原范围保留。

| 指标 | 旧构建 ec0560e0 | 修复构建 0063c983 |
|---|---:|---:|
| 模型局改墙钟 | 22.060秒 | 19.137秒 |
| 请求／工具／失败工具 | 4／3／0 | 4／3／0 |
| 全部工具输入UTF-8 | 833字节 | 411字节 |
| 修改请求参数 | 732字节 | 238字节 |
| edits.old／new字符 | 134／142 | 12／20 |
| 模型生成修改请求阶段 | 7.207秒 | 4.665秒 |
| 输入／缓存输入／输出token | 110047／74752／764 | 110646／75520／596 |

旧构建这次已正确选择edits，没有重现错误intent，但复制整段success；修复后实际只传“因为各场所用电基数不同。”及其追加句，未抄选项ID或完整题目数据。总参数减少50.7%，该次模型墙钟减少2.923秒（13.3%）。总输入token略增，不能把参数减少等同token／费用全面减少。

两路都只有 `choice.data.success` 追加“先查漏，再节电。”；标题、位置、其他实例、选项与答案身份、定义和资源完整保持。模型没有自行保存；后验由真实UI单独保存，再以新PID离线冷开验证正误反馈。root核看修复后标题及零模型滚动反馈，原解释和追加句完整可见。反馈沿原首稿的可滚动容器显示，没有顺带重排。

这是每构建一次的匹配对照，模型和网络波动仍在；它证明本次采用了更短编辑，不能给出稳定速度或错误率承诺。原32.380秒运行继承了创作会话上下文，与本轮独立会话不同，只用于根因分析，不作为本次前后倍率基线。未知／失败运行未自动重发；实际共2次模型运行。

## 验证及保留失败

- `1794087836899-3afe7e38`：2文件11项PASS。真实Gateway→ContentApplyService→Session差异替换、人工位置保留、错误intent仅改字段后提交、不匹配／重复原文拒绝；单项／批量错误定位。
- `1794087937422-620d41a2`：main／electron／e2e完整类型PASS。
- `1794087875221-19074593`／`1794087898208-f71fc715`：目录生成／一致性PASS。
- `1794087967528-546e15ba`：产品source-launch构建PASS。
- `1794087810226-988150f7`：旧构建真实局改、UI保存、新PID离线冷开PASS。
- `1794088051055-32d0638c`：修复构建同条件真实局改、UI保存、新PID离线冷开PASS。
- `1794088115021-1938b8b2`：精确局改结果零模型滚动验证PASS，完整解释及追加句可见。

日志与结果在 `output/execution-checkpoints/<jobId>/`。早期失败未覆盖：`1794087736190-345367a4` 的测试fixture误用占位apply；`1794087810376-83e3049a` 的fixture用旧revision造成拒绝；`1794087898182-764872b7` 的新增测试JsonValue类型错误；`1794088032790-9b7ac1c1` 的启动参数读取错文件，在模型提交前失败。它们均修正具体fixture／配置，不把失败改写为PASS，不代表产品出现相应数据损坏。

独立窄审由completion_audit完成，未发现必须修项；确认错误结果投影保留inputChanges、批量定位不丢、真实校验仍在。见 [independent-review.json](independent-review.json)。未机械重跑首创、终版或旧全载体矩阵。

## 证据与交付

- [可复算对照](comparison.json)、[计量脚本](measure-comparison.cjs)、[构建身份](build-info-fixed.json)。
- [旧构建原始证据](../local-edit-efficiency-20261108/baseline-uV6hUb/evidence.json)。
- [修复构建原始证据](../local-edit-efficiency-20261108/fixed-PetIGs/evidence.json)、[修复后GLX](../local-edit-efficiency-20261108/fixed-PetIGs/workspace/校园节电观察.glx)。
- [标题冷开截图](../local-edit-efficiency-20261108/fixed-PetIGs/cold-human-title.png)、[滚动后完整反馈](../creation-architecture-20261108/retained-0ffTIj/retained-answer.png)。

本次授权修复已收口，无待用户决定项。G05／G15的总体效果条件继续partial；自动布局真实采用和稳定效率并未由本轮证明，不追加没有具体假设的新模型调用。
