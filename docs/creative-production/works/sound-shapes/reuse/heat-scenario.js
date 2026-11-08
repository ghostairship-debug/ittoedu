// Synthetic teaching data. No thermal prediction or measured building performance.
export default {
 title:'一整个下午的温度', subtitle:'人为示意序列 · 两方案从相同读数开始',
 x:[12,13,14,15,16,17,18,19,20],
 series:[
  {label:'方案 A（实线）',color:'#ad5139',values:[28,30,33,35,36,35,33,31,30]},
  {label:'方案 B（虚线）',color:'#16747d',values:[28,29,30,31,32,32,31,30,29]}
 ],
 yDomain:[26,38], yLabel:'温度 / °C', xUnit:'时', yUnit:'°C',
 precision:1, step:0.1, initialProbe:16, probeLabel:'选择同一时刻',
 note:'示意数据，不是测量或预测。相邻整点之间线性插值。',
 description:'12至20时两个示意房间方案的温度曲线，以及同一时刻的温度差。',
 theme:{paper:'#f0e8d9',ink:'#253e42',muted:'#6a7775',grid:'#cdd3c9',accent:'#16747d'}
};
