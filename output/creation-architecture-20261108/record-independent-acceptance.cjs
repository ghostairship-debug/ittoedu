const fs=require('node:fs'),path=require('node:path');
const base=path.resolve('output/creation-architecture-20261108');
const read=name=>JSON.parse(fs.readFileSync(path.join(base,name,'evidence.json'),'utf8'));
const old=read('ordinary-resume-Ghseb5'),fresh=read('ordinary-E7VJa2'),replay=read('ordinary-resume-uhYa2L'),final=read('final-resume-ConD4X');
const creation=(e,label,limits)=>({label,runId:e.phases.creation.runId,build:e.runtime.buildInfo,candidate:e.creationCandidate,
 candidateFormalAppearanceMs:e.creationCandidate.observedAt-e.phases.creation.startedAt,
 firstFunctionalConfirmationMs:e.creationMechanicalPassedAt-e.phases.creation.startedAt,
 exactFirstVisibleReadyTimeKnown:false,T1:{status:'qualified-version-with-bounded-observation-time',revision:e.creationCandidate.revision,
 formalCandidateAt:e.creationCandidate.observedAt,independentFunctionalConfirmationAt:e.creationMechanicalPassedAt,
 note:'正式候选出现不是截图就绪时点；没有将run.end冒作T1。两时点之间存在观察间隔，不能回填精确首次可见/就绪毫秒。'},
 naturalEndAt:e.phases.creation.terminalAt,lastNecessarySaveReceiptAt:e.phases.creation.lastWriteReceiptAt,
 candidateToNaturalEndMs:e.phases.creation.terminalAt-e.creationCandidate.observedAt,
 modelWallMs:e.phases.creation.modelWallMs,visualReview:{reviewer:'root',result:'basic-readable-and-usable',screenshots:e.screenshots.filter(x=>/^hot-page|^hot-answer/.test(x.name)).map(x=>x.path),limits},
 human:{startedAt:e.human.startedAt,completedAt:e.human.completedAt,combinedTitleAndMoveMs:e.human.completedAt-e.human.startedAt,
 title:e.human.text,frame:e.human.frame,noSaveBeforeAi:e.human.noSaveBeforeAi,preservedAfterAi:e.human.preservedAfterAi},
 local:{runId:e.phases.local.runId,modelWallMs:e.phases.local.modelWallMs,changes:e.localChanges,requestedSentence:'先查漏，再节电。'}});
const value={schemaVersion:1,reviewedAt:new Date().toISOString(),reviewer:'root',scope:'独立画面、真实UI、局改和计时解释；原始evidence不覆盖',
 ordinary:[creation(old,'原有c8构建基线',['建议正文存在字面\\n；保留首稿缺点。','两次验用定位/措辞断言过窄导致独立确认延后；不是模型重创或作品修复。']),creation({...fresh,human:replay.human,localChanges:replay.localChanges},'stage1新构建',['组件反馈允许滚动；首屏不保证显示全部长解释。','单样本，画面细节和正文长度不同，不能作同等精细质量的稳定倍率结论。'])],
 currentLocalCold:{evidence:path.join(base,'retained-mkz6LY/evidence.json'),modelRequests:0,passed:true,
 screenshot:path.join(base,'retained-mkz6LY/retained-answer.png'),observed:'新进程精确局改快照，点击真实按钮并滚动后完整显示原解释和新增句。'},
 preservedFailures:['ordinary-neJnr5/evidence.json','ordinary-resume-i0QRGU/evidence.json','ordinary-E7VJa2/evidence.json','final-a8QSL4/evidence.json','final-resume-WEIvFy/evidence.json','final-resume-frkIJu/evidence.json'],
 t1TailAttribution:'两路首个完整候选后仅有必要保存及最终回复；未见可选润色、全页观察或未要求导出。候选到保存、到自然结束分别记录，不能把整个尾部全记浪费。',
 final:{status:'accepted-for-specified-task',evidence:path.join(base,'final-resume-ConD4X/evidence.json'),runId:final.phases.creation.runId,
 build:final.runtime.buildInfo,revision:final.finalCandidate.revision,modelWallMs:final.phases.creation.modelWallMs,
 functionalHotConfirmationAt:final.creationMechanicalPassedAt,explicitSave:final.saved,saveMs:final.saved.at-final.saved.startedAt,
 coldRuntime:final.coldRuntime,coldInteraction:final.coldInteraction,offline:final.offline,offlineInteraction:final.offlineInteraction,
 mechanicalAcceptedAt:final.finalMechanicalAcceptedAt,successfulZeroModelReplayMs:final.finalMechanicalAcceptedAt-final.startedAt,
 totalWallFromInitialSubmissionMs:final.finalWallToMechanicalAcceptanceMs,
 timingLimit:'215083ms为模型阶段；696753ms端到端包含后验断言修复和审查间隔，不能记成模型耗时或假称首次就通过。成功零模型复验包含启动/保存/冷开/离线交互。精确首次T3只以本次完整后验确认建立，不回填到早先模型结束。',
 visualReview:{reviewer:'root',reviewedAt:new Date().toISOString(),result:'specified-final-content-visible-and-readable',
 screenshots:final.screenshots.map(x=>x.path),observation:'独立核看cold首页和答题反馈、offline首页和答题反馈；总量600/510/90/15%、表格、柱状图、建议与完整解释均可见。图表标题数据比较较泛化，不影响本任务。'},
 limits:['离线为私有Electron HTTP/HTTPS阻断和Chromium offline，未关闭宿主网卡。','离线pageerror监听在load后安装，不能声称捕获全部启动瞬间错误。','验收重复交互、body作用域和shadow hit定位失败均保留；恢复未重新调用模型或替换其HTML。']},
 productEffect:'创建请求下降但新版本总参数字节/几何字段增加、局改更慢；没有全面提速结论。'};
fs.writeFileSync(path.join(base,'independent-acceptance.json'),JSON.stringify(value,null,2)+'\n');
