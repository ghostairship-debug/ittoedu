# 创作环境

本轮是研究用适配器，命令调用真实的果铃文档服务。唯一作者工作目录为 output/q17/runs/flint。请在仓库根目录执行命令。只读此说明、同目录委托和自己的结果。不浏览仓库其他部分、其他会话、答案、网络或参考作品，不调用别的模型。禁止直接写入 GLX、修改适配器或更改渲染结果。无需向任何人确认。全部用 PowerShell 完整命令和本地 JS。

工程是 1280×720 白色背景单页。页面有原生标题（名 标题，id title，左上 290,230，宽高 700,170，字号112，加粗居中）和馆签（id stamp，左上 992,636，240×52，字号20），二者都可以改样式。演示时使用正常原生点击。内容和构图由你完成。

在自己目录写 first.cjs，格式
```js
module.exports=async({call,ref,inspect})=>{
 await call('text.replace',{target:await ref('title'),content:'你的新标题'})
}
```
然后执行
```powershell
$s=Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'; python -I $s run review node --import tsx output/q17/lab.cjs flint first
```
同一命令最后改成 tools object.update 等工具名可读详细说明及 schema（可多个名，长输出请自行筛选）。不必事先查工具。每次执行先恢复同一底稿，调用成功后自动保存 first.glx，独立渲染 first/page.png 与点击标题后的 first/after.png，请用 view_image 查看这两张实图，据此决定是否精修。允许在参数或程序错误时修复再跑。首稿成功后最多精修一次，另写 final.cjs（在 first.cjs 基础上修改），同命令最后用 final 替换 first。若首稿满意明确沿用即可，无需再跑。禁止多份择优。目标 15 分钟内。只交本题，不写额外报告。

ref('page')、ref('title')、ref('stamp') 或 ref(新对象的 label、name 或 id) 均异步取得最新句柄；每次操作前用 await ref 重新获取。await inspect() 返回当前页对象列表。工具均通过 await call(名,输入) 调用，失败会抛错。可用如下入口。

- object.update　{target:await ref('title'), properties:{appearance:{fontSize:96,color:'#0b1225',bold:true,letterSpacing:3},style:{textShadow:'2px 2px 0 #ff7755'}}}。style 支持 CSS 类属性，位置用 frame。原生文字通过 appearance 改色、字体、align、backgroundColor 等。
- object.insert　{target:await ref('page'),kind:'text',label:'注解',text:'内容',x:100,y:100,width:500,height:60,appearance:{fontSize:24,color:'#222222',align:'center',verticalAlign:'middle'}}。形状用 kind:'shape',shapeType:'rectangle',appearance:{fillColor:'#123456',borderWidth:0}。index:0 放最底层。after 只决定层序。
- 手动设置点击显现用 interaction.update　{target:await ref('page'),change:{kind:'reveal',rule:{enabled:true,conditions:[],trigger:{type:'node.click',nodeId:await ref('title')},actions:[{start:'after-previous',delayMs:0,action:{type:'node.enter',nodeId:await ref('注解'),durationMs:0,effect:'none',easing:'linear'}}]}}}。
- 自定义图案可用 SVG、CSS，或先插入独立的形状对象再 object.update 改其 properties.implementation 为 {kind:'source',language:'javascript',source:'export function mount({root}){root.innerHTML=...;return {update(){},dispose(){}}}'}。自编程序须能独立离线运行，不修改原生标题的实现。其他原生工具可以查实际定义。已有工作无需重复介绍。

- object.compose　{target:await ref('title'),appearance?,style?,add:[{kind,relation,name?,...}]}。保持原对象，add 各项是可独改且改框时跟随的原生同级。kind 用 text / shape / formula / table / chart / input，支持 text、appearance、width、height 等对应字段。relation 用 behind / front 按框外扩 padding，或 above / below / left / right（gap 为边距，上下默认等宽，align 可选）。自绘装饰用 {kind:'art',relation:'behind' 或 'front',padding?,html:'HTML 或 SVG 片段'}，按框铺满，鼠标穿透。新增原生项支持 style。点击时 reveal:true 显示，reveal:"until-click" 退场。支持与正文修改放在同一 batch。
- 如果要自由绘制整幅画，可以在 object.compose 的 add 里给 {kind:'art',relation:'canvas',html:完整的SVG或HTML}，自动整页置底且不截获点击。贴框的独立衬底仍用 behind。锚点及新增原生项可选 paint:{clip:'text' 或 'box',base:'CSS 色或渐变',tile:'透明 SVG 或其内部图元',size:[纹理宽,纹理高]}，base、tile 至少给一个。reveal 已建立原生规则，无须再手写。真实看稿会反馈可见文本的碰撞位置。也可完全自由实现。
- 按需借用设计方法。哪些部分能让人一眼看出这件事独有的形态？这种特征放大能否决定构图，缩小能否变成质感？留白留给什么，观众动手后哪一处改变了阅读？也可以用完全不同的方法。
