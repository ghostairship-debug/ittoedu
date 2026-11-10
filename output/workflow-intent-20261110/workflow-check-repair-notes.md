# 失败检查显式替代：可合并候选

## 范围与输入

只支持 schemaVersion 2 已确认失败的工具检查；保留 schema1 原有阶段语义。普通入口：

```json
{"action":"revise","revision":1,"reason":"修正检查API","repairs":[{"task":"原业务任务名","check":{"name":"programmatic.execute","input":{"code":"return await tools.call('file.read',{path:'result.txt'});"}}}]}
```

高级 `repairs:[{node,call}]` 由 describe graph 按需发现。普通模型投影只展示 task/check；start/revise 相同 plan 合同折为同一个 $defs 引用，运行时 Zod、完整高级合同与权限保持原有语义。

## 真实失败与恢复边界

原问题是检查在 Chromium 环境调用 require 失败；已经执行的 worker 不允许改写，旧失败节点会继续阻断 LangGraph。补丁由软件生成新节点身份，继承原成功依赖，只重定向 pending 节点的 needs、when、$ref、$artifact；原 failed 定义、状态、callId 和工具回执均保留。

唯一新增持久事实是既有 WorkflowState 内的 replacements 指向关系，无结果副本、权限字段或第二 journal。完成、状态投影、LangGraph 和冷恢复共同读取该关系。替代节点必须实际 succeeded；failed、pending、skipped 均不能清除旧失败义务。

安全证明针对**原失败**：直接工具须属于现有独立只读白名单；programmatic 须有可信原父回执，子清单与同 run 的 :ptc: 原 journal 一致，全部子调用为已结算只读或被 owner 证明未发起，不能有 unknown。新 programmatic 是显式新操作，仍沿原授权执行工具；没有静态证明新脚本不写的 guard，也不作此承诺。新程序一旦实际写入后失败，下一次 repairs 将拒绝。

worker、save/apply/write、已开始作业、含 invoked 非只读子调用的程序及 unknown 不在本轮恢复范围。可明确安排后续新工作，但旧失败不会自动消除。revision、steering、Stop 在异步能力验证之后再次核对；全局 unknown 先阻断。没有把父另一次成功检查冒充原失败节点成功。

## 补丁与验证

- workflow-check-repair.patch：主体与定向测试；workflow-check-repair-integration.patch：ExecutionEngine / workflowExecution 精确集成 hunk。
- execution-checkpoint taskId：creative-check-repair-isolated-20261110；最终 job：1794290336862-9658d048，7 文件 **68/68 passed**。
- 真正的 Engine、Chromium programmatic、NativeTaskRunner、Job/Artifact owners；只有 provider 用确定性脚本。两 worker 真实写出文件并各保存一次。require 失败后按业务名修成 tools.call 读检查，旧失败/原 callId 不变，新图与 run completed。
- 同一 carrier 核验含 write 拒绝、unknown 拒绝、旧 revision 后纠正、Stop 拒绝、修复后的越权读仍被原授权拒绝。
- 三个独立进程窗口：关系接受后、成功回执落盘而图 checkpoint 未落盘、原调用结果未知；冷恢复不重复成功或未知调用。
- 存量图/工具/普通 plan/原生交接/LangGraph 测试共同通过。结果 workflow-check-repair-test-result.json：code 0、mainUnchanged true；隔离快照包含 root 已合并的 handoff 三包。

初次 fs.cpSync 原生退出未进入测试；第二轮 64/66，修复 Electron 测试夹具缺失 window-all-closed 和一个过窄错误文本断言后，第三轮全绿。原日志均保留。这些确定性验证不改写原 adaptive/GLX 模型实验的 partial/failed 证据。

## Published 两项历史红：只读语义复核

复核对象是 tests/integration/publishedViewActions20261017.test.ts 的 unknown 参数例与 Stop/capture 例。原失败日志和断言保留；未追加测试，也未调整作者数据。

