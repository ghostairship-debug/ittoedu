module.exports=async({call,ref,inspect})=>{
 const page=await ref('page');
 const title=await ref('title');
 const stamp=await ref('stamp');
 await call('text.replace',{target:title,content:'灯熄以后'});
 await call('object.update',{target:title,properties:{appearance:{fontSize:112,color:'#f3edcf',bold:true,align:'center',letterSpacing:5},style:{textShadow:'0 5px 0 #25334a, 0 0 18px #f3a84b'}}});
 await call('object.update',{target:stamp,properties:{appearance:{fontSize:18,color:'#d7e3d8',backgroundColor:'#172c39',bold:true}}});
 await call('object.insert',{target:page,kind:'shape',shapeType:'rectangle',label:'暮蓝标题衬底',x:250,y:205,width:780,height:220,appearance:{fillColor:'#132c3b',borderWidth:2,borderColor:'#e5a65b'},index:0});
 await call('object.insert',{target:page,kind:'text',label:'夜蛾鳞粉光环',text:'✦  ·  ︵  ·  ✦',x:310,y:195,width:660,height:55,appearance:{fontSize:30,color:'#f3a84b',align:'center',verticalAlign:'middle'}});
 await call('object.insert',{target:page,kind:'text',label:'点击提示',text:'点一下标题，开始夜蛾观察',x:365,y:450,width:550,height:46,appearance:{fontSize:23,color:'#263b48',align:'center',verticalAlign:'middle'}});
 await call('object.insert',{target:page,kind:'text',label:'观察任务',text:'先关掉手电，再看白布上停了几只蛾。',x:290,y:407,width:700,height:48,appearance:{fontSize:24,color:'#fff5db',align:'center',verticalAlign:'middle',backgroundColor:'#263b48'}});
 await call('interaction.update',{target:await ref('page'),change:{kind:'reveal',rule:{enabled:true,conditions:[],trigger:{type:'node.click',nodeId:await ref('title')},actions:[{start:'after-previous',delayMs:0,action:{type:'node.enter',nodeId:await ref('观察任务'),durationMs:0,effect:'none',easing:'linear'}}]}}});
}


