# GLX v2 回归场景

下表记录旧用例退役后，仍由现役入口验证的行为。测试中的模型与图片服务使用本地受控返回值。

| 范围 | 现役验证 | 退役范围与证据边界 |
| --- | --- | --- |
| T01 | boundCapabilitiesAndBasis、richBoundContent、projectFileInterleave、localMarkdownRecovery 检查选区、资料读取、版本冲突及原件保真 | 旧组件字段、Flow 标记、内部公式 ID 和表格转组件协议已移除。保留历史失败样本，读取其中的富文本作为工程原件输入。 |
| T02 | presentationStateLifecycle 在工程内添加、改变、撤销和重做放映状态，并冷开核对几何及程序 | 旧私有容器状态编辑命令退出。 |
| T03 | advancedVisibleDraft 通过真实 GlxSourceEditor 的 flush 提交未失焦 JS 与 JSON。currentDraftCopy 覆盖工作区复制与口令工程媒体。 | slideCompositionColdRecovery、storeVisibleDraftSave 对应已移除的 Canvas IME、组件开发者面板及旧 Store。当前测试没有验证系统输入法未提交预编辑串的冷恢复。 |
| T04 | residentSessionContinuity、cancelledCloseContinuation 验证多客户端与多文件生命周期 | 旧对象属性更新改用当前原件工具。 |
| T07 | brokenImageRepair、currentSourceInputs 检查坏图保留与块替换、目录长路径、电话和相对链接 | 旧内存组件编译器与 Flow 数据格式退出。 |
| T08 | exportLiveness 以受控自检验证取消及手改后迟到的读者网页不会发布 | 旧渲染端生产者、心跳时限和 measurementRecovery 的组件测量线程已移除。原件保真另见 T01、T03、T07。 |
| T09 | compositeImageContinuation 用真实图片结果服务验证过期位置被拒后复用同一成品插图。imageLostAckReadonlyLookup 验证回执丢失后只读查询。 | 旧原生图表转换与模型私有插图协议已移除。 |
| T10 | terminalJobFinish、taskFinishRecovery、executionRecordingProgress 使用现役文件工具，覆盖明确保存、失败计算、未知写入、已提交正文与停止后的事件记录。historyResourceOwnership 验证资源隔离、恢复和重做。 | 旧模型显式结束命令、组件内存布局断言与 creationChainHarness 依赖的旧端到端脚本退出。旧图片插入场景转到 T09。停止用例验证事件可刷盘后的终态。 |
