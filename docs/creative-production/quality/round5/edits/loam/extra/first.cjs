module.exports=async({ref,call,inspect})=>{
  await inspect();
  await call('object.compose',{
    target:await ref('title'),
    text:'灯熄以后',
    style:{color:'#123642',fontWeight:'800',letterSpacing:'0.08em',textShadow:'0 3px 0 rgba(255,248,226,.95), 0 8px 22px rgba(21,56,66,.16)'},
    add:[{kind:'art',relation:'behind',padding:28,html:'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="190" viewBox="0 0 760 190"><defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#f5f0db"/><stop offset="1" stop-color="#e7e0c8"/></linearGradient></defs><path d="M28 14H732V176H28Z" fill="url(#g)" stroke="#889d87" stroke-width="1.5"/><path d="M48 36H712M48 154H712" stroke="#b7c2a8" stroke-width="1" opacity=".75"/><path d="M74 95c10-33 23-45 39-42 15 3 18 23 7 39-9 13-25 18-35 31 1-19 10-32 24-43 13-11 26-15 39-12-7 8-14 17-18 29-6 18-20 30-41 36M88 80c-5-15-15-23-28-26M137 81c7-13 17-21 29-24" fill="none" stroke="#718f89" stroke-width="1.5"/><circle cx="112" cy="95" r="2.4" fill="#b97a52"/><path d="M648 98c10-32 22-44 37-41 14 3 18 21 8 36-8 12-22 17-32 29 1-18 9-29 22-40 12-10 24-14 36-11-7 8-13 16-17 27-6 17-19 29-38 35M660 82c-5-14-14-21-26-24M706 82c6-12 15-19 26-22" fill="none" stroke="#718f89" stroke-width="1.4"/><circle cx="682" cy="97" r="2.2" fill="#b97a52"/><path d="M375 8v18M366 17h18" stroke="#b97a52" stroke-width="1.2"/><circle cx="375" cy="17" r="3" fill="#b97a52"/></svg>'}]
  });
  await call('object.update',{target:await ref('观察任务'),properties:{style:{color:'#163b45',fontWeight:'700',fontSize:'21px',letterSpacing:'0.02em',background:'rgba(246,242,224,.9)',padding:'10px 18px',border:'1px solid #9aaa8c',boxShadow:'0 3px 12px rgba(25,57,60,.08)'},frame:{x:345,y:416,width:590,height:52}}});
};

