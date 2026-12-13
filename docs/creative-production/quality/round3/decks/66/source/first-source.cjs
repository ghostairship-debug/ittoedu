const fs = require('node:fs')
const navy='081E41', night='071939', blue='1649CC', cobalt='153FB0', red='C13913', orange='FF6926', apricot='FFAB62', paper='FFF9EF', chalk='FFF9E6', ice='A9CEFF', grey='39516B', font='微软雅黑', display='Noto Sans SC Black'
const path=(id,d,c)=>'<path id="'+id+'" d="'+d+'" fill="#'+c+'"/>'
const stroke=(id,d,c,w)=>'<path id="'+id+'" d="'+d+'" stroke="#'+c+'" stroke-width="'+w+'" fill="none"/>'
const rect=(id,x,y,w,h,c)=>'<rect id="'+id+'" x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" fill="#'+c+'"/>'
const circle=(id,x,y,r,c)=>'<circle id="'+id+'" cx="'+x+'" cy="'+y+'" r="'+r+'" fill="#'+c+'"/>'
const svg=(...e)=>'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540">'+e.join('')+'</svg>'
const label=(text,x,y,w,h,size,color=navy,bold=false,align='left',fontFace=font)=>({text,x,y,w,h,size,color,bold,align,fontFace})
const title=(text,x,y,w,h,size,c=navy,align='left')=>label(text,x,y,w,h,size,c,true,align,display)
const num=(text,x,y,w,h,size,c=blue,align='left')=>label(text,x,y,w,h,size,c,true,align,'Arial')
const line=(id,x,y,w,height=1.5,c='B4BDC4')=>rect(id,x,y,w,height,c)
const star=(id,x,y,r,c)=>path(id,'M'+x+' '+(y-r)+' L'+(x+.16*r)+' '+(y-.17*r)+' L'+(x+.77*r)+' '+y+' L'+(x+.16*r)+' '+(y+.13*r)+' L'+x+' '+(y+r)+' L'+(x-.14*r)+' '+(y+.15*r)+' L'+(x-.75*r)+' '+y+' L'+(x-.16*r)+' '+(y-.16*r)+' Z',c)
const handLight='FFD4A1', hand='FFA669', shade='DC6031', flesh='FFB97C'
function factory() {
let parts=[
rect('night',0,0,960,540,night),
path('wall','M461 0 H960 V218 L448 181 Z','0C2B68'),
path('roof','M498 0 H960 V35 L500 28 Z',navy),
path('floor','M441 195 L960 175 V540 H401 Z',blue),
path('wall-shadow','M441 195 L960 175 L960 192 L441 201 Z','092578'),
path('floor-shade','M485 365 L960 315 V540 H416 Z','103DB4'),
path('floor-light','M562 204 L699 203 L868 540 L641 540 Z','1A50D3'),
path('floor-line','M466 222 C572 224 860 247 871 370 C877 435 796 493 689 540 H598 C724 498 850 430 846 367 C837 259 574 227 466 226 Z',chalk),
path('far-stripe','M460 410 Q674 390 685 365 Q700 341 522 294 Q723 337 706 371 Q694 405 463 449 Z','709EFF'),
path('beam','M485 132 L960 140 V158 L485 146 Z','061936'),
rect('window-frame',488,30,274,107,'061936')
]
for(let k=0;k<5;k++){
let x=495+52*k
parts.push(rect('window-'+k,x,37,46,93,k===1?'3255AC':'284A9A'))
parts.push(path('pane-light-'+k,'M'+x+' 37 h46 v9 l-46 49 Z',k===1?'3B65CD':'315BBD'))
}
parts.push(path('shops','M494 131 V112 H519 V105 H542 V99 H567 V104 H589 V110 H634 V94 H662 V112 H710 V131 Z','142D67'))
parts.push(rect('window-cross',492,75,258,6,'0A2151'),rect('window-upright',540,34,7,99,night),rect('window-upright2',592,34,7,99,night),rect('window-upright3',644,34,7,99,night))
parts.push(rect('garage-light-hanger',560,87,22,4,night),circle('red-lamp',571,97,10,'E33B35'),circle('red-lamp-centre',571,97,5,'FF9974'),rect('light-reflection',563,112,16,3,'E84E4A'),rect('pillar',681,2,19,190,'071B43'),path('heavy-beam','M455 0 H480 L656 152 H631 Z',night))
parts.push(path('pillar-reflection','M685 187 L702 188 L731 257 L711 257 Z','14389E'),path('red-floor','M563 207 L580 206 L577 211 L584 214 L559 214 L571 211 Z','DA5C73'))
return parts.join('')
}
function forearm(released){
const parts=[]
if (!released) {
parts.push(path('thumb-shadow','M750 212 C737 243 748 292 765 313 L815 323 C803 278 819 261 810 201 Z',night))
parts.push(path('thumb','M754 208 C740 247 751 291 771 311 L805 313 C802 284 824 264 803 196 Z',shade))
}
return parts.join('')
}
function handrail(){
return [
path('post-shadow','M852 311 L893 316 L924 521 L883 528 Z',night),
path('post','M860 318 L887 320 L910 513 L883 515 Z','C34416'),
path('post-lit','M860 318 L870 320 L895 514 L883 516 Z',orange),
path('foot','M855 511 L926 506 L944 521 L861 530 L849 522 Z',night),
path('foot-light','M858 510 L927 506 L942 516 L867 523 Z','EF5619'),
circle('boltL',870,516,3,night),circle('boltR',925,513,3,night),
path('far-post','M526 249 H537 L534 318 H520 Z',night),
path('far-post-light','M527 250 H532 L529 312 H523 Z',orange),
path('far-foot','M514 311 H542 L544 318 H509 Z',night),
path('rail-shadow','M431 209 Q470 203 514 218 C574 237 764 234 960 279 V366 C777 321 664 319 547 276 Q493 255 431 228 Z',night),
path('orange-steel','M431 212 Q471 207 514 222 C574 241 765 237 960 284 V359 C776 315 665 313 547 271 Q493 251 431 224 Z',orange),
path('steel-underside','M441 220 Q489 224 521 238 Q561 257 632 267 Q755 286 960 326 V359 C776 315 665 313 547 271 Q493 251 441 224 Z','B8320F'),
path('edge-reflection','M449 216 Q487 215 516 227 C572 247 754 242 960 292 V304 C754 254 570 254 516 230 Q487 219 449 218 Z','FFBC73'),
path('bare-metal','M583 247 L610 247 L602 243 L627 245 L625 242 L638 243 L674 246 L705 249 L727 251 L759 255 L785 258 L791 263 L812 268 L803 274 L821 281 L806 285 L815 291 L802 295 L812 302 L792 305 L799 315 L779 313 L783 318 L746 311 L728 306 L719 309 L688 303 L662 298 L655 292 L614 284 L621 280 L602 271 L611 268 L596 260 L601 257 Z','A1C1D6'),
path('metal-shadow','M611 268 Q680 275 806 285 L815 291 L802 295 L812 302 L792 305 L799 315 L779 313 L783 318 L746 311 L729 306 L719 309 L688 303 L662 298 L655 292 L614 284 L621 280 L602 271 Z','516C8D'),
path('metal-edge','M614 280 L674 292 L696 290 L766 303 L787 303 L777 311 L759 309 L748 310 L712 302 L672 295 Z','D8F1FA'),
path('bright-reflection','M602 251 L647 251 L673 254 L678 251 L693 255 L747 259 L790 267 L802 272 L774 273 L769 276 L710 269 L691 269 L648 261 L624 259 Z','FBFFFF'),
path('metal-shine','M642 286 L684 246 L707 249 L663 294 Z','E5F6FF'),
path('metal-shine-fine','M674 296 L718 250 L724 251 L682 298 Z','DBF6FF'),
path('metal-shine-top','M669 260 L680 250 L700 253 L686 265 Z','FFFFFF'),
path('nick','M824 269 L844 274 L832 278 L822 275 Z','C3D8EA'),
path('nick2','M567 261 L590 264 L579 268 L566 265 Z','D5E9F2')
].join('')
}
function arm(release=false){
if (release) return [
path('open-palm-contour','M960 0 V96 L868 128 Q844 137 816 156 Q796 171 771 181 Q750 189 726 207 L700 224 Q687 231 675 224 Q666 215 676 203 L710 175 L625 194 Q608 196 603 187 Q600 179 610 170 L580 172 Q563 172 562 160 Q560 151 574 145 L566 143 Q554 141 554 129 Q554 117 571 114 L594 109 Q584 103 588 94 Q591 85 605 83 L711 67 Q769 55 812 62 L912 0 Z',night),
path('open-hand','M960 0 V88 L866 122 Q842 131 812 151 Q792 165 767 175 Q742 186 721 202 L696 219 Q686 225 680 219 Q674 213 683 206 L729 167 L628 188 Q613 191 610 184 Q607 177 622 172 L708 148 L588 166 Q572 168 569 161 Q566 153 584 149 L697 127 L578 140 Q560 140 561 129 Q561 121 578 119 L695 100 L609 111 Q596 111 594 101 Q593 93 610 90 L713 73 Q762 62 816 68 L922 0 Z',flesh),
path('open-shadow','M616 186 L721 153 L754 151 L731 168 L695 202 L682 216 Q687 226 699 216 L723 200 Q754 174 772 173 Q786 166 810 153 L860 123 L846 105 Q822 109 786 125 L756 128 L713 149 L619 175 Q606 180 616 186 Z',shade),
path('open-highlight','M601 99 Q603 95 624 93 L721 75 Q768 62 813 69 L857 40 L830 90 Q804 78 757 85 L714 88 Z',handLight),
path('index-highlight','M570 130 Q576 121 593 122 L688 107 L670 116 L587 130 Z',handLight),
path('finger-crease','M688 126 L715 117 L733 119 L717 123 Z','AC451D'),
path('finger-crease2','M694 101 L722 95 L735 98 L710 99 Z','AC451D'),
path('glove-tight','M793 68 L850 30 L903 102 L836 136 Q827 87 793 68 Z',night),
path('wrist-band','M802 67 L845 37 Q879 62 889 103 L843 127 Q837 88 802 67 Z',chalk),
path('band-line','M814 62 L823 55 Q854 77 861 117 L852 122 Q844 82 814 62 Z',red),
path('jacket','M839 32 L897 0 H960 V86 L888 110 Q881 68 839 32 Z',night),
path('jacket-light','M851 33 L910 0 H960 V77 L894 101 Q883 60 851 33 Z',blue),
path('jacket-seam','M865 27 L913 0 H942 L877 39 Z',ice),
path('jacket-fold','M898 100 L936 59 L921 80 L960 61 V81 Z','0C318C'),
star('glint-large',736,250,37,'FFFFFF'),star('glint-small',772,231,14,'FFE698'),star('glint-low',650,293,20,'FFFFFF')
].join('')
return [
path('closed-outline','M960 0 V172 L843 205 L815 234 Q792 267 783 275 L779 307 C777 327 755 331 741 321 Q733 343 712 340 Q698 337 690 327 Q662 341 648 317 Q615 326 609 305 L598 259 Q593 240 602 229 L638 186 Q647 176 676 167 L765 138 L871 0 Z',night),
path('closed-hand','M960 0 V162 L840 199 L810 225 Q788 261 775 271 L772 304 Q771 319 758 319 Q744 318 744 301 L744 264 L741 246 L734 272 L736 313 Q736 334 718 333 Q701 332 697 315 L691 263 L696 235 L683 260 L688 312 Q688 325 672 325 Q656 324 653 306 L645 253 L654 226 L637 253 L644 299 Q648 312 634 312 Q618 312 615 300 L604 255 Q601 243 609 232 L643 191 Q650 182 678 173 L769 143 L882 0 Z',flesh),
path('back-hand-shade','M675 181 L752 167 L779 177 L789 203 L757 263 L767 289 L768 310 Q776 303 775 272 Q794 254 812 225 L845 196 L779 138 L766 143 Z',hand),
path('knuckle','M610 236 L646 192 L670 182 L752 152 L699 180 L665 197 L644 228 L627 251 Z',handLight),
path('knuckle-2','M647 251 L669 211 L699 193 L673 226 L665 246 L669 286 L656 282 Z',handLight),
path('knuckle-3','M697 266 L707 228 L726 214 L713 245 L716 282 L701 281 Z',handLight),
path('finger-4-shade','M770 258 L798 221 L822 193 L837 201 L809 230 Q793 258 775 273 L771 307 Q768 324 752 316 L757 305 L757 281 Z',shade),
path('finger-3-shade','M715 242 L733 227 L736 248 L730 263 L736 313 Q734 331 718 333 L707 327 L720 319 L719 262 Z',shade),
path('finger-2-shade','M684 245 L681 260 L688 312 Q689 326 670 325 L660 318 L674 311 L668 264 Z',shade),
path('finger-1-shade','M625 253 L641 235 L636 251 L644 299 Q647 315 627 311 L632 303 Z',shade),
path('nail-1','M618 286 Q625 281 631 283 L633 300 Q628 306 622 301 Z',handLight),
path('nail-2','M659 297 Q664 291 675 295 L677 311 Q671 317 663 313 Z',handLight),
path('nail-3','M702 300 Q710 296 717 299 L719 319 Q714 325 706 320 Z',handLight),
path('nail-4','M746 290 Q751 287 758 289 L758 306 Q754 312 749 309 Z',handLight),
path('closed-cuff','M738 145 L805 82 Q870 110 901 194 L833 223 Q807 166 738 145 Z',night),
path('closed-wristband','M753 144 L807 91 Q870 126 889 190 L836 213 Q808 160 753 144 Z',chalk),
path('closed-rib','M767 134 L778 124 Q834 145 858 204 L846 209 Q821 156 767 134 Z',red),
path('closed-rib-2','M787 116 L792 111 Q844 132 874 197 L867 200 Q840 140 787 116 Z',red),
path('coat','M788 95 L857 0 H960 V173 L882 204 Q862 135 788 95 Z',night),
path('coat-light','M800 94 L868 0 H960 V166 L887 194 Q860 128 800 94 Z',blue),
path('coat-seam','M807 86 L872 0 H901 L825 97 Z',ice),
path('coat-fold','M851 120 L939 42 L881 105 L937 78 L870 151 Z','0B3088'),
star('silver-glint',809,275,21,'FFFFFF')
].join('')
}
function scene(released) {
return svg(factory(),forearm(released),handrail(),arm(released),path('poster-face','M0 0 H505 L437 540 H0 Z',night))
}

