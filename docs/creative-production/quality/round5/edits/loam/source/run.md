# 在现有海报副本上做一次独立改稿

只读同目录 brief.md、当前实图 page.png 和 after.png、外题材参考 reference.png，以及本说明和自己的运行结果。请以原始委托为准，保留当前整体构图与已有原生标题、衬底、馆签、注解的身份，提升题意表达、艺术品质和可读性。可自绘，可借《褶皱》的局部纹样，也可不用。相同素材不等于相同的表达。不要整页重做。只执行一次有效改稿，不多稿择优，不联网，不看其他会话。不要写额外报告。必须使用下列方式编辑。
工作目录 output/q17/runs/loam，在此写 first.cjs（UTF-8）。脚本框架如下。
```js
module.exports=async({ref,call,inspect})=>{
 // 目标句柄 await ref('title') 和 await ref('stamp') 对应标题及馆签。其余名称可用 标题衬底、前景装饰、点击提示、观察任务、整页背景。每次使用前重新 ref。await inspect() 可看当前组件位置。
 // await call('工具名',{target:await ref('title'),...})
}
```
从仓库根目录用 PowerShell 执行
```powershell
$s=Join-Path $env:LOCALAPPDATA 'AI-Scratch\ai_scratch.py'
python -I $s run review node --import tsx output/q17/revision.cjs loam first
```
成功后看 first/page.png 和 first/after.png。改字 text.replace 用 {target,content}。改整对象 object.update 用 {target,properties:{appearance,style,frame}}，字段按需给，style 为 CSS，frame 仅在必要时用 x,y,width,height，移动跟随项会解除其关联。可用原生 object.compose {target,appearance?,style?,add?}，自绘独立装饰 add:[{kind:'art',relation:'behind' 或 'front',html:SVG,padding:外扩量}]。已有揭示关系无需重建。参考图中地层区域为独立对象，可用 await ref('纹样') 取得只读句柄，用 await call('read',{target,detail:'object'}) 读取，按需用其样式；可用最后命令中 tools object.update 等替换 first 查看完整定义。
当前软件可将正文同时写在 object.compose 的 text，原生锚点及成员可用 paint:{base:CSS色或渐变,tile:透明SVG,size:[宽,高],clip:'text'或'box'}。如采用现成纹样，在 object.update 的 properties 给 appearanceFrom:{target:await ref('纹样'),fields:['paint']}，自动适配字形，显式样式仍可覆盖。
