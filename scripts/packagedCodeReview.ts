import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { extractFile } from '@electron/asar'
import type { ReleaseArtifactBoundaryFinding } from './releaseArtifactBoundary'

// Reviewed executable inputs only. Vendor files were checked against the
// package-lock integrity and their original npm archives, then inspected in
// context. Re-review changed files; never infer approval from an installed copy.
const reviewed: readonly [entry: string, rule: string, sha256: string, reason: string][] = [
  ['node_modules/@langchain/core/dist/load/index.cjs', 'credential.quoted-assignment',
    'f4d8152515e221d475372e979b30c8b250de7801fce811842769d86347ba2af6', '依赖的加载示例注释'],
  ['node_modules/@langchain/core/dist/load/index.js', 'credential.quoted-assignment',
    '14ac9d619b3fcffaa03152da4c6240258ad2af5fc1b1f44941f6d5db259e3085', '依赖的加载示例注释'],
  ['node_modules/@langchain/core/dist/utils/gateway.cjs', 'credential.quoted-assignment',
    '522f4e00ae895e15bc57217eaafeb558f0ab36b13a533f00084b88de782eb0d2', '网关配置的环境变量名称'],
  ['node_modules/@langchain/core/dist/utils/gateway.js', 'credential.quoted-assignment',
    '7bdf3d1c8f34e6887c33258c5bc28ed3bfcff2d622ade976ac69e8669df3805b', '网关配置的环境变量名称'],
  ['node_modules/@modelcontextprotocol/sdk/dist/cjs/client/auth-extensions.js', 'credential.quoted-assignment',
    '1cbf89fb27195f05860636c45a5a489cde7ce3c10e53aa202b709e41ffc1111b', '协议字段说明注释'],
  ['node_modules/@modelcontextprotocol/sdk/dist/esm/client/auth-extensions.js', 'credential.quoted-assignment',
    'dfbba8290dcd3aa7d69bb23eab6bf7424c2e2d0b4b6e14f11d941c3e61a1d4ef', '协议字段说明注释'],
  ['node_modules/@napi-rs/canvas-win32-x64-msvc/skia.win32-x64-msvc.node', 'personal-path.windows-user-profile',
    'f69cac8093b0a4914d41a01add30a08cb739ecc254ad1d124b1804384af16586', '上游 Windows 构建机的 Cargo 源码路径'],
  ['node_modules/css-select/dist/commonjs/pseudo-selectors/aliases.js', 'credential.quoted-assignment',
    'bc234725dda12a4468a746b41f6a94fa4d2f9d855b9be12c480734985c22f205', '密码输入框 CSS 选择器'],
  ['node_modules/css-select/dist/esm/pseudo-selectors/aliases.js', 'credential.quoted-assignment',
    '39aa78eadd9f9af532eefeb39763598efcf1b6e58aad34fd6559c13e9e04b050', '密码输入框 CSS 选择器'],
  ['node_modules/jose/dist/webapi/key/import.js', 'credential.private-key-block',
    'ab2f57a9db99e8d48451a8d0a8adf75379381f65b0e3e28ba6c02aa5bb3ee5fa', '密钥导入器识别 PEM 的字符串常量，不含私钥内容'],
  ['node_modules/langsmith/lib/client.js', 'credential.quoted-assignment',
    '80a65b34c6bdf3d60e988065da8ef5b5718425edff23dd5ed54a3b9faf3cc565', '客户端代码的占位值'],
  ['node_modules/langsmith/lib/client.mjs', 'credential.quoted-assignment',
    'ac2defb34cd04e929b954b0f07ce761c4c26639201da5accfa2de09898eabcdb', '客户端代码的占位值'],
  ['node_modules/langsmith/lib/sandbox/client.js', 'credential.quoted-assignment',
    '9fcf15aa43aa453fc3233426191bb2024d7e6a19e634acfc8d05712479e07698', '沙箱客户端示例注释'],
  ['node_modules/langsmith/lib/sandbox/client.mjs', 'credential.quoted-assignment',
    '3da1255f3ba52fd774fdb21519c7013d3eb35d616297ca45bcc913a1c3eef0f0', '沙箱客户端示例注释'],
  ['node_modules/playwright-core/lib/coreBundle.js', 'credential.quoted-assignment',
    'cd6730be1bbcff00771a0fc1390f200306d28428ce68e305420ca623cb39cdeb', '浏览器测试工具的占位值'],
  ['dist-electron/main/diagnosticLog.js', 'trace.diagnostic-log-file',
    'cbe204ed4fe0f15f8a5b6b40e7012c160f4d3f53fc1e4cd18d6428b6f17f799a', '程序生成诊断日志路径时引用的文件名'],
  ['dist-electron/main/workbench/execution/langGraphRuntime.js', 'credential.quoted-assignment',
    '84aab6fe60d1f6bc079e6a22400783dea57213a975cbb4c61ebd8a00f0818e57', 'LangSmith 公开数据客户端占位值和两个网关环境变量名'],
  ['dist-electron/main/workbench/execution/langGraphRuntime.js', 'credential.unquoted-assignment',
    '84aab6fe60d1f6bc079e6a22400783dea57213a975cbb4c61ebd8a00f0818e57', 'LangSmith 读取配置时的 trimConfigValue 与 profileApiKey 函数调用'],
  ['dist-electron/main/workbench/external/ResidentMcpSettings.js', 'credential.bearer-header',
    'be6078a68c98f4c74ed2749ec0478926fc40f5f1059161f62107b310451c9670', '协议迁移注释中的 bearer transport'],
]

/** Classify positive findings after the original whole-tree scan. This does
 * not apply to source projects, reader exports, archive names or links. */
export function reviewedCodeReference(finding: ReleaseArtifactBoundaryFinding, appAsar: string) {
  const archived = finding.artifact === appAsar && finding.location === 'entry-content'
  if (!archived && finding.location !== 'payload') return
  const entry = archived ? finding.entry
    : path.relative(appAsar + '.unpacked', finding.artifact).split(path.sep).join('/')
  const record = reviewed.find(([name, rule]) => name === entry && rule === finding.ruleId)
  if (!record) return
  const bytes = archived ? extractFile(appAsar, path.normalize(entry)) : readFileSync(finding.artifact)
  if (createHash('sha256').update(bytes).digest('hex') !== record[2]) return
  return { entry, ruleId: finding.ruleId, occurrences: finding.occurrences, sha256: record[2], reason: record[3] }
}
