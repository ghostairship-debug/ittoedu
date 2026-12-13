const Pptx=require('pptxgenjs'),JSZip=require('jszip'),fs=require('fs');
const {draw,rink,skater,railing,marker,finish}=require('./art.cjs');
const ppt=new Pptx(); ppt.layout='LAYOUT_WIDE';
ppt.author='阿岑';ppt.company='南埠轮滑社';ppt.title='松开银把手｜6 月 21 日旧印厂轮滑夜拨款提案';ppt.subject='街区小额基金碰头会';
const face='Microsoft YaHei';
ppt.theme={headFontFace:face,bodyFontFace:face,lang:'zh-CN'};
const ink='082453',muted='334D70',paper='FFFCF5',blue='1444BC',orange='CE4313',white='FFFFFF',night='0B2C85',yellow='FFDA58',sky='A4DFFF',light='D7EBFF';
const art=[],charts=[],scripts=[];
const pos=(x,y,w,h)=>({x:x/120,y:y/120,w:w/120,h:h/120});
function slide(col=paper){let s=ppt.addSlide();s.background={color:col};return s}
function txt(s,str,x,y,w,h,sz=20,col=ink,bold=false,align='left',font=face,extra={}){
 s.addText(str,{...pos(x,y,align=='right'?w+18:w,h),margin:align=='right'?[0,10.8,0,0]:0,align,valign:'middle',wrap:false,fontFace:font,fontSize:sz,bold,color:col,lang:'zh-CN',breakLine:false,paraSpaceAfter:0,paraSpaceBefore:0,objectName:typeof str=='string'?str.slice(0,28):'说明',...extra});
}
function shape(s,x,y,w,h,color,name='装饰线'){
 s.addShape('rect',{...pos(x,y,w,h),fill:{color},line:{transparency:100},objectName:name});
}
function picture(s,name,fn,z=1,x=0,y=0){
 const i=art.length;art.push(draw(name,fn,z,x,y));
 shape(s,0,0,1,1,paper,'art-'+i);
}
function notes(s,str){scripts.push(str);s.addNotes(str.trim())}
function header(s,i,label,title,dark=false,fontsize=34){
 const c=dark?white:ink;
 picture(s,'银把手标记',marker,1,76,40);
 txt(s,label,259,25,1010,54,16,dark?light:muted,true);
 txt(s,'0'+i+'   /   06',1330,24,190,54,16,dark?light:muted,true,'right','Arial');
 txt(s,title,72,98,1456,100,fontsize,c,true);
}
function footer(s,source,dark=false){
 shape(s,76,801,1448,2,dark?'6994D6':'AABED1');
 txt(s,source,73,811,1460,64,16.25,dark?light:muted);
}
const twoNights='轮场值班组《两晚签到与终点联单》6 月 7 日、14 日';
const price='街区小额基金《夜场报价及拨款约定》6 月 17 日';
const list='报名组《6 月 21 日夜场预报名单》6 月 17 日截数';
function bar(s,x,y,w,h,labels,vals,options={}){
 const {name='独立完成率',colors=[blue,orange],max=1,fmt='0%',ds=22,ls=21,dc=white,lc=ink,offset=0.26,plotw=0,gap=50,rows,group='clustered',position='inEnd'}=options;
 const series=group=='stacked'?vals:[{name,labels,values:vals}];
 charts.push({name,fmt,ds,ls,rows,gap});
 s.addChart('bar',series,{
   ...pos(x,y,w,h),objectName:name,altText:name,lang:'zh-CN',barDir:'bar',barGrouping:group,
   chartColors:colors,showLegend:false,showTitle:false,showValue:true,showLine:false,showMarker:false,
   catAxisOrientation:'maxMin',catAxisLineShow:false,catAxisLabelFontSize:ls,catAxisLabelFontFace:face,catAxisLabelFontBold:true,
   catAxisLabelColor:lc,catAxisMajorTickMark:'none',catAxisMinorTickMark:'none',
   valGridLine:{style:'none'},catAxisLabelPos:'nextTo',valAxisMinVal:0,valAxisMaxVal:max,
   valAxisHidden:true,valAxisLineShow:false,catAxisTitle:'',valAxisTitle:'',
   dataLabelPosition:position,dataLabelColor:dc,dataLabelFormatCode:fmt,
   layout:{x:offset,y:0,w:plotw||(.992-offset),h:1},showCatName:false,showSerName:false
 });
}
function byGroupRows(a,b,c,d){
 return [['场次与完成数／到场数','独立完成率','独立完成者','到场人数'],
 [{f:'"自由场   "&C2&"/"&D2',v:'自由场   '+a+'/'+b},{f:'C2/D2',v:a/b},a,b],
 [{f:'"跟滑场   "&C3&"/"&D3',v:'跟滑场   '+c+'/'+d},{f:'C3/D3',v:c/d},c,d]];
}
{
 const s=slide('0C2F92');
 picture(s,'一号车间的高窗、红灯与白线',rink);
 picture(s,'松开手的轮滑者',skater);
 picture(s,'弯道旁磨亮的橘色铁栏',railing);
 picture(s,'银把手标记',marker,1,80,76);
 txt(s,'南埠轮滑社    /    阿岑',264,57,471,60,19,white,true);
 txt(s,'松开银把手',68,162,696,152,70,white,true);
 txt(s,'6 月 21 日旧印厂轮滑夜拨款提案',79,330,684,66,22,white,true);
 txt(s,'“我头一趟是抓着那块亮的，',57,485,756,71,26,white,true);
 txt(s,'后来我拿它当终点。”',98,563,646,78,30,yellow,true);
 txt(s,'—— 学员小满',99,665,600,60,19,white);
 txt(s,'引自阿岑《旧印厂现场手记》6 月 14 日',80,788,615,54,16,white);
 notes(s,`我是南埠轮滑社的阿岑。旧印厂那个急弯，橘色扶栏上有块巴掌大的漆，让人摸掉了。底下亮得像面镜子，我们叫它银把手。
上周六换鞋时，小满说：“我头一趟是抓着那块亮的，后来我拿它当终点。”小满没留下成绩。下周六怎么开场，能让更多人松开手、滑完一圈？`);
}
{
 const s=slide();
 header(s,2,'试办记录    /    两晚各到场 120 人','看总成绩，自由场多 27 人完成，还省 540 元');
 txt(s,'日期和场次',78,238,305,52,17,muted,true);
 txt(s,'独立完成率',427,238,520,52,17,muted,true);
 txt(s,'完成人数',1022,238,186,52,17,muted,true,'center');
 txt(s,'整晚报价',1276,238,244,52,17,muted,true,'right');
 shape(s,76,305,1448,3,ink);
 shape(s,76,462,1448,2,'C5D1DD');
 shape(s,76,619,1448,3,ink);
 const labs=['6 月 7 日   自由场','6 月 14 日   跟滑场'];
 bar(s,38,307,989,312,labs,[.8,.575],{
   name:'两晚独立完成率',ls:19.5,ds:22,offset:.395,gap:55,fmt:'[=0.8]0%;0.0%',
   rows:[['日期和场次','独立完成率','独立完成者','到场人数','整晚报价（元）'],[labs[0],{f:'C2/D2',v:.8},96,120,1260],[labs[1],{f:'C3/D3',v:.575},69,120,1800]]});
 for(let i=0;i<2;i++){
   txt(s,['96 人','69 人'][i],1018,343+i*156,195,80,25,ink,true,'center');
   txt(s,['1,260 元','1,800 元'][i],1242,343+i*156,280,80,25,ink,true,'right');
 }
 txt(s,'怎样算完成？',76,671,284,65,21,blue,true);
 txt(s,'独立尝试的 20 分钟内，不扶栏、不拉人，沿白线滑满一圈。每人只记一次。',337,671,1194,65,18.5,ink);
 footer(s,twoNights+'　｜　'+price);
 notes(s,`两晚各十二批，每批十人。先讲五分钟，自由场的教练原地示范，跟滑场多一名教练，带大家滑一圈。接着二十分钟自己试。不扶栏、不拉人，沿白线滑满一圈就算完成，每人只记一次。
七号自由场有九十六人完成，十四号跟滑场只有六十九人。自由场多了二十七人，报价还便宜五百四十块。难怪老许说，这还用选吗？`);
}
{
 const s=slide(night);
 header(s,3,'签到构成    /    下周按 120 人到齐算','可下周预报名的 120 人里，80 人第一次穿轮滑鞋',true);
 shape(s,439,249,35,35,yellow,'初穿图例');
 txt(s,'初穿',491,232,279,63,21,white,true);
 shape(s,741,249,35,35,sky,'穿过图例');
 txt(s,'穿过',795,232,310,63,21,white,true);
 const labels=['6 月 7 日   自由场','6 月 14 日   跟滑场','6 月 21 日   预报名'];
 bar(s,31,307,1506,368,labels,[{name:'初穿',labels,values:[20,100,80]},{name:'穿过',labels,values:[100,20,40]}],
 {name:'两晚签到与下周预报名人数',group:'stacked',max:120,colors:[yellow,sky],dc:ink,lc:white,offset:408/1506,fmt:'0" 人"',position:'ctr',ds:21,ls:20,gap:45,
 rows:[['日期与场次','初穿','穿过'],[labels[0],20,100],[labels[1],100,20],[labels[2],80,{f:'120-B4',v:40}]]});
 txt(s,'如果两种场次接待的都是下周这 120 人，结果会怎样？',76,693,1457,70,25,yellow,true);
 footer(s,twoNights+'　｜　'+list,true);
 notes(s,`七号的教法，咱们能照搬。可七号那一百位穿过轮滑鞋的人，咱们也能请回来吗？
七号主要在老会员群招人，只有二十位初穿。十四号主要在街区体验群招人，初穿就有一百位。大家自己挑日期，两晚来的人也没重复。
下周呢？第一次穿轮滑鞋的八十位，穿过的四十位。拿这同一拨人，再算一次。`);
}
{
 const s=slide();
 header(s,4,'分组实录    /    场次旁的数字为完成人数 / 到场人数','分开看，两组都是跟滑场的完成率更高');
 shape(s,76,232,1448,3,ink);
 shape(s,799,233,2,400,'B9C8D8');
 shape(s,76,633,1448,3,ink);
 for(let i=0;i<2;i++){
  const x=76+i*748;
  txt(s,['初穿','穿过'][i],x+1,260,200,68,28,ink,true);
  txt(s,['跟滑高 20 个百分点','跟滑高 5 个百分点'][i],x+238,267,451,61,20.5,orange,true,'right');
  const lab=[['自由场   6/20','跟滑场   50/100'],['自由场   90/100','跟滑场   19/20']][i];
  bar(s,x-21,357,736,244,lab,i?[.90,.95]:[.3,.5],{
     name:['初穿者独立完成率','穿过者独立完成率'][i],offset:.402,plotw:.563,gap:54,ls:18,ds:19.5,rows:i?byGroupRows(90,100,19,20):byGroupRows(6,20,50,100)
  });
 }
 txt(s,'自由场那晚，120 人里有 100 人穿过轮滑鞋，拉高了总完成率。',76,646,1453,76,22,ink,true);
 txt(s,'报名者自己选日期。即使分了组，也不能把差距全归给教法。',76,714,1453,65,18.5,muted);
 footer(s,twoNights+'　｜　6 月 7 日为自由场，6 月 14 日为跟滑场');
 notes(s,`先看初穿。自由场二十个人里六个完成，占三成。跟滑场一百个人里五十个完成，占五成。跟滑高了二十个百分点。再看穿过的，跟滑也高了五个百分点。
为什么合起来就倒过来了？穿过的人更容易完成，偏巧七号那晚，他们占了大头。大家又自己选日期，分了组，底子也未必一样。咱们用这两晚的记录来估，不能把功劳全算给教法。`);
}
{
 const s=slide();
 header(s,5,'下周估算    /    沿用各场两组的试办完成率','换成同一份名单，跟滑场预计多 18 人完成');
 txt(s,'预计独立完成人数',275,235,600,53,17,muted,true);
 txt(s,'初穿 80 人',955,235,265,53,17,muted,true,'center');
 txt(s,'穿过 40 人',1258,235,265,53,17,muted,true,'center');
 shape(s,76,303,1448,3,ink);
 shape(s,76,461,1448,2,'C5D1DD');shape(s,76,617,1448,3,ink);
 bar(s,39,306,912,310,['自由场','跟滑场'],[60,78],{
  name:'按下周名单预计独立完成的人数',max:120,offset:236/912,fmt:'General" 人"',ls:22,ds:23,gap:50,
  rows:[['场次','预计完成总数','初穿人数','初穿完成率','穿过人数','穿过完成率','初穿预计完成','穿过预计完成','整晚报价（元）'],
        ['自由场',{f:'G2+H2',v:60},80,.30,{f:'120-C2',v:40},.9,{f:'C2*D2',v:24},{f:'E2*F2',v:36},1260],
        ['跟滑场',{f:'G3+H3',v:78},{f:'C2',v:80},.50,{f:'E2',v:40},.95,{f:'C3*D3',v:40},{f:'E3*F3',v:38},1800]]});
 for(let j=0;j<2;j++)for(let i=0;i<2;i++){
  txt(s,[['80 × 30%','40 × 90%'],['80 × 50%','40 × 95%']][j][i],955+i*303,322+j*155,265,55,18,muted,false,'center');
  txt(s,[['24 人','36 人'],['40 人','38 人']][j][i],955+i*303,371+j*155,265,70,24,ink,true,'center');
 }
 txt(s,'多花 540 元 ÷ 预计多 18 人',75,661,733,86,25,ink,true);
 txt(s,'= 30 元/人',715,650,380,102,34,orange,true);
 txt(s,'低于基金上限 32 元/人',1056,667,469,76,20.5,ink,true,'right');
 footer(s,'据 6 月 7、14 日《两晚签到与终点联单》及 17 日《6 月 21 日夜场预报名单》《夜场报价及拨款约定》估算');
 notes(s,`按一百二十人到齐算。办自由场，初穿的预计二十四人完成，穿过的三十六人，加起来六十人。办跟滑场，四十加三十八，预计七十八人。
多出来的十八人里，十六人来自初穿这组。多花五百四十块，除以预计多完成的十八人，每多一人花三十块，比基金的上限低两块。`);
}
{
 const s=slide('072564');
 picture(s,'终点的白线',({path,poly,circle})=>{
   path('0F399D','M 1275 0 L 1600 0 L 1600 900 L 850 900 C 1412 635 1343 341 1275 0 Z');
   path('174AC2','M 1600 208 L 1600 900 L 1010 900 C 1411 758 1488 586 1600 208 Z');
   path('87C5FF','M 1408 202 C 1616 498 1462 654 1019 900 L 954 900 C 1443 648 1581 480 1408 202 Z')
 });
 picture(s,'越过终点的轮滑者',finish,.455,894,300);
 picture(s,'回到银把手',obj=>railing(obj,true),.63,592,333);
 header(s,6,'提请表决    /    报名组 6 月 17 日预报名单中有 80 人初穿','建议拨 1,800 元，6 月 21 日整晚开跟滑场',true,36.5);
 txt(s,'候补补齐 120 人后，按最终初穿人数选定整晚场次',77,222,1309,72,21,light,true);
 shape(s,77,331,1120,2,'8AAADC');
 for(let i=0;i<2;i++){
   let c=i?white:yellow;
   txt(s,['73 人及以上','72 人及以下'][i],76,350+i*122,428,81,29,c,true);
   txt(s,['跟滑场','自由场'][i],522,350+i*122,288,81,27,c,true);
   txt(s,['1,800 元','1,260 元'][i],824,350+i*122,362,81,29,c,true,'right');
   shape(s,77,451+i*122,1120,2,'8AAADC');
 }
 txt(s,'跟滑场预计多完成的人数 ＝ 6 ＋ 0.15 × 初穿人数',76,608,1111,66,20,white,true);
 txt(s,'至少要多 540 ÷ 32 ＝ 16.875 人，按原值比较。',76,679,1095,65,19,light);
 txt(s,'72 人时预计多 16.8 人，73 人时预计多 16.95 人。',76,738,1095,65,19,light);
 txt(s,'据《两晚签到与终点联单》6 月 7、14 日及《夜场报价及拨款约定》6 月 17 日',74,827,1129,52,15.5,light);
 notes(s,`我提议，基金全额拨一千八百元，下周六整晚开跟滑场。现在八十位初穿，少七位还行。要是少八位，只剩七十二位，就改办自由场，拨一千二百六十元。
假如全都穿过，跟滑预计多六人完成。每换进一位初穿，优势从五个百分点变成二十个，又多零点一五人。五百四十除以三十二，得至少多十六点八七五人。按原值比，七十三位刚够，七十二位就不够了。
七十八人是估算，我没法打包票。我盼的是，下周有更多人像小满一样，把那块不敢松开的银把手，当成终点。请大家表决。`);
}
const xml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const letter=i=>String.fromCharCode(i+65);
async function workbook(buf,rows){
 const z=await JSZip.loadAsync(buf);
 let ws=await z.file('xl/worksheets/sheet1.xml').async('string');
 const final=letter(rows[0].length-1)+rows.length;
 const cols=rows[0].map((v,c)=>'<col min="'+(c+1)+'" max="'+(c+1)+'" width="'+(c?19:28)+'" customWidth="1"/>').join('');
 let data=rows.map((a,i)=>'<row r="'+(i+1)+'" ht="23" customHeight="1">'+a.map((t,c)=>{
   let v=t?.v??t,f=t?.f?'<f>'+xml(t.f)+'</f>':'';
   let fmt=i==0?1:/率/.test(rows[0][c])?2:f?0:3;
   let start='<c r="'+letter(c)+(i+1)+'" s="'+fmt+'"';
   if(typeof v=='string')return f?start+' t="str">'+f+'<v>'+xml(v)+'</v></c>':start+' t="inlineStr"><is><t xml:space="preserve">'+xml(v)+'</t></is></c>';
   return start+'>'+f+'<v>'+v+'</v></c>';
 }).join('')+'</row>').join('');
 ws=ws.replace(/<dimension[^>]*\/>/,'<dimension ref="A1:'+final+'"/>').replace(/<sheetData>.*?<\/sheetData>/s,'<cols>'+cols+'</cols><sheetData>'+data+'</sheetData>');
 z.file('xl/worksheets/sheet1.xml',ws);
 let table=await z.file('xl/tables/table1.xml').async('string');
 z.file('xl/tables/table1.xml',table.replace(/ref=".*?"/,'ref="A1:'+final+'"').replace(/<tableColumns.*?<\/tableColumns>/s,'<tableColumns count="'+rows[0].length+'">'+rows[0].map((v,i)=>'<tableColumn id="'+(i+1)+'" name="'+xml(v)+'"/>').join('')+'</tableColumns>'));
 let fonts=['FF092553','FFFFFFFF','FF1042B0'].map((c,i)=>'<font>'+(i==1?'<b/>':'')+'<sz val="11"/><color rgb="'+c+'"/><name val="Microsoft YaHei"/></font>').join('');
 z.file('xl/styles.xml','<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="3">'+fonts+'</fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0A306F"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
 return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
async function save(out){
 const data=await ppt.write({outputType:'nodebuffer'});
 let z=await JSZip.loadAsync(data);
 for(let i=1;i<=6;i++){
   let file='ppt/slides/slide'+i+'.xml',s=await z.file(file).async('string');
   s=s.replace(/<p:sp>[\s\S]*?<\/p:sp>/g,b=>{
      let m=b.match(/<p:cNvPr id="(\d+)" name="art-(\d+)"/);
      return m?art[+m[2]](m[1],1000+1000*m[2]):b;
   });
   z.file(file,s);
 }
 for(let j=0;j<charts.length;j++){
   const {ds,gap,rows}=charts[j],f='ppt/charts/chart'+(j+1)+'.xml',wb='ppt/embeddings/Microsoft_Excel_Worksheet'+(j+1)+'.xlsx';
   let c=await z.file(f).async('string');
   c=c.replace(/<c:gapWidth.*?\/>/g,'<c:gapWidth val="'+gap+'"/>')
      .replace(/<c:dLbls>[\s\S]*?<\/c:dLbls>/g,b=>b.replace('b="0"','b="1"').replace('sz="1200"','sz="'+Math.round(100*ds)+'"').replace('typeface="Arial"','typeface="Microsoft YaHei"'))
      .replaceAll('<a:latin typeface="Microsoft YaHei"/>','<a:latin typeface="Microsoft YaHei"/><a:ea typeface="Microsoft YaHei"/>')
      .replace(/(<c:dLbls>.*?<\/c:dLbls>)(\s*<c:dPt>.*?<\/c:dPt>\s*<c:dPt>.*?<\/c:dPt>)/gs,'$2$1')
      .replaceAll('<c:axId val="2094734556"/>','');
   z.file(f,c);
   z.file(wb,await workbook(await z.file(wb).async('nodebuffer'),rows));
 }
 const b=await z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
 fs.writeFileSync(out,b,{flag:'wx'});console.log(out,b.length,'bytes',scripts.reduce((n,v)=>n+v.length,0),'notes');
}
save(process.argv[2]||'first.pptx').catch(e=>{console.error(e);process.exitCode=1})

