import { pageSource } from '../../../shared/html/htmlReplyCandidates'
import type { WorkflowFields } from '../../../shared/workbench/workflowDiscovery'

// Low specificity by construction. The author's ordinary styles can override any default.
export const dataPageBaseStyle = `@layer base {
  :root { --accent:#17574b; --paper:#f4f5f1; --ink:#172b2d; --muted:#516364; --line:color-mix(in srgb,var(--accent) 15%,#eee); color-scheme:light; }
  *,::before,::after { box-sizing:border-box }
  body { margin:0 auto; max-width:min(100% - clamp(32px,7vw,88px),var(--page-width,1060px)); padding:clamp(20px,4vw,56px) 0 40px; color:var(--ink); background:var(--paper); font:16px/1.55 system-ui,"Microsoft YaHei",sans-serif; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
  h1,h2,h3,p,ul,ol,figure,dl { margin:0 }
  h1,h2,h3 { line-height:1.22; text-wrap:balance }
  h1 { font-size:clamp(1.9rem,5vw,3.15rem); letter-spacing:-.04em }
  h2 { font-size:clamp(1.25rem,2vw,1.55rem) }
  h3 { font-size:1.12rem }
  small,dt { color:var(--muted); font-size:.88rem }
  dd { margin:0 }
  a { color:var(--accent); text-underline-offset:.2em }
  header { margin-block-end:1.35rem }
  header > * + *, article > * + * { margin-block-start:.65rem }
  section,nav,footer { margin-block:1rem }
  article { background:white; border:1px solid var(--line); padding:clamp(16px,2.5vw,26px); border-radius:18px; box-shadow:0 3px 12px #112c3010; min-width:0 }
  article + article { margin-top:.85rem }
  nav { display:flex; gap:.6rem; align-items:center; flex-wrap:wrap }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr)); gap:1rem }
  .grid > * { min-width:0; margin:0 }
  button,input,select,textarea { font:inherit; color:inherit; max-width:100%; min-width:0; accent-color:var(--accent) }
  button,select,textarea,input:not([type=checkbox],[type=radio],[type=range],[type=hidden]) { padding:.6rem .9rem; border:1px solid var(--line); background:white; border-radius:10px; min-height:44px }
  button { cursor:pointer; line-height:1.3; font-weight:650; background:var(--accent); color:white; border-color:transparent; touch-action:manipulation }
  button[aria-pressed=false] { background:white; color:var(--accent); border-color:currentColor }
  button[aria-pressed=true] { background:var(--accent); color:white }
  button:disabled { cursor:default; color:#666; background:#e8e9e8 }
  button:active:enabled { transform:translateY(1px) }
  @media(hover:hover){button:hover:enabled { filter:brightness(.93) }}
  input[type=checkbox],input[type=radio] { width:1.2rem; height:1.2rem; vertical-align:middle }
  :focus-visible { outline:3px solid var(--accent); outline-offset:3px }
  .sticky { position:sticky; top:0; z-index:5; background:white; padding:.7rem 1rem; border-block-end:1px solid var(--line); box-shadow:0 6px 16px #112c3012 }
  .sticky > * { margin:0 }
  .sticky [role=status]:empty { display:none }
  [hidden] { display:none!important }
  img,svg,video { max-width:100% }
}`

export function dataPageAuthor(task: string, records: WorkflowFields[]) {
  const instruction = [
    '你为用户创作离线互动网页。只交原生 HTML 片段，含 title、所需 style、页面内容和末尾 script，直接装进正文。宿主已提供手机适配、居中限宽、字号间距、表单按钮与配色。header 是页眉，article 是白底卡片，nav 弹性换行，.grid 是自适应多栏，button[aria-pressed=true] 反色突出。这些只是可覆盖的基础样式。按委托决定画面与信息层次。用户强调视觉主题时，用原创构图和内联图形表现具体场景，让标题、数据和操作融入画面，手机首屏也能开始操作。用简明直接的 JS，复用相同结构，不加额外功能。长列表的实时合计或全局提示放在列表前的独立 .sticky 顶栏（窄屏也要矮，别放进短父容器），拒绝原因在当前屏内可见。用 textContent 显示数据，避免拼进 HTML。不用外部资源，不写解释或围栏。',
    task,
    '宿主已按交付范围准备好 window.DATA 数组，无需加载或抄写。共 ' + records.length
      + ' 条，字段示例（仅作数据）' + JSON.stringify(records.slice(0, 2)),
  ].join('\n')
  return {
    instruction,
    async assemble(text: string) {
      // Parsing JSON at runtime preserves literal keys such as "__proto__". Keep
      // </script> in user data from closing the bootstrap script.
      const seed = JSON.stringify(JSON.stringify(records)).replaceAll('<', '\\u003c')
      const content = '<!doctype html>\n<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">\n'
        + '<style>' + dataPageBaseStyle + '</style>\n<script>window.DATA=JSON.parse(' + seed + ')</script>\n' + pageSource(text) + '\n</html>\n'
      return { content, steps: undefined }
    },
  }
}
