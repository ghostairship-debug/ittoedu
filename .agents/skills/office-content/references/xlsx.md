# Excel · 挂钩够不够用

这是 `office.create` 的参数。C3 是唯一的试算输入，D3 保留带符号的数量，E3 把方向说清。改数人即使看不到颜色也找得到入口。

```json
{
  "name": "展墙挂钩.xlsx",
  "content": {
    "format": "xlsx",
    "sheets": [{
      "name": "展墙",
      "rows": [
        ["挂钩够吗？　只改 C3 的画幅数"],
        ["实有（枚）","每幅用（枚）","挂几幅","余缺（枚）","当前判断"],
        [19,2,9,
          {"formula":"IF(ISNUMBER(C3),IF(AND(C3>=0,C3=INT(C3)),A3-B3*C3,\"\"),\"\")"},
          {"formula":"IF(ISNUMBER(D3),IF(D3=0,\"刚好\",IF(D3>0,\"余 \"&D3&\" 枚\",\"缺 \"&ABS(D3)&\" 枚\")),\"请填非负整数\")"}]
      ],
      "regions": [
        {"range":"A1:E1","role":"title"},
        {"range":"A2:E2","role":"header"},
        {"range":"C3","role":"input"},
        {"range":"D3:E3","role":"output"}
      ]
    }]
  }
}
```

9 幅要 18 枚，余 1 枚。用 `office.inspect {path,trial:{sheet:"展墙",inputs:{C3:10},read:["D3","E3"]}}` 临时改数，原稿不动。10 幅要 20 枚，在 `data.trial` 看 D3 是否变成 −1，E3 是否写「缺 1 枚」。19 枚无法刚好用完，需要试等号时改用 `inputs:{A3:20,C3:10}`。要把画幅数确实改成 10 才用 `office.edit {path,content:{format:"xlsx",edits:[{sheet:"展墙",cell:"C3",value:10}]}}`。

- 画幅数填 0 仍余 19 枚，清空或填半幅则应提示纠正。可加 `{type:"dataValidation",sheet:"展墙",range:"C3",rule:{kind:"number",whole:true,minimum:0,allowBlank:false}}`。有实际业务上限时才加 `maximum`。
- 改公式的单格写 `{sheet:"展墙",cell:"D3",value:{formula:"…"}}`。遇到 `formula-cache-errors` 顺引用查第一处错格和类型。原位修好再读结果，不能重算时说明范围，不填假缓存。
- 在图上看最长的提示和最宽的数。新建可给 `columnWidths`，比例区域用 `numberFormat:"0.00%"`。局改长字用 `rangeStyle` 的 `style:{wrapText:true}` 配合 `rowHeight` 的 `height:"auto"`，合并格显式留高。换题可用 `find` 查旧文字，按实际含义改写，尤其留意没写数字的「少了」「更高」。

分时排班等整分任务，输入 `{time:"12:20"}`，让软件写入原生时间。显示为相同时间的两个手写小数，可能让边界比较得出不同结果。时长按需要换算到分钟。长说明可标成 `note` 区域，右侧空列可以让给文字，行首另放标签。

## 同一算法写一次

每行都按同一规则算时，表内写 `fillDown:["D6:F10"]`。把 D6:F6 三格写成公式，后四行只填前三列事实。比如 E6 写 `{formula:"ROUND(D6*$B$2,2)"}`，末行会引用 D10，费率仍取 B2。后面还要写别列时，给需要补的格放 null。空字符串是已给的文字，不作空位。已有例外金额会保留并提示位置。合计行留在范围外。

## 比较一组数

两列都是分钟，要比较长短时，在工作表写 `dataBars:[{range:"D6:E10"}]`。同一区域共用刻度，正负分列零轴两侧，改数后随公式更新。保留数值、正负号和列头单位。合计、不同单位的数另算。比例要固定在 0 到 100% 时用 `{range:"F6:F10",minimum:0,maximum:1}`。Excel 可直接编辑数据条规则。