1. **unknown 后的新动作不是这次原输入的重放。** fixture 第2轮实际输入为 view.input({handle:观察到的 Power 滑块句柄,value:"40"})，frames.act 对 range 执行 inputs++、slider="40" 后抛 Lost action response；所以原 receipt 为 view-action-outcome-unknown。第3轮重新观察，第4轮发起的是 view.click({handle:新观察返回的 Increment 按钮句柄})，增加另一个 clicks 计数。原输入次数断言 inputs=1 已通过，红在 clicks 预期0、实际1。这两个控件、动作名与参数均不同。Engine 原 callId 为 <第2轮 requestId>:0，新 callId 为 <第4轮 requestId>:0；provider IDs 分别是 call-<各自 requestId>；Gateway 将各自 {runId,callId} 摘要成独立 tool:<digest> operationId。fixture finally 清理临时 run，已保存日志未含具体随机 UUID，不补造数值。当前同一无 scope 操作比较是 canonical tool name + 实际参数；它不全局冻结不同动作。旧断言把同 effect 家族的无关动作也要求拒绝，范围较现合同更宽。原 unknown 回执并没有被该新 click 改成成功。

   依据：ExecutionEngine.sameScopelessOperation / refreshUnresolvedEffects / unresolved-prior-tool；ToolRegistration.registeredEffectNames；ViewActionTools targets 返回空数组；DocumentToolGateway.operationIdentity。既有 g20ExecutionNaturalCompletion.test.ts 的 “blocks only the same scopeless unknown operation while a distinct computation can proceed” 明确要求独立工作继续、原 unknown 留 partial。20261020-creation-boundary-repair/CAPABILITY_HANDOFF.md 的“动作与继续”也明确安全读和无关工作可继续、同范围依赖受保护。这里可以判为旧断言范围不匹配，不能判为已证同一 unknown 操作重放。

2. **Stop 例已经有应用 ACK，不能再降格 unknown。** 该例是直接 HtmlActionService.clickPublished("pending",{operationId:"once",handle:Increment句柄})。frames.act 先 clicks++ 并返回 {applied:true}；随后 frames.capture 才挂起，测试等 capture entered 后发 Stop。HtmlActionService.action 已将 facts.application 设为 applied、observation 设为 failed；actionFailure 因而返回 view-action-observation-failed 并保留原 actionReceipt。这是“已应用但取证未完成”，不是动作是否发生未知。只有一个 operationId once、一次 click，没有另一个调用或重发。stopRun 撤销 run lifetime 并 retire session，后续 observe 仍拒绝。旧期望 view-action-outcome-unknown 与已批准的 ACK 不倒退语义冲突。

   依据：20261020-creation-boundary-repair/EXECUTION_PLAN.md §5.1 明确“事实一经确认不因截图失败而倒退”；IMPLEMENTATION_RESULT.md 的 B 动作/取消/结算记录已落实该分离。生产 HtmlActionService.action/actionFailure、ViewActionTools 描述及 Gateway.error 都保留应用、目标和观察事实。该红不证明 Stop 后继续派发或动作重复。

**精确未验证边界。** observeCurrent 每次生成新的 UUID handle；目前无 scope 比较使用原 name/input，action owner 的缓存与 usedActionIds 以 operationId 为键。本次没有复现“同一控件、同一语义动作换新 handle 和新 callId”的行为，不能把它报成已证回放缺陷，也不能用上面两个历史用例为该更强边界作保证。它作为尚未验证的单独边界保留，不扩展本轮为 UI 语义去重。

**对本轮恢复补丁的影响。** repairs 的证明只涉及原 Workflow 操作：含 view.click/input 子调用的旧 programmatic 不是独立只读，直接拒绝；原 unknown 还会被 Engine 全局未知检查提前阻断。原节点/原 callId 的保留和三种跨进程恢复已另有本轮确定性证据。上述旧红没有给本轮 failed-check 修复引入必须改生产逻辑的反例；原 adaptive 与 GLX 模型实验的 partial/failed 仍不改判。
