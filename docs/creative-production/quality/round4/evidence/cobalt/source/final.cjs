const W=1280,H=720;
const n=x=>+x.toFixed(2);
let seed=80371;
const rand=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296);
const rep=(count,fn)=>Array.from({length:count},(_,i)=>fn(i)).join('');
const path=(d,fill='none',stroke='none',width=1,o=1)=>'<path d="'+d+'" fill="'+fill+'" stroke="'+stroke+'" stroke-width="'+width+'" opacity="'+o+'"/>';
const group=(t,s,opacity=1)=>'<g transform="'+t+'" opacity="'+opacity+'">'+s+'</g>';
const ellipse=(x,y,a,b,c,opacity=1)=>'<ellipse cx="'+n(x)+'" cy="'+n(y)+'" rx="'+n(a)+'" ry="'+n(b)+'" fill="'+c+'" opacity="'+opacity+'"/>';
const dot=(x,y,r,c,opacity)=>ellipse(x,y,r,r,c,opacity);
const star=(x,y,r,c='#f8cf8b',o=1)=>group('translate('+n(x)+' '+n(y)+') scale('+n(r/10)+')',path('M0 -12 Q1 -1 9 0 Q1 1 0 12 Q-1 1 -9 0 Q-1 -1 0 -12',c),o);
const svg=(w,h,a)=>'<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 '+w+' '+h+'" preserveAspectRatio="none" stroke-linecap="round" stroke-linejoin="round" style="display:block">'+a+'</svg>';
const gradient=(id,c,radial=false)=>'<'+(radial?'radialGradient':'linearGradient')+' id="'+id+'" '+(radial?'':'x1="0" y1="0" x2=".2" y2="1"')+'>'+c.map((a,i)=>'<stop offset="'+n(i/(c.length-1))+'" stop-color="'+a[0]+'" stop-opacity="'+(a[1]??1)+'"/>').join('')+'</'+(radial?'radialGradient':'linearGradient')+'>';
const cream='#ffedb2',gold='#e0a564',navy='#0b2031',mint='#96d5ba';
function eye(x,y,s,angle,a,b){
 return group('translate('+x+' '+y+') rotate('+angle+') scale('+s+')',
 ellipse(0,0,23,28,navy)+ellipse(0,0,20,24,a)+ellipse(-1,1,16,21,b)+ellipse(-1,1,13,16,navy)+ellipse(0,-1,6,10,cream)+ellipse(-2,-2,4.7,8,'#1b5155')+dot(-7,-9,2.8,cream)+dot(5,8,1.6,cream));
}
function moth(x,y,s,angle,cool){
 const col=cool?['#d5efb2','#7bc7ac','#379497','#2d5964','#152f4b','#ffcc88']:['#ffdf92','#f2aa67','#d96d54','#963f45','#442f45','#93d2b5'];
 const [a,b,c,d,e,f]=col;
 const back='M3 1 Q75 -7 113 33 Q117 56 99 66 Q93 80 80 79 Q75 89 62 86 Q46 99 28 86 Q12 75 3 15Z';
 const fore='M4 -14 C30 -36 102 -79 160 -69 Q174 -63 160 -45 Q152 -24 142 -2 Q139 12 126 18 Q115 35 102 35 Q95 46 82 42 Q69 49 56 40 Q33 32 5 10Z';
 const antenna=path('M4 -22 C17 -43 16 -65 57 -82','none',a,1.8)+rep(18,i=>{
 const t=i/18,X=4+39*t-42*t*t+56*t*t*t,Y=-22-63*t-3*t*t+6*t*t*t,L=1+Math.sin(t*Math.PI)**.8*9;
 return path('M'+n(X)+' '+n(Y)+' q'+n(-L*.8)+' -2 '+n(-L*.85)+' '+n(-L*1.4)+' M'+n(X)+' '+n(Y)+' q'+n(L)+' -2 '+n(L*1.65)+' 1','none',a,1.1,.94)
 });
 const tail=cool?path('M38 77 C73 137 114 111 119 178 Q128 124 98 110 C80 98 65 96 60 74Z',b,e,2)+path('M47 81 C78 124 120 111 119 173','none',a,2):'';
 const rear=tail+path(back,e,a,1.2)+path('M5 7 Q71 3 106 32 Q102 53 91 57 Q72 75 59 72 Q40 88 22 72Z',c)+path('M15 30 C32 79 60 92 103 43','none',a,4)+path('M29 52 Q54 94 94 34','none',d,6)+
 rep(8,i=>path('M6 10 Q38 15 '+(26+i*11)+' '+n(78-((i-3)/.76)**2),'none',e,1.3,.48))+
 eye(57,48,.79,-33,a,f)+rep(8,i=>dot(31+i*8,81-Math.pow(i-2,2)*.72,1.6,a));
 const foreDetails=path(fore,e,a,1.65)+path('M6 -12 C46 -42 119 -72 157 -65 Q145 -13 120 9 Q92 49 59 35 Q28 21 5 8Z',b)+
 path('M8 -9 Q81 -23 146 -62 Q141 -36 126 -14 Q128 -7 119 -5 Q114 7 103 9 Q94 20 84 19 Q76 31 56 25 Q34 19 8 3Z',c)+
 path('M5 -9 Q35 -16 69 -43 Q99 -58 151 -65 Q110 -39 89 -24 Q61 -6 5 1Z',a)+
 path('M5 -8 Q25 -7 61 -36 Q64 -18 73 -17 Q71 -3 87 15 Q80 15 67 21 Q62 18 54 24 Q37 21 6 4Z',d)+
 path('M31 -26 Q23 -8 59 31 Q32 21 6 10 L4 -12Z',e)+
 path('M73 -43 Q72 -5 99 12 Q118 -5 139 -49 Q136 -19 123 2 Q105 28 91 24 Q79 34 66 28 Q47 10 47 -25Z',b)+
 path('M9 -8 Q42 -25 69 -40 Q124 -63 157 -65 M43 -29 Q45 5 68 30 M59 -35 Q59 6 83 22','none',e,2.1,.84)+
 path('M22 4 Q65 -25 150 -57 M63 -38 Q63 3 82 21','none',a,1.4)+
 rep(9,i=>path('M7 -6 Q'+(48+i*5)+' '+(i*3-29)+' '+n(151-i*11)+' '+n(-38+i*18-i*i*1.08),'none',e,1.1,.56))+
 path('M60 27 Q79 33 89 21 Q97 27 110 11 Q121 7 125 -6 Q136 -11 141 -36','none',a,3.5)+
 path('M137 -56 Q129 -36 148 -41 Q153 -49 158 -62 Q147 -64 137 -56Z',e)+
 eye(97,-19,.83,44,a,f)+eye(146,-54,.29,47,a,f)+
 rep(10,i=>ellipse(62+8.8*i,37-Math.pow(i-1,2)*1.03,2.4,1.45,a))+
 rep(80,i=>{const x=27+rand()*106;return dot(x,-x*.38+rand()*23,.5+rand()*.86,i%2?cream:e,.8)});
 const side=rear+foreDetails+antenna;
 const body=ellipse(0,24,10,35,e)+ellipse(0,25,7.3,32,d)+rep(7,i=>path('M-7 '+(8+i*6)+' q7 9 14 0','none',a,1.75,.85))+ellipse(0,-4,14,23,e)+ellipse(0,-5,11,20,b)+ellipse(0,-20,10,10,e)+dot(6,-22,2.7,a)+dot(-6,-22,2.7,a)+rep(30,i=>{let x=rand()*14-7,y=rand()*22-14;return path('M'+n(x)+' '+n(y)+' l'+n(x/2)+' 6','none',i%3?a:e,1,.83)});
 return group('translate('+x+' '+y+') rotate('+angle+') scale('+s+')',side+group('scale(-1 1)',side)+body)
}
function leaf(x,y,angle,length,wide,col,vein){
 const d='M0 0 C-9 -19 -28 -43 1 -101 C-4 -71 37 -28 0 0Z';
 return group('translate('+x+' '+y+') rotate('+angle+') scale('+n(wide/31)+' '+n(length/100)+')',
 path(d,col)+path('M0 0 Q6 -33 -2 -68 Q-2 -84 1 -101','none',vein,1.2,.8)+
 rep(7,i=>path('M'+n(1.8-Math.max(0,i-3))+' '+(-8-i*9)+' q-10 -7 -13 -17 m13 17 q8 -7 10 -14','none',vein,.75,.48)));
}
function bough(x,y,angle,scale,tone){
 const [col,vein,mid]=tone;
 return group('translate('+x+' '+y+') rotate('+angle+') scale('+scale+')',
 path('M0 0 Q68 -94 41 -243','none',vein,2.5)+rep(8,i=>{
  let t=i*.105+.1;
  return leaf(n(136*t-95*t*t),n(-188*t-55*t*t),i%2?65-i*4:-21-i*4,113-i*5,34-i*2,i%2?mid:col,vein)
 })+leaf(41,-241,-17,72,14,col,vein))
}
function bloom(x,y,s,angle,tone){
 const petal=path('M0 2 C-8 -26 -31 -34 -16 -51 Q-12 -58 -6 -56 Q-3 -62 5 -58 C28 -68 25 -29 0 2Z',tone,'#e6ab72',1)+
 rep(7,i=>path('M0 0 Q'+(i*3-10)+' -24 '+(i*5-15)+' '+(-47-i%3*4),'none','#cb7e65',.8,.8));
 return group('translate('+x+' '+y+') rotate('+angle+') scale('+s+')',rep(5,i=>group('rotate('+i*72+')',petal))+
 dot(0,0,9,'#d78c4e')+rep(14,i=>{const a=i*2.4,r=12+rand()*9,X=n(Math.cos(a)*r),Y=n(Math.sin(a)*r);
 return path('M0 0 L'+X+' '+Y,'none','#954b45',1.1)+dot(X,Y,2.4,'#efae49')}));
}
function night(){
 const deep=['#173c47','#286060','#1d4952'],light=['#236062','#6ba798','#297974'];
 const defs='<defs>'+gradient('shade',[[navy,.95],[navy,.88],[navy,0]],true)+gradient('night',[['#193f4c'],['#112f42'],['#081729']],true)+gradient('lantern',[['#bf946a',.26],['#ac9472',.08],['#ac9472',0]],true)+
 '<filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".54" numOctaves="3" stitchTiles="stitch"/></filter></defs>';
 const sky='<rect width="1280" height="720" fill="url(#night)"/>'+dot(640,102,205,'url(#lantern)')+
 rep(335,i=>{const X=rand()*W,Y=rand()*H;return dot(X,Y,rand()*1.3+.22,i%3?cream:mint,n(.12+rand()*.58))})+
 [[88,200,9],[167,108,15],[274,194,9],[383,108,17],[496,75,6],[770,112,10],[832,68,5],[961,102,12],[1132,374,11],[1017,432,18],[906,491,9],[823,599,11],[763,639,5],[491,607,8],[433,513,15],[209,502,8],[85,403,13]].map(a=>star(...a)).join('');
 const plants=bough(-50,381,24,1.56,deep)+bough(138,-53,142,1,deep)+bough(790,779,63,1.58,deep)+bough(1280,540,-20,.94,deep)+bough(-52,660,45,1.2,deep)+bough(497,784,-57,1,deep)+
 bough(1222,766,-12,1.21,deep)+bough(988,-45,97,1.02,deep)+bough(268,793,-10,.9,light)+bough(-35,736,5,1.15,light)+bough(93,746,49,1.02,light)+
 bough(1280,586,-30,.94,light)+bough(1286,396,-4,1.02,light)+bough(-24,139,57,1.02,light)+
 path('M-6 706 Q94 640 134 533 M35 685 Q128 649 211 618 M1293 669 Q1224 584 1165 542 M1275 597 Q1160 542 1103 568','none','#60a498',3)+
 bloom(129,529,1.12,-20,'#f8db9f')+bloom(219,615,.68,25,'#faa575')+bloom(1161,532,1.02,5,'#f6ce94')+bloom(1090,569,.56,-25,'#ef9468')+bloom(102,81,.64,17,'#ffca85');
 const frame=path('M33 260V33H1247V687H33V461','none','#b7a577',1,.5)+
 [[33,33],[33,687],[1247,33],[1247,687]].map(([x,y])=>star(x,y,9)).join('');
 const moon=path('M650 65 A31 31 0 1 0 671 108 A29 29 0 0 1 650 65',cream)+star(661,85,9)+star(674,69,4)+
 rep(29,i=>{let a=i*Math.PI/14.5;const L=i%3?46:52;return path('M'+n(640+Math.cos(a)*41)+' '+n(96+Math.sin(a)*41)+'L'+n(640+Math.cos(a)*L)+' '+n(96+Math.sin(a)*L),'none',gold,1.1,.93)});
 const line=path('M421 180 H533 M747 180 H859','none',gold,1,.73)+star(533,180,6)+star(747,180,6);
 const pollen=rep(130,i=>{let t=rand(),X=i%2?230+t*208:862+t*205,Y=i%2?416+t*46+Math.sin(5*t)*46:119+t*134+Math.cos(6*t)*34;return dot(X+rand()*15,Y+rand()*20,.6+rand()*1.7,i%3?gold:cream,n(.3+rand()*.7))});
 const cursor=group('translate(472 502) rotate(-16)',path('M0 0 L2 24 L9 18 L13 29 L19 26 L14 16 L24 15Z',cream,navy,1.1)+path('M-4 -6 L-6 -12 M4 -5 L9 -10 M-7 2 L-14 3','none',gold,2));
 const footer=group('translate(640 621)',rep(2,i=>group('scale('+(i?1:-1)+' 1)',path('M0 0 Q76 -22 145 5','none',gold,1,.7)+rep(7,j=>group('translate('+(j*13+15)+' '+n(-4-7*Math.sin(j*.45))+') rotate('+(j*5-16)+')',path(j%2?'M0 0 Q6 -14 20 -9 Q11 0 0 0':'M0 0 Q8 12 20 10 Q13 1 0 0',mint,'none',1,.64)))))+star(0,0,13));
 return svg(W,H,defs+sky+frame+plants+moon+line+ellipse(1114,663,150,47,'url(#shade)')+pollen+moth(161,344,.94,28,false)+moth(1090,216,.84,-28,true)+cursor+footer+'<rect width="1280" height="720" filter="url(#grain)" opacity=".11" style="mix-blend-mode:soft-light"/>');
}
function plate(){
 const half=path('M350 3 Q260 1 225 11 C134 23 96 -7 48 25 Q20 45 23 76 Q29 94 43 86 Q55 75 40 66 Q33 65 33 71','none',gold,1.45,.86)+
 path('M350 162 Q279 170 211 156 C125 141 76 183 33 125 Q27 113 36 106 Q48 100 51 113','none',gold,1.5,.92)+
 path('M137 15 Q38 -6 10 95 Q2 118 21 141 M66 151 Q24 149 5 132','none',mint,1,.71)+
 path('M41 41 Q49 17 85 23 Q56 29 41 41 M19 79 Q7 68 10 47 Q22 64 19 79 M63 141 Q49 145 33 128 Q47 138 63 141',gold)+
 star(30,96,7)+star(114,13,5)+star(107,153,4)+rep(27,i=>dot(55+rand()*234,i%2?rand()*15+2:148+rand()*18,.35+rand()*1.1,cream,.75));
 return svg(700,170,'<defs>'+gradient('velvet',[['#112631'],['#102632',.96],['#0b2031',0]],true)+'</defs>'+ellipse(350,85,354,99,'url(#velvet)')+half+group('translate(700 0) scale(-1 1)',half)+star(350,6,9)+star(350,161,9))
}
module.exports=async({call,ref})=>{
 const text=(text,y,height,fontSize,color,letterSpacing)=>({text,x:340,y,width:600,height,appearance:{fontSize,color,letterSpacing,align:'center',verticalAlign:'middle'}});
 await call('text.replace',{target:await ref('title'),content:'灯熄以后'});
 await call('object.insert',{target:await ref('page'),kind:'shape',shapeType:'rectangle',index:0,x:0,y:0,width:W,height:H,label:'月下花丛与双蛾',appearance:{fillColor:navy,borderWidth:0}});
 await call('object.update',{target:await ref('月下花丛与双蛾'),properties:{implementation:{kind:'source',language:'javascript',source:'export function mount({root}){root.innerHTML='+JSON.stringify(night())+';return {update(){},dispose(){root.replaceChildren()}}}'}}});
 await call('object.insert',{target:await ref('page'),kind:'text',label:'主题',...text('夜蛾观察',156,48,25,mint,9)});
 await call('object.insert',{target:await ref('page'),kind:'text',label:'点击提示',...text('点击标题，揭晓观察任务',491,52,22,cream,2)});
 await call('object.update',{target:await ref('stamp'),properties:{appearance:{color:mint}}});
 const scales=['0 0','6px 5px'].map(()=> 'radial-gradient(ellipse 6px 4px at 50% 0%, transparent 60%, #c48342a1 66%, #c48342a1 79%, #fffac766 83%, transparent 92%)');
 await call('object.compose',{target:await ref('title'),
  appearance:{color:cream,letterSpacing:13,bold:true},
  style:{backgroundImage:[...scales,'linear-gradient(180deg,#fff8cf 16%,#ffe496 55%,#ef985c 84%)'].join(','),backgroundPosition:'0 0, 6px 5px, center',backgroundSize:'12px 10px, 12px 10px, 100% 100%',backgroundClip:'text',WebkitBackgroundClip:'text',WebkitTextFillColor:'transparent',WebkitTextStroke:'1px #fff3b8',filter:'drop-shadow(0px 3px 0px #b76946) drop-shadow(0px 6px 0px #071d2a) drop-shadow(0px 0px 12px rgba(255,191,95,.28))',cursor:'pointer'},
  add:[{kind:'art',relation:'behind',name:'双翼卷须衬底',html:plate()},
       {kind:'text',relation:'below',name:'观察任务',text:'先关掉手电，再看白布上停了几只蛾。',height:56,gap:16,reveal:true,appearance:{fontSize:28,color:'#fff3cf',letterSpacing:1,align:'center',verticalAlign:'middle'}}]});
}


