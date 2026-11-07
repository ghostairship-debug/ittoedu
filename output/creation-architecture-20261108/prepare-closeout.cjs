const fs = require('node:fs');
const path = require('node:path');
const base = 'output/creation-architecture-20261108';
const checkpoint = JSON.parse(fs.readFileSync('docs/development-plan/EXECUTION_CHECKPOINT.json', 'utf8'));
const folder = path.join(base, 'closeout-tasks');
fs.mkdirSync(folder, { recursive: true });
const ids = new Set(Object.values(checkpoint.runs).filter(run => Number(run.jobId.split('-')[0]) >= 1794083000000).map(run => run.taskId));
ids.add('CREATION-ARCHITECTURE-20261108');
for (const id of ids) {
  const item = checkpoint.tasks[id];
  const originalRuns = Object.values(checkpoint.runs).filter(run => run.taskId === id);
  const references = originalRuns.filter(run => fs.existsSync(run.statusFile)).map(run => run.statusFile);
  const environmentOnly = id === 'CREATION-ARCHITECTURE-MAIN-REGRESSION';
  const patch = {
    id, status: environmentOnly ? 'blocked' : 'verified',
    ...(item.goalRefs?.length ? { goalRefs: item.goalRefs } : { supportOnly: true }),
    changes: [...(item.changes ?? []), environmentOnly
      ? '37项通过；1项因缺Chromium headless shell未运行，保留failed原结果。当前指定冷开/离线属性另由Electron实测证明，不将原测试改为通过。'
      : '本任务限定范围已收口，原failed/skip日志及恢复边界保留；verified表示任务结算，不覆盖原命令结果。产品全目标仍有partial。'],
    evidence: [...new Set([...(item.evidence ?? []), ...references, `${base}/FINAL_REPORT.md`, `${base}/acceptance-matrix-review.json`, `${base}/independent-acceptance.json`])],
    blockers: environmentOnly ? ['旧浏览器测试缺Playwright Chromium headless shell；本轮未安装。非当前真实Electron验收阻断。'] : [],
    nextAction: environmentOnly
      ? '保留环境未验；仅后续对应浏览器任务确需此条件时处理，不自动安装或重跑。'
      : '无待执行模型/UI命令。按最终报告保留未验与效果边界；出现新任务、实际失败或有信息增益对照时再续接。',
  };
  if (id === 'CREATION-ARCHITECTURE-20261108') {
    patch.changes.push('产品源ec0560e0f718；指定首版/真实UI/局改/终版保存冷开离线通过，独审requiredRemaining为空。精确首次T1未观测、稳定效率未证明，G15及原未完目标不改achieved。');
    patch.modifiedFiles = ['src/core/tools/DocumentToolGateway.ts', 'src/core/tools/ToolCatalog.ts', 'src/core/tools/componentCommandAuthority.ts', 'tests/e2e/creationArchitecture20261108.spec.ts', 'docs/development-plan/CURRENT_STATUS.md', 'docs/development-plan/NEXT_EXECUTION.md'];
  }
  fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify(patch, null, 2) + '\n');
}
console.log(JSON.stringify({ patchCount: ids.size, folder }));
