module.exports=async({ref,call,inspect})=>{
  const title=await ref('title');
  await call('text.replace',{target:title,content:'灯熄以后'});
  await call('object.update',{target:await ref('title'),properties:{style:{color:'#123746',letterSpacing:'0.08em',textShadow:'0 2px 0 rgba(255,255,255,.68), 0 5px 14px rgba(18,55,70,.16)'}}});
  await call('object.compose',{target:await ref('标题衬底'),style:{background:'linear-gradient(180deg, rgba(245,239,219,.97), rgba(230,225,203,.95))',border:'1px solid rgba(104,137,128,.72)',boxShadow:'0 14px 36px rgba(28,57,58,.08), inset 0 1px 0 rgba(255,255,255,.8)'},add:[{kind:'art',relation:'behind',padding:30,html:`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 260" fill="none"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#728f83" stop-opacity=".72"/><stop offset="1" stop-color="#b2aa7b" stop-opacity=".2"/></linearGradient></defs><g stroke="url(#g)" stroke-width="1.35"><path d="M450 198C445 153 427 104 382 58M450 198C455 153 473 104 518 58M450 198C430 165 400 140 362 130M450 198C470 165 500 140 538 130"/><path d="M382 58C354 45 334 47 318 63M382 58C376 37 363 22 344 15M518 58C546 45 566 47 582 63M518 58C524 37 537 22 556 15"/></g><g fill="#c7ad72" fill-opacity=".42"><path d="M450 57l3 7 7 3-7 3-3 7-3-7-7-3 7-3z"/><circle cx="327" cy="103" r="2"/><circle cx="572" cy="103" r="2"/><circle cx="372" cy="219" r="2"/><circle cx="528" cy="219" r="2"/></g><path d="M336 87C366 122 393 141 422 153M564 87C534 122 507 141 478 153" stroke="#d3c28f" stroke-opacity=".38" stroke-dasharray="2 7"/></svg>`}]});
  await inspect();
};


