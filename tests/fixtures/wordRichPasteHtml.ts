/** Concrete clipboard input shared by unit and actual Electron keyboard acceptance. */
export const wordRichPasteHtml = [
  '<h2 style="text-align:center;font-family:宋体;font-size:16pt;color:#147d91"><strong>粘贴标题</strong></h2>',
  '<p style="text-align:justify;margin-left:24px;margin-right:6pt;text-indent:12pt;margin-top:6pt;margin-bottom:12pt;line-height:150%;font-family:宋体;font-size:16pt;color:rgb(20,125,145)">复核 <span style="background-color:rgb(255,255,0)">高亮</span> <a href="https://example.com/annual-review?from=word">年度链接</a> <a href="javascript:alert(1)">安全文本</a></p>',
  '<ol><li>第一项 <b>粗体</b><ul><li>子项</li></ul></li><li><p style="margin-left:36pt;line-height:1.5">第二项</p></li></ol>',
  '<p>结束</p>',
].join('')
export const wordRichPasteTexts = ['粘贴标题', '复核 高亮 年度链接 安全文本', '第一项 粗体', '子项', '第二项', '结束']
export const wordRichPasteUrl = 'https://example.com/annual-review?from=word'
