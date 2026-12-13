import { documentFor } from './programs.mjs';

// Link labels describe the individual source they open; no group is represented by an unrelated single URL.
const groups=[
 {name:'阳光与颜色',hint:'光照分区、表层生产与红色外观',items:[
  ['S1','光在海中的传播','NOAA · 常用光照分区与深度量级','https://oceanexplorer.noaa.gov/ocean-fact/light-distributed/'],
  ['S2','微光与有效光照','NOAA · 微光能到多深','https://oceanservice.noaa.gov/facts/light_travel.html'],
  ['S3','透光深度为什么会变化','NASA · 透明度、太阳角度与季节','https://mynasadata.larc.nasa.gov/lesson-plans/phytopias-light-color'],
  ['S4','浮游植物与食物网','NOAA · 光合作用与初级生产','https://oceanservice.noaa.gov/facts/phyto.html'],
  ['S5','红色动物为什么会显得暗','NOAA · 红光衰减与颜色反射','https://oceanexplorer.noaa.gov/ocean-fact/red-color/'],
 ]},
 {name:'生命怎样发光',hint:'反照明、生物发光与荧光',items:[
  ['S6','暮光带的反照明','WHOI · 从下方看身体的剪影','https://www.whoi.edu/oceanus/feature/mission-to-the-ocean---s-twilight-zone/'],
  ['S7','生物发光如何发生','WHOI · 化学发光与不同用途','https://www.whoi.edu/ocean-learning-hub/ocean-facts/how-does-bioluminescence-work/'],
  ['S8','生物发光与荧光的区别','MBARI · 光源、记录条件与研究','https://www.mbari.org/project/bioluminescence-and-fluorescence/'],
 ]},
 {name:'压力与身体',hint:'静水压、身体结构与细胞适应',items:[
  ['S9','压力怎样随深度变化','NOAA · 每约10米增加一个大气压','https://oceanservice.noaa.gov/facts/pressure.html'],
  ['S10','压力怎样影响动物','NOAA · 含气空腔与富水组织','https://oceanexplorer.noaa.gov/ocean-fact/animal-pressure/'],
  ['S11','耐压还需要什么适应','Smithsonian · 细胞膜与蛋白质','https://www.smithsonianmag.com/smithsonian-institution/how-do-sea-creatures-survive-the-intense-pressure-of-living-deep-in-the-water-and-more-questions-from-our-readers-180989636/'],
 ]},
 {name:'来自上方的食物',hint:'海洋雪、沿途消费与碳的循环',items:[
  ['S12','什么是海洋雪','NOAA · 颗粒成分、沉降与食物供给','https://oceanexplorer.noaa.gov/ocean-fact/marinesnow/'],
  ['S13','海水温度如何变化','NOAA · 地点与深度的条件差异','https://oceanexplorer.noaa.gov/ocean-fact/temp-vary/'],
  ['S14','生物碳泵','WHOI · 生产、沉降、消费与循环','https://www.whoi.edu/ocean-learning-hub/ocean-topics/how-the-ocean-works/cycles/biological-carbon-pump/'],
  ['S15','深海动物怎样获得生存条件','Scripps · 食物有限的生境背景','https://scripps.ucsd.edu/news/voyager-how-do-animals-survive-deep-ocean'],
 ]},
 {name:'热液与共生',hint:'地质过程、微生物生产与管虫',items:[
  ['S16','热液喷口的形成','NOAA · 热液、矿物析出与黑烟囱 · PDF','https://oceanexplorer.noaa.gov/wp-content/uploads/2022/10/hydrothermal-vents-fact-sheet.pdf'],
  ['S17','热液与冷海水的相遇','WHOI · 喷口流体和周围环境','https://www.whoi.edu/ocean-learning-hub/ocean-topics/how-the-ocean-works/seafloor-below/hydrothermal-vents/'],
  ['S18','光合作用与化能合成','NOAA · 生产有机物的能量来源','https://oceanexplorer.noaa.gov/ocean-fact/photochemo/'],
  ['S19','深海生命的能量来自哪里','WHOI · 化学反应、微生物与共生','https://www.whoi.edu/ocean-learning-hub/ocean-facts/how-do-deep-sea-organisms-get-energy/'],
  ['S20','热液食物网与巨型管虫','NOAA · Riftia成体与共生细菌 · PDF','https://origin.oceanexplorer.noaa.gov/edu/materials/vent-food-web.pdf'],
 ]},
 {name:'从观察到证据',hint:'照明、潜器、传感器与样本',items:[
  ['S21','光照怎样影响可观察的现象','MBARI · 行为、低照度记录与研究','https://annualreport.mbari.org/2019/story/bioluminescence-behavior-biochemistry-and-genomics'],
  ['S22','无人遥控潜器的研究工具','NOAA · 影像、传感器和取样','https://oceanexplorer.noaa.gov/technology/subs-rovs/'],
  ['S23','深海数据的采集与呈现','NOAA · 时间、地点、测量和样本','https://oceanexplorer.noaa.gov/static/explainers/data.html'],
 ]},
 {name:'真实影像与许可',hint:'每份档案保留自己的地点、深度与年份',items:[
  ['M1','黑烟囱 · 2016 马里亚纳','NOAA · 所在海底约3290 m · 流体339°C','https://oceanexplorer.noaa.gov/multimedia/edu-themes-vents-and-volcanoes-media-multimedia-smoker/'],
  ['M2','Crossota · 2016 马里亚纳','NOAA · 约3700 m · 真实静音片段','https://oceanexplorer.noaa.gov/multimedia/video-playlist-best-jellyfish/'],
  ['M3','管虫群落 · 2011 Galápagos Rift','NOAA · Tempus Fugit · 区域约2560 m','https://oceanexplorer.noaa.gov/multimedia/daily-image-media-20200714/'],
  ['M4','Deep Discoverer · 2025','NOAA · Beyond the Blue · 4755 m','https://oceanexplorer.noaa.gov/multimedia/deep-discoverer/'],
  ['M5','NOAA 影像使用说明','选用页面署名与使用政策均有存档','https://oceanexplorer.noaa.gov/faqs/'],
  ['M6','Noto 字体与许可','本作嵌入字体子集 · SIL OFL 1.1','https://github.com/notofonts/noto-cjk/blob/main/Sans/LICENSE'],
 ]},
];

