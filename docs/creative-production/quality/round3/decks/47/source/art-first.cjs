/* All artwork is built from editable PowerPoint freeforms.
   Virtual design surface, 1600 by 900. M L C Q Z path commands. */
const u=x=>Math.round(x*7620);
const PI=Math.PI, k=.55228475;
function draw(name,fn,s=1,dx=0,dy=0){
 const pieces=[];
 function path(col,d,stroke,width){
   let items=d.match(/[MLQCZ]|-?\d+(?:\.\d+)?/g), ops=[],xs=[],ys=[];
   for(let i=0;i<items.length;){
     let code=items[i++], n={M:1,L:1,Q:2,C:3,Z:0}[code];
     if(n==null)throw Error(d+' at '+items[i-1]);
     let pts=[];
     for(let j=0;j<n;j++){
        let x=dx+(+items[i++])*s,y=dy+(+items[i++])*s;
        xs.push(x);ys.push(y);pts.push([x,y]);
     }
     ops.push([code,pts]);
   }
   let l=Math.min(...xs),t=Math.min(...ys),w=Math.max(.01,Math.max(...xs)-l),h=Math.max(.01,Math.max(...ys)-t);
   let body=ops.map(([c,pts])=>{
     if(c=='Z')return '<a:close/>';
     const tag={M:'moveTo',L:'lnTo',C:'cubicBezTo',Q:'quadBezTo'}[c];
     return '<a:'+tag+'>'+pts.map(([x,y])=>'<a:pt x="'+u(x-l)+'" y="'+u(y-t)+'"/>').join('')+'</a:'+tag+'>';
   }).join('');
   const fill=c=>c?'<a:solidFill><a:srgbClr val="'+c+'"/></a:solidFill>':'<a:noFill/>';
   let xml='<a:xfrm><a:off x="'+u(l)+'" y="'+u(t)+'"/><a:ext cx="'+u(w)+'" cy="'+u(h)+'"/></a:xfrm>'+
   '<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="'+u(w)+'" h="'+u(h)+'">'+body+'</a:path></a:pathLst></a:custGeom>'+fill(col)+'<a:ln w="'+u((width||0)*s)+'" cap="rnd">'+fill(stroke)+'<a:round/></a:ln>';
   pieces.push({l,t,w,h,xml});
 }
 function line(sc,sw,d){path(null,d,sc,sw)}
 function poly(c,...a){path(c,a.map((v,i)=>(i%2?' ':i?' L':'M')+v).join('')+' Z')}
 function rect(c,x,y,w,h){poly(c,x,y,x+w,y,x+w,y+h,x,y+h)}
 function circle(c,x,y,r,b=r){path(c,'M '+(x-r)+' '+y+' C '+[x-r,y-k*b,x-k*r,y-b,x,y-b].join(' ')+' C '+[x+k*r,y-b,x+r,y-k*b,x+r,y].join(' ')+' C '+[x+r,y+k*b,x+k*r,y+b,x,y+b].join(' ')+' C '+[x-k*r,y+b,x-r,y+k*b,x-r,y].join(' ')+' Z')}
 function gleam(x,y,r,c='FFFFFF'){poly(c,x,y-r,x+r*.14,y-r*.15,x+r*.8,y,x+r*.14,y+r*.12,x,y+r,x-r*.14,y+r*.12,x-r*.8,y,x-r*.14,y-r*.15)}
 fn({path,line,poly,circle,gleam,rect});
 const x=u(Math.min(...pieces.map(p=>p.l))),y=u(Math.min(...pieces.map(p=>p.t))),w=u(Math.max(...pieces.map(p=>p.l+p.w)))-x,h=u(Math.max(...pieces.map(p=>p.t+p.h)))-y;
 return (id,start)=>'<p:grpSp><p:nvGrpSpPr><p:cNvPr name="'+name+'" id="'+id+'"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="'+x+'" y="'+y+'"/><a:ext cx="'+w+'" cy="'+h+'"/><a:chOff x="'+x+'" y="'+y+'"/><a:chExt cx="'+w+'" cy="'+h+'"/></a:xfrm></p:grpSpPr>'+
 pieces.map((p,i)=>'<p:sp><p:nvSpPr><p:cNvPr id="'+(i+start)+'" name="'+name+' '+(i+1)+'"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>'+p.xml+'</p:spPr></p:sp>').join('')+'</p:grpSp>';
}
const w='FFF8E8',o='FF6523',gold='FFC638',ink='031949',light='A5DBFF';
function rink({path,line,poly,circle,gleam,rect}){
 // high warehouse windows, dusk, garage light
 poly('071F54',570,0,1600,0,1600,372,895,379);
 for(let i=0;i<8;i++){
    let x=782+i*108,y=143-i*22,b=304-i*3;
    for(let j=0;j<2;j++){
       let a=x+j*48;
       if(a+42>1600)continue;
       let t=Math.max(y-j*10,0);
       poly(['143885','1B4293','234EA2','2756AD','3468C4','3B75D1','457FD7','5188DD'][i],a,t,a+42,Math.max(0,t-8),a+42,b,a,b+2);
       let mid=(t+b)/2;
       poly('0A285F',a,mid,a+42,mid-4,a+42,mid+2,a,mid+6);
       let f=b-[40,56,63,36,42,58,75,77][i];
       poly('0D316F',a,f-6,a+42,f-15,a+42,b,a,b+2);
    }
 }
 poly('092D74',726,316,1600,287,1600,363,755,346);
 poly('04205B',745,322,1600,301,1600,315,745,331);
 for(let i=0;i<7;i++){let x=880+i*108;poly('163B84',x,121-18*i,x+5,120-18*i,x+5,298,x,298)}
 rect(ink,1395,158,14,109);
 circle('E93334',1402,153,26);circle('FF5928',1402,153,19);circle('FFEB9D',1402,153,10);
 poly('062467',0,344,1600,322,1600,900,0,900);
 path('103CBB','M 1600 322 L 1600 900 L 641 900 C 805 794 926 710 906 546 Q 885 406 699 335 Z');
 path('194CDC','M 1600 327 L 1600 724 L 996 900 L 781 900 C 1156 767 1219 488 912 346 Z');
 path('2559E4','M 1276 345 L 1600 335 L 1600 671 L 1070 774 Q 1458 576 1276 345 Z');
 path('0F34A2','M 0 344 L 700 335 Q 922 446 891 605 Q 858 776 491 900 L 0 900 Z');
 path('0C2F92','M 0 0 L 744 0 L 744 339 Q 982 511 785 723 L 570 900 L 0 900 Z');
 path('0C2F92','M 701 0 L 782 0 L 782 307 L 902 306 L 902 322 L 743 369 L 699 302 Z');
 // broad swept white line
 path('F4F4D8','M 799 358 C 1301 370 1600 578 599 900 L 419 900 C 1491 616 1306 392 799 365 Z');
 path('6FAAFF','M 1117 730 Q 1190 707 1267 625 Q 1236 688 1117 730 Z');
 poly('537FFF',1377,350,1402,345,1400,491,1394,459);
 poly('4571ED',1431,348,1472,342,1508,479,1451,459);
 poly('FF7B4C',1401,359,1409,362,1423,463,1412,422);
 // shadows, speed
 path('0A2C82','M 748 781 Q 857 729 1074 656 L 1064 628 L 1378 518 L 1478 528 L 1248 580 L 1162 659 L 989 701 Z');
 poly('5479DF',791,749,1008,688,905,729);
 poly('133AB0',1275,590,1441,547,1414,560);
 poly('A9DCFF',750,772,948,704,923,724);
}
function skater({path,line,poly,circle,gleam,rect}){
 // rear and front boots
 const shadow='091B44',blue='18469E',cream='FFF4D4',skin='F8A361',red='E54B20';
 function wheel(x,y,r){
   circle(ink,x,y,r+3);circle(o,x-2,y,r);circle(gold,x-5,y-2,r*.7);circle(ink,x-6,y-2,r*.35)
 }
 wheel(1385,523,11);wheel(1414,532,11);wheel(1445,541,11);
 poly(ink,1358,478,1397,457,1415,481,1458,506,1465,541,1372,518);
 path(cream,'M 1371 459 L 1403 452 L 1420 475 Q 1433 483 1455 493 Q 1471 501 1461 522 L 1382 503 Z');
 poly(red,1375,478,1419,476,1440,488,1387,492,1390,510,1379,505);
 line(shadow,6,'M 1417 474 L 1406 482 M 1428 480 L 1419 488');
 line(gold,6,'M 1376 515 L 1454 537');
 // moving leg, back
 path(shadow,'M 1128 385 Q 1173 366 1209 363 L 1262 428 Q 1320 443 1390 433 L 1404 479 Q 1334 510 1229 494 L 1152 451 Z');
 path('183B86','M 1166 405 L 1208 363 L 1262 428 Q 1330 445 1390 433 L 1394 452 Q 1310 471 1254 457 Z');
 path('568DDB','M 1241 416 L 1262 427 Q 1325 443 1390 433 Q 1335 455 1256 437 Z');
 poly('31518F',1362,431,1393,422,1409,480,1377,493);
 // leg, forward
 path(ink,'M 1099 365 L 1204 359 Q 1249 423 1177 464 L 1087 518 L 1114 606 L 1048 623 Q 990 542 998 495 Q 995 479 1022 454 Z');
 path('163583','M 1118 381 L 1179 407 L 1052 495 L 1018 524 L 996 504 Q 984 474 1037 441 Z');
 path('315FC1','M 1039 448 L 1107 384 L 1128 391 L 1004 494 Q 1006 472 1039 448 Z');
 poly('2856A2',1050,506,1087,511,1112,580,1083,581);
 path('050F2C','M 992 479 Q 1036 471 1057 494 L 1051 531 L 1002 547 Q 985 528 992 479 Z');
 line('577DCF',5,'M 995 482 L 1036 487 L 1050 498');
 poly('FFFCDB',1043,591,1104,571,1122,611,1062,633);
 poly(red,1049,596,1110,579,1113,587,1054,605);
 for(let j=0;j<4;j++)wheel(1016+32*j,675-6*j,13);
 poly(ink,992,654,1118,622,1133,657,998,682);
 path(cream,'M 1043 605 L 1115 589 Q 1132 606 1127 640 L 1000 664 Q 984 639 1017 629 Z');
 path(o,'M 1042 605 L 1074 598 L 1060 631 L 1128 610 L 1128 623 L 1038 648 L 1004 647 L 1017 631 Z');
 line(ink,7,'M 1033 617 L 1048 628 M 1023 623 L 1034 635 M 998 665 L 1127 641');
 line(gold,5,'M 1002 670 L 1125 647');
 // hand reaching away from rail and sleeve
 path(skin,'M 1372 299 L 1425 326 L 1455 336 Q 1464 341 1454 348 L 1437 344 L 1460 365 Q 1463 373 1455 373 L 1429 353 L 1444 373 Q 1444 380 1436 379 L 1418 362 L 1423 376 Q 1420 382 1413 372 L 1398 347 L 1360 335 Z');
 path('C4DDF4','M 1088 249 Q 1113 203 1186 232 L 1273 255 Q 1329 263 1403 306 L 1371 354 L 1263 320 Q 1140 329 1088 249 Z');
 path(cream,'M 1121 238 Q 1136 214 1186 232 L 1273 255 Q 1329 263 1403 306 L 1394 319 L 1269 290 Q 1185 291 1121 238 Z');
 poly(o,1296,261,1336,273,1310,336,1270,325);
 poly(ink,1380,288,1405,303,1378,357,1350,348);
 poly(gold,1385,296,1396,302,1370,350,1362,349);
 // torso
 path(cream,'M 1038 259 Q 1055 211 1130 213 Q 1170 205 1193 254 L 1215 326 L 1238 377 Q 1181 432 1090 396 L 1100 365 Q 1043 339 1038 259 Z');
 path('96BBE7','M 1055 303 L 1080 279 L 1142 351 L 1198 337 L 1159 360 L 1212 358 L 1178 385 L 1100 376 Z');
 path(o,'M 1086 368 Q 1160 386 1226 343 L 1242 385 Q 1154 432 1074 399 Z');
 path(gold,'M 1082 390 Q 1177 408 1237 374 L 1239 382 Q 1153 428 1077 398 Z');
 path(red,'M 1102 237 L 1149 216 L 1188 259 L 1203 320 L 1164 336 L 1137 285 Z');
 poly(gold,1140,248,1153,244,1190,317,1179,320);
 // near hand and extended arm
 path(skin,'M 862 361 L 830 384 L 790 391 Q 777 397 792 402 L 811 401 L 779 418 Q 772 426 785 425 L 810 411 L 789 429 Q 785 435 796 433 L 820 418 Q 801 438 812 438 L 843 411 L 880 395 Z');
 path(cream,'M 1100 251 Q 1050 220 1010 261 L 936 324 Q 890 326 832 372 L 865 413 Q 934 405 982 380 L 1077 313 Q 1117 281 1100 251 Z');
 path('AAC5E9','M 1091 288 Q 1070 356 984 388 L 860 412 L 854 400 L 961 360 L 960 338 L 977 354 Z');
 poly(o,1003,266,1037,282,1052,340,1017,365,980,291);
 poly(gold,984,286,1018,362,1010,368,976,294);
 poly(ink,846,357,868,347,898,408,865,415,833,376);
 poly(gold,850,362,860,357,889,410,878,413);
 // collar, neck, helmet
 path('F37B4D','M 1021 222 L 1070 177 L 1120 218 L 1095 255 L 1059 240 Z');
 path(o,'M 1089 239 Q 1106 197 1158 198 L 1202 234 L 1194 255 L 1131 249 L 1157 274 L 1117 269 Z');
 poly(gold,1112,225,1156,205,1187,229,1143,220);
 path(ink,'M 1003 151 C 1046 93 1118 123 1103 181 L 1118 201 L 1076 220 L 1016 208 Z');
 path(skin,'M 1000 174 L 1065 164 L 1077 199 L 1050 243 L 1022 246 L 1009 221 L 995 218 L 1001 206 Z');
 path('CF552D','M 1016 203 L 1027 199 L 1026 209 L 1018 208 Z');
 circle(ink,1019,204,3,4);
 line(ink,4,'M 1013 195 L 1027 194 M 1016 228 L 1028 225');
 path(ink,'M 1041 175 L 1066 180 L 1077 203 L 1073 232 L 1052 242 L 1048 215 L 1037 193 Z');
 circle(skin,1054,199,12,13);
 line('DD6C38',4,'M 1051 199 L 1056 195 L 1058 200');
 path(o,'M 991 183 Q 989 125 1041 112 C 1088 99 1117 139 1106 183 L 1094 200 L 1063 205 L 1057 175 L 991 192 Z');
 path(gold,'M 994 156 C 1018 90 1112 99 1108 166 Q 1075 104 994 156 Z');
 path('FFF4D8','M 992 166 Q 1038 144 1109 168 L 1107 179 Q 1055 158 992 181 Z');
 path(ink,'M 974 187 Q 1003 165 1056 175 L 1052 183 L 990 196 Z');
 circle(ink,1083,186,9);circle(gold,1083,186,4);
 line(ink,7,'M 1030 136 L 1041 130 M 1051 133 L 1060 129');
 line(ink,6,'M 1042 192 L 1056 232 L 1038 246');
 // motion
 poly('B8E5FF',1163,170,1255,156,1193,170);
 poly('78B1FF',1139,184,1212,179,1161,186);
 poly('B8E5FF',1140,621,1273,588,1168,620);
}
function railing({path,line,poly,circle,gleam,rect}){
 // uprights
 poly('8F2819',1000,846,1059,828,1070,900,1005,900);
 poly('FF842F',1003,836,1032,835,1042,900,1011,900);
 poly('AF3826',1485,674,1532,658,1546,900,1496,900);
 poly('FF733C',1484,673,1508,664,1518,900,1495,900);
 poly('FFB950',1484,673,1491,663,1503,900,1495,900);
 poly('FF7821',1514,404,1535,401,1542,604,1523,608);
 path('A52A1C','M 1440 325 Q 1562 329 1600 351 L 1600 398 Q 1545 349 1440 341 Z');
 path(o,'M 1440 318 Q 1562 322 1600 345 L 1600 383 Q 1545 346 1440 334 Z');
 path(gold,'M 1440 318 Q 1562 322 1600 345 L 1600 354 Q 1545 330 1440 322 Z');
 // heavy foreground rail curving in from right
 path('87251D','M 831 900 Q 1445 729 1600 536 L 1600 697 Q 1418 835 1219 900 Z');
 path(o,'M 624 900 Q 1422 701 1600 522 L 1600 654 Q 1458 778 1150 900 Z');
 path('FFAF35','M 624 900 Q 1422 701 1600 522 L 1600 551 Q 1344 762 819 900 Z');
 path('FFE394','M 670 888 Q 1391 721 1600 526 L 1600 531 Q 1391 727 688 890 Z');
 path('DDF3FF','M 1089 771 L 1102 760 L 1126 760 L 1122 751 L 1176 743 L 1176 731 L 1307 680 L 1347 673 L 1343 664 L 1377 655 L 1393 650 L 1412 674 L 1406 680 L 1436 690 L 1422 697 L 1432 715 L 1374 754 L 1347 758 L 1289 799 L 1227 822 L 1229 813 L 1205 838 L 1191 834 L 1171 851 Z');
 path('759CC9','M 1105 791 Q 1254 760 1404 675 L 1410 684 L 1433 691 L 1421 700 L 1432 715 L 1374 754 L 1347 758 L 1289 799 L 1235 822 L 1229 813 L 1205 838 L 1191 834 L 1171 851 Z');
 path('26579E','M 1160 831 Q 1279 796 1422 701 L 1432 715 L 1374 754 L 1347 758 L 1289 799 L 1235 822 L 1229 813 L 1205 838 L 1191 834 L 1171 851 Z');
 path(w,'M 1094 777 Q 1246 731 1385 656 L 1386 667 L 1251 739 L 1126 778 Z');
 poly('FFFFFF',1289,696,1312,679,1264,771,1237,783);
 poly('BDD9F4',1344,668,1358,665,1320,767,1297,792);
 line('CCDFFF',5,'M 1090 800 L 1157 780 M 1427 674 L 1457 655 M 1160 855 L 1197 835 M 1180 859 L 1196 849');
 gleam(1280,698,72); gleam(1343,652,26); gleam(1200,733,16);
}
function marker({rect,poly,gleam}){
 rect('F85B1A',0,8,158,9);
 poly('7A9ABB',57,8,117,8,101,17,41,17);
 poly('CEE2F2',67,8,100,8,84,17,51,17);
 gleam(83,12,12,'FFFFFF');
}
module.exports={draw,rink,skater,railing,marker};
