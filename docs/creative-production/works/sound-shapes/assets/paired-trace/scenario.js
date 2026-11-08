// Editable scenario; the renderer contains no subject-specific calculation.
export default {
 title:'在同一位置，看两条曲线', subtitle:'示例数据 · 拖动游标或用方向键逐步读数',
 x:[0,1,2,3,4], series:[
  {label:'曲线 A',color:'#007f83',values:[1,3,2,4,3]},
  {label:'曲线 B',color:'#bd5d37',values:[2,2,3,1,2]}
 ], yDomain:[0,5], yLabel:'相对量', xUnit:'位置', yUnit:'',
 precision:1, step:0.05, initialProbe:2,
 probeLabel:'移动读数游标', note:'游标在相邻采样点之间做线性插值；差值始终为 A − B。',
 description:'两条示例曲线在同一位置的读数与差值。',
 theme:{paper:'#f6f1e7',ink:'#203b42',muted:'#66746d',grid:'#d6dbd2',accent:'#007f83'}
};
