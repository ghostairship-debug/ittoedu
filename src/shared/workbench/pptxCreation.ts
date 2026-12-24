import { z } from 'zod'

const color = z.string().regex(/^#?[a-fA-F0-9]{6}$/)
const paint = z.union([color, z.enum(['ink','accent','background'])])
const design = z.object({
  background: color.optional(), ink: color.optional(), accent: color.optional(),
  fontFace: z.string().trim().min(1).optional(),
}).describe('底色、文字色、强调色用六位 RGB，可带 #。可指定本机字体。单页仅覆盖指定项。')

export const sketch = z.array(z.object({
  points: z.array(z.array(z.number().finite()).length(2)).min(1),
  stroke: paint.optional(), fill: paint.optional(), width: z.number().positive().optional(),
  dots: z.number().positive().optional(), smooth: z.boolean().optional(),
})).describe('可编辑原生题图。逐笔给局部 [x,y] 坐标，向右向下。单点画圆，多点连线，dots 为节点半径，width 为线宽，stroke 为线色，fill 填色并闭合，smooth 平滑。按宽高比和页面留白排图。')

export const chartText = z.union([z.boolean(), z.literal('linked')]).optional().describe('本次写入用 {{系列名[分类名]}} 或 {{系列名[1]}} 从 1 起取值，或 {{系列名.median}} 取 sum、mean、median、min、max、count、minLabel、maxLabel、delta（末减首）。用全稿唯一的系列名。true 仅本次取数。创建和编辑都用 linked 时，果铃更新未被手改的引用，编辑器外改图不自动更新。')
const box = z.object({ x: z.number(), y: z.number(), w: z.number().positive(), h: z.number().positive() })

export const pptxCreate = z.object({
  format: z.literal('pptx'), operation: z.literal('create'), title: z.string().optional(),
  chartText,
  design: design.optional(),
  slides: z.array(z.object({
    title: z.string(), body: z.array(z.string()).optional(), notes: z.string().optional(),
    design: design.optional(),
    sketch: sketch.optional(),
    // Resolved by AgentFileService. Never treat a path as SVG data.
    svgLibrary: z.string().optional(),
    svg: z.string().optional().describe('自绘 SVG 路径、几何和分组转为原生可改形状。用 viewBox 定画幅，颜色可引用 var(--accent)、var(--ink)、var(--background)。文字另用 labels。'),
    artPosition: z.enum(['left','right','bleed']).optional().describe('插画居左、居右或铺底。省略则按画幅和文字量试排。'),
    labels: z.array(box.extend({
      text: z.string(),
      size: z.number().min(1).optional(), color: paint.optional(), bold: z.boolean().optional(),
      align: z.enum(['left','center','right']).optional(), fontFace: z.string().trim().min(1).optional(),
    })).optional().describe('附加原生文字标注，按整页 960×540 磅左上角给 x,y,w,h，自动适应框。size 为字号上限。可在底图上自由编排。'),
    table: z.object({
      rows: z.array(z.array(z.string()).min(1)).min(1),
      emphasis: z.array(z.number().int().nonnegative()).optional(),
      columnWeights: z.array(z.number().positive()).optional(),
      box: box.optional(),
    }).optional().describe('原生可编辑表格。rows 首行为表头，emphasis 指定强调行（1 为首条数据）。省略 box 随正文与图表排版，列宽可用 columnWeights 给比例。'),
    highlights: z.array(z.object({ label: z.string().optional(), value: z.string() })).optional()
      .describe('突出显示的文字或带单位的数字。给一项作主角，给两三项并排比较。均为可单独编辑的文本，不随图表自动改数。'),
    chart: z.object({
      type: z.enum(['column', 'bar', 'line']),
      box: box.optional().describe('仅在自由构图时指定图表外框，960×540 磅。给出后由作者留出该区，其余内容自动排版时不避让。'),
      dataLabels: z.boolean().optional().describe('在数据点旁显示数值。少量柱形或条形默认标数。'),
      categoryHeader: z.string().optional().describe('内嵌工作簿首列的原始表头。'),
      categories: z.array(z.string()).min(1),
      series: z.array(z.object({ name: z.string(), values: z.array(z.number().finite()).min(1) })).min(1),
    }).refine(chart => chart.series.every(series => series.values.length === chart.categories.length),
      '每个系列按分类顺序各给一个数值').optional().describe('原生图表含内嵌工作簿。按内容和点数选择图文并排或上下排列。'),
  })).min(1),
})

// Resolve authorized library or workspace files at the tool boundary. The
// Office writer only receives ordinary strokes, with no file access of its own.
export const pptxToolCreate = pptxCreate.omit({ operation: true }).extend({
  slides: z.array(pptxCreate.shape.slides.element.omit({ svgLibrary: true }).extend({
    svgFrom: z.string().min(1).optional().describe('工作区或参考库的 SVG 路径。单独给出时使用整图，同时给 svg 时只取其中用 <use href="#组名"/> 借用的局部。'),
    sketchFrom: z.string().min(1).optional().describe('参考库或工作区中的题图 JSON 文件路径，内容为 sketch 笔画数组。由软件读入并排成可编辑图形，另给 sketch 可在同一坐标系追加笔画。'),
  })).min(1),
})
