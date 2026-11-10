import type { ContentApplyDiagnostic } from './types'

/** An explicit native request cannot be acknowledged as an opaque program. */
export class UnfulfilledNativeDeclarationError extends Error {
  readonly code = 'html-native-declaration-unfulfilled'
  readonly diagnostic: ContentApplyDiagnostic
  constructor(sourcePath: readonly number[], location?: { startLine: number; startCol: number }) {
    super('有效的 guoling-native 声明位于必须整体保留源码的 HTML 程序中，无法生成所请求的独立原生对象；本次输入未提交。请把局部脚本放入 iframe/srcdoc 程序岛，原生声明留在外层静态布局；或拆成既有 operations 分别采用。原内容与本次工具输入保留。')
    this.name = 'UnfulfilledNativeDeclarationError'
    this.diagnostic = { level: 'error', code: this.code, message: this.message, sourcePath, repairable: true,
      ...(location ? { line: location.startLine, column: location.startCol } : {}) }
  }
}