const trial='轮场值班组《两晚签到与终点联单》6 月 7 日、14 日'
const booking='报名组《6 月 21 日夜场预报名单》6 月 17 日截数'
const terms='街区小额基金《夜场报价及拨款约定》6 月 17 日'
const diary='阿岑《旧印厂现场手记》6 月 14 日'
function motif(n) {
 const xt=725+37*(n-2)
 return [
 rect('rail',700,29,260,12,orange),
 rect('wear',xt,29,46,12,'98ADC6'),
 path('reflection','M'+xt+' 41 l13 -12 h10 l-13 12 Z','E6F6FF'),
 rect('under',700,38,260,3,'9E3B19'),
 rect('under-steel',xt,38,46,3,'516C8D'),
 circle('end',700,35,6,red),
 star('gleam',xt+34,30,10,'FFFFFF')
 ].join('')
}
function makeData(n,kicker,heading,chartTitle,chart,rows,bottom,source,notes) {
 const areas=[motif(n),line('table-top',494,163,421,2.4,navy),line('table-top2',494,216,421,1.7,navy),line('row-one',494,276,421),line('row-two',494,336,421),line('table-bottom',494,397,421,2.4,navy),line('source',45,477,870,1.2,'A0ADBC')]
 const labels=[
 label(kicker,45,17,594,34,17.4,red,true),
 title(heading,43,53,880,64,36),
 label(chartTitle,44,122,437,35,19,grey,true,'center'),
 title(bottom,43,412,877,49,22.5,blue),
 label(source,44,486,882,38,15.3,grey)
 ]
 if(n===3){
 areas.splice(3,2,line('row-one',494,306,421))
 }
 const xs=[492,624,774],ws=[131,150,147]
 for(let i=0;i<rows.length;i++){
 for(let j=0;j<3;j++){
 const isHead=i===0
 const spec=rows[i][j]
 const [value,size,color]=typeof spec==='string'?[spec] :spec
 const y=isHead?164:218+(i-1)*(n===3?90:60)
 const lines=value.split('|')
 lines.forEach((v,k)=>{
 const yy=lines.length===1?y:y+3+41*k
 const hh=lines.length===1?(isHead?50:n===3?88:58):41
 labels.push(label(v,xs[j],yy,ws[j],hh,size||(k===1?22:isHead?19:j===0?18.5:21),color||(k===1?blue:isHead||j===0?grey:navy),j!==0||isHead||n===3,j===0?'left':'center',font))
 })
 }
 }
 return {title:'',artPosition:'bleed',svg:svg(...areas),labels,chart:{type:'column',dataLabels:true,box:{x:35,y:162,w:453,h:243},...chart},notes}
}
const deck={format:'pptx',chartText:true,design:{background:paper,ink:navy,accent:blue,fontFace:font},slides:[]}
deck.slides.push({
title:'',design:{background:night,ink:paper,accent:apricot},artPosition:'bleed',svg:scene(false),
labels:[
label('南埠轮滑社　/　阿岑',42,35,402,39,19,ice,true),
label('6 月 21 日　旧印厂轮滑夜',44,139,424,43,23,apricot,true),
title('松开银把手',35,188,440,117,78,paper),
label('下周六，怎样让更多人',43,323,405,47,28,paper,true),
label('不扶栏也能滑完一圈？',43,368,405,47,28,paper,true),
label('弯道见'+diary,43,480,391,36,15.5,ice)
],
notes:'我是南埠轮滑社的阿岑。旧印厂一号车间，白线拐急弯的地方，有一截橘色扶栏。上面巴掌大一块漆磨没了，亮得能照见人。大家给它起了个名字，叫银把手。下周六，咱们怎样才能让更多人松开手，自己滑完这一圈？今天得选定一场，把钱也定下来。'
})
deck.slides.push(makeData(
2,'两晚实录　/　每晚到场 120 人','自由场少花 540 元，还多了 27 人滑完','独立完成人数（人）',
{categories:['自由场','跟滑场'],series:[{name:'实际完成',values:[96,69]}]},
[
['试办日期','6 月 7 日','6 月 14 日'],
['完成 / 到场','{{实际完成[自由场]}} / 120','{{实际完成[跟滑场]}} / 120'],
['完成率',['80%',27,blue],['57.5%',27,blue]],
['整晚报价','1,260 元','1,800 元']
],
'独立完成一圈要在 20 分钟内沿白线滑完，不扶栏、不拉人，每人只记一次。',
trial+'　｜　'+terms,
'老许看了这两张成绩单，说：“这还用选吗？”两晚各来一百二十人，都先讲五分钟，再给二十分钟自己试。不扶栏、不拉人，沿白线滑完一整圈，才算一位，滑好几圈也只记一次。七号自由场，教练在原地示范，{{实际完成[自由场]}} 人完成。十四号跟滑场，多请了一名教练，在讲解时带大家滑一圈，{{实际完成[跟滑场]}} 人完成。照这个总数看，选自由场，多了二十七人滑完，还能省五百四十块。'
))
deck.slides.push(makeData(
3,'看清来的人　/　初穿指第一次穿轮滑鞋','下周有 80 人初穿，自由场那晚只有 20 人','按穿鞋经历分组的独立完成率（%）',
{categories:['初穿','穿过'],series:[{name:'自由场',values:[30,90]},{name:'跟滑场',values:[50,95]}]},
[
['完成 / 到场','自由场','跟滑场'],
['初穿','6 / 20|{{自由场[初穿]}}%','50 / 100|{{跟滑场[初穿]}}%'],
['穿过','90 / 100|{{自由场[穿过]}}%','19 / 20|{{跟滑场[穿过]}}%']
],
'分开看，初穿和穿过的都是跟滑场完成率高。两晚自选报名，不能断定因果。',
trial+'　｜　'+booking,
'可下周来的这一百二十人，更像哪一晚？头一回穿轮滑鞋的就有八十人。自由场主要从老会员群招人，只有二十人初穿。跟滑场主要从街区体验群招人，足有一百人初穿。把头一回穿的放在一起比，自由场三成滑完，跟滑场五成。再比穿过的，九成对九成五。分开一看，两组的结果都反过来了。大家自己挑日子，差距不能全算在教练头上。'
))
deck.slides.push(makeData(
4,'6 月 21 日试算　/　按预报名 120 人到齐','换成下周的名单，跟滑场预计多 18 人滑完','预计独立完成人数（人）',
{categories:['自由场','跟滑场'],series:[{name:'预计完成',values:[60,78]}]},
[
['预报名','自由场','跟滑场'],
['初穿 80 人',['80×30%＝24',18.5],['80×50%＝40',18.5]],
['穿过 40 人',['40×90%＝36',18.5],['40×95%＝38',18.5]],
['预计完成',['{{预计完成[自由场]}} 人',26,blue],['{{预计完成[跟滑场]}} 人',26,blue]]
],
'这 18 人里，预计有 16 人来自初穿组，2 人来自穿过组。',
trial+'　｜　'+booking,
'咱们只能整晚用一种办法。所以，就拿报名表上同一批人，把两种办法各算一遍。假定各组还跟试办那晚表现一样。八十人初穿，选自由场预计二十四人滑完，选跟滑场四十人。另四十人穿过，预计分别是三十六和三十八人。合起来，自由场预计 {{预计完成[自由场]}} 人，跟滑场 {{预计完成[跟滑场]}} 人。多出的十八人里，有十六人来自初穿组。这是拿两晚记录做的估算，现场还会有变化。'
))
deck.slides.push({
title:'',artPosition:'bleed',svg:svg(
 rect('main-panel',0,0,960,540,night),rect('price-panel',0,0,370,451,cobalt),motif(5),
 line('limit-rule',411,242,507,2,'6B88AD'),line('entry-rule',411,309,507,1.3,'527095'),
 line('source-line',43,451,874,1.5,'789BD3')
),
design:{background:night,ink:paper,accent:apricot},
labels:[
label('按当前名单　/　80 人初穿',39,30,319,37,18,paper,true),
title('每多一人滑完',36,89,326,57,30,paper),
num('30',33,135,191,148,116,paper),
title('元',195,199,94,71,43,paper),
label('1,800 − 1,260 ＝ 540 元',40,288,311,43,22,paper,true),
label('540 元 ÷ 18 人 ＝ 30 元 / 人',40,334,322,43,20,paper,true),
label('低于每人 32 元的上限',40,388,315,48,23,'FFE299',true),
label('候补换人后',410,23,275,38,18,apricot,true),
title('初穿多少人，才选跟滑？',408,65,526,55,32,paper),
label('设初穿 x 人，穿过 120 − x 人。跟滑预计多完成',411,127,511,34,18,ice),
label('0.20x ＋ 0.05 × (120 − x) ＝ 6 ＋ 0.15x 人',410,166,515,47,21,paper,true),
title('540 ÷ (6 ＋ 0.15x) ≤ 32，解得 x ≥ 72.5',410,251,517,50,22.8,apricot),
label('初穿 72 人',411,326,129,40,19,paper,true),
label('540 ÷ 16.8 ≈ 32.14 元',534,326,270,40,19.4,paper,true,'center'),
label('选自由场',808,326,110,40,19.2,paper,true,'right'),
label('初穿 73 人',411,381,129,40,19,apricot,true),
label('540 ÷ 16.95 ≈ 31.86 元',534,381,270,40,19.4,apricot,true,'center'),
label('选跟滑场',808,381,110,40,19.2,apricot,true,'right'),
label('按未取整的预计增量判断。金额仅为展示保留两位小数。',42,458,874,31,15.6,paper,true),
label(terms+'　｜　'+trial,42,492,873,31,15.2,ice)
],
notes:'跟滑场要多付五百四十块。按这份名单，预计多十八人滑完，每多一人花三十块，低于基金三十二块的上限。换人后怎么算？初穿组两场差二十个百分点，穿过组差五个点。每把一个穿过的名额换成初穿，跟滑场预计就再多零点一五个人的优势。算下来，界线在七十二点五人。七十二人初穿时，拿五百四十直接除以十六点八，约三十二块一毛四，超了。七十三人初穿时，除以十六点九五，约三十一块八毛六，能过。这一步不能先把人数凑整。'
})
deck.slides.push({
title:'',artPosition:'bleed',svg:scene(true),design:{background:night,ink:paper,accent:apricot},
labels:[
label('6 月 21 日　/　提请表决',40,25,418,43,20,ice,true),
title('整晚跟滑',35,78,424,80,54,paper),
title('拨款 1,800 元',35,155,438,78,50,apricot),
label('初穿满 73 人，按此执行。',40,249,417,42,22.5,paper,true),
label('72 人及以下改自由场，拨 1,260 元。',40,290,416,39,20.5,paper,true),
label('“我头一趟是抓着那块亮的，',27,359,421,44,24.5,paper,true,'left','Noto Serif SC'),
label('后来我拿它当终点。”',40,402,396,44,24.5,paper,true,'left','Noto Serif SC'),
label('小满　见'+diary,40,453,388,34,15.5,ice),
label('拨款据《夜场报价及拨款约定》6 月 17 日',40,489,393,32,15.2,ice)
],
notes:'我提议，六月二十一日按现在这份名单，整晚办跟滑场，基金全额拨款一千八百元。候补补齐一百二十人以后，初穿满七十三人就照此执行。降到七十二人或更少，就改办整晚自由场，全额拨一千二百六十元。那天换鞋的时候，小满跟我说：“我头一趟是抓着那块亮的，后来我拿它当终点。”她没留下自己的成绩。我希望下周，能有更多人也把那块亮的当成终点。同意这个方案的，请举手。'
})
fs.writeFileSync('deck.json',JSON.stringify(deck,null,2))
console.log(deck.slides.map(s=>s.notes.length))

