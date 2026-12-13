# 设计研究怎样改变这次实验

[总览](README.md) · [选择实验](choice.md) · [几何试排](ink.md) · [实现和局限](retain.md)

这里把文献中的参与者、产品行为与果铃实验分开。人类设计研究可以启发机制，不能替代模型同题对照。开源实现只借鉴交互和数据职责。

## 什么时候比较最有价值

Dow 等对广告创作的[并行与串行原型实验](https://hci.stanford.edu/publications/2010/parallel-prototyping/ParallelPrototyping2010-final.pdf)比较了先做多份再集中看反馈与逐次反馈。并行条件的成品在其点击和专家评价中有优势。这既可能与想法分歧有关，也涉及反馈时机。对果铃而言，同时写几份完整 SVG 会把作者的大头成本放大。更小的实验是只复用当前的轮廓、真实标题与动作，低成本改变两者的关系，选定再精绘。若作者已有明确构思，直接做。

[DesignScape](https://www.dgp.toronto.edu/~donovan/design/designscape.pdf)分开了探索新布局与微调当前布局，还比较了预览采纳和自动移动。初学者作品评价改善成立于他们的受试条件。把这个差别放回果铃，意图已确定的跟随关系可直接重算，改变主次或隐喻的构图只提供可选预览。两种行为共用原对象，不需要两个创作流程。

## 如何做出不同的构思

[VisiBlends](https://www.cs.columbia.edu/~chilton/web/my_publications/VisiBlends_CHI2019.pdf)让作者寻找两个概念各自的视觉符号，借相近形状形成可修改的合成。它的价值在于作者能快速验证概念之间是否真的有可见的联系。限制也清楚，形似不足以传递因果。以印厂轮滑夜旧题为例，可把“撤手”与“切断支持”并置，也能把制动距离和预算临界点并置，只有后者能直接让观众拖动数量反转结论。若数量不改变任何判断，漂亮的滑轨也只起装饰作用。这个例子是设计推演，未生成新作品。

[CHI 2024 的设计固着实验](https://qiushi-zhou.github.io/PDF/CHI-2024-AI.pdf)在 60 人的创意任务中观察到，使用生成图像的一组更受初始样例约束，想法数量、差异和原创性也较低。果铃不能据此断言参考必然有害。更合理的设计是先允许作者用本题素材起稿，按需提取参考里一个关系，例如“遮住一半后观众才能猜到”或“换数时保持比较轴”，不连带迁移题材、色板和图标。在已有原稿上检验借入一项关系的效果，见 [Loam 的实证](retain.md)。

## 谁能识别好稿

[Girotra 等的创意生成与选择研究](https://faculty.wharton.upenn.edu/wp-content/uploads/2012/04/Girotra-Terwiesch-Ulrich-%28MS-2010%29.pdf)观察到，分开构思再合议可改善优质想法供给，两种组织形式甄选佳作的能力仍有限。软件若只评最高候选，会把作者并未选中的结果计入能力。本次[分开记录履约与偏好](choice.md)，后续需要另外记录作者最终交稿与独立盲评排名的差距。软件可说明某个候选改框会失联，不能依此把候选删掉。

## 哪些工作适合交给确定性代码

- [Inkscape Bend Path 源码](https://inkscape.gitlab.io/inkscape/doxygen/lpe-bendpath_8cpp_source.html)先按弧长表示路径，再从切线得到单位法线，把原图沿路径变换。作者改引导路径时效果可重算。果铃的[曲线实验](curves.md)只实现母形采样、转角和尺寸等局部变换，未做连续形变。急弯会重叠，熟练作者已有循环时节约也很小。
- [Penpot 的实例覆盖](https://help.penpot.app/user-guide/design-systems/components/#component-overrides)允许实例保留局部修改而继续继承其他属性。果铃的对应问题是借用下方间距时保留本稿宽度与水平中心。这里用一次性复制关系即可，不必引入持续同步的主组件。
- [Manim 的 TransformMatchingTex](https://docs.manim.community/en/stable/reference/manim.animation.transform_matching_parts.TransformMatchingTex.html)按匹配键在表达式间寻找延续部分，还允许指定对应关系。在果铃中若两稿已有共同对象，可直接沿用原对象身份。如果只同名而含义不同，自动配对会改错。原型用真实点击规则找触发者和目标，不能从任意两份作品推断这种对应。

**研究结论**　优先让作者用自己已有的材料试一个有明确内容后果的变化，能采纳一部分，也能保留手绘和反常选择。小函数、模板、自动排名和长篇审美提示都需要单独证明自己带来的净收益。