function sourcesRuntime(){
 const home=document.querySelector('#source-home'),panels=[...document.querySelectorAll('.detail')];let opener=null;
 for(const b of document.querySelectorAll('[data-open]'))b.onclick=()=>{opener=b;home.hidden=true;for(const p of panels)p.hidden=p.id!==b.dataset.open;document.querySelector('#'+b.dataset.open+' .back').focus();};
 function back(){for(const p of panels)p.hidden=true;home.hidden=false;opener?.focus();}
 for(const b of document.querySelectorAll('.back'))b.onclick=back;
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&home.hidden){e.preventDefault();e.stopPropagation();back();}});
}

export function sourcesHTML(sceneId,fontCSS){
 const home=`<div id="source-home"><div class="grid">${groups.slice(0,6).map((g,i)=>`<button data-open="group-${i}"><span class="number">${String(i+1).padStart(2,'0')}</span><span><b>${g.name}</b><small>${g.hint}</small></span><i>${g.items.length} 份 ↗</i></button>`).join('')}</div><div class="credits"><p>开场与返航：AI 情境插画；动态实验与图解：作者解释性示意。<br>科学资料共23份；完整事实依据、影像出处与许可随工程提供。</p><button class="media" data-open="group-6">真实影像与许可　↗</button></div></div>`;
 const panels=groups.map((g,i)=>`<section class="detail" id="group-${i}" hidden aria-label="${g.name}"><div class="detail-head"><h2>${g.name}</h2><span>${g.hint}</span><button class="back">← 返回主题</button></div><div class="links">${g.items.map(([id,title,note,url])=>`<a href="${url}" target="_blank" rel="noopener noreferrer"><span class="sid">${id}</span><span><strong>${title}</strong><small>${note}</small></span><i>↗</i></a>`).join('')}</div></section>`).join('');
 return documentFor('资料与素材 · 分组查阅',home+panels,`
 [hidden]{display:none!important}.grid{display:grid;grid-template-columns:1fr 1fr;column-gap:70px;row-gap:2px}
 .grid button{display:flex;align-items:center;gap:23px;text-align:left;border:0;border-bottom:1px solid #31515e;background:transparent;padding:23px 0;border-radius:0}
 .number{font-size:23px;color:#8eb3c1}.grid b{font-size:30px;font-weight:500;line-height:1.4}.grid small{display:block;font-size:21px;color:#9fb9c7;margin-top:10px;line-height:1.5}.grid i{margin-left:auto;font-size:21px;color:#99c6cb;font-style:normal;white-space:nowrap}.grid button:hover b{color:#a0ddd3}
 .credits{display:flex;align-items:center;justify-content:space-between;gap:35px;margin-top:27px}.credits p{margin:0;font-size:21px;line-height:1.7;color:#a8c0cb}.media{font-size:23px;padding:13px 18px;white-space:nowrap}
 .detail-head{display:flex;align-items:center;gap:26px;border-bottom:1px solid #46727a;padding-bottom:23px}.detail h2{margin:0;font-size:32px;font-weight:500;color:#a1d9d2}.detail-head>span{font-size:21px;color:#9fb9c6}.back{margin-left:auto;font-size:23px;padding:10px 17px}
 .links{display:grid;grid-template-columns:1fr 1fr;column-gap:50px;row-gap:0;margin-top:15px}.links a{display:flex;gap:18px;align-items:flex-start;color:#e5ece6;text-decoration:none;padding:23px 0 19px;border-bottom:1px solid #244553;min-height:116px}.sid{font-size:20px;color:#8fb7c3;min-width:36px;padding-top:3px}.links strong{font-size:25px;font-weight:500;line-height:1.4}.links small{display:block;font-size:19px;line-height:1.5;margin-top:10px;color:#a5bfcd}.links i{margin-left:auto;font-size:24px;font-style:normal;color:#9ac8cb}.links a:hover strong{color:#a8e3d7}
 `,sourcesRuntime,{sceneId},fontCSS);
}

