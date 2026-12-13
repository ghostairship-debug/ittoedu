# 玻璃里的闪电 · 正式版

[离线试玩](玻璃里的闪电·正式版.html) · [果铃 Slides 工程](玻璃里的闪电·正式版.glx) · [创作策划](01-创作策划.md)

把光留在玻璃里，绕过挡片，留下第一道曝光。折射液沿你实际用过的界面铺开，光路会在液面经过反射点时改变。再送一束光，用半透片把第三束分给两片感光材料。暗房里的底片叠印了三次实际运行的结果，可逐层比较。到达尾声后也可以回到当前的底片。

亮环改方向，左侧发射头可沿导轨上下移动。分光时拖紫色手柄。方向键可微调发射头，A / D 调半透片。声音由右上角开启，三种色调分别标识三次曝光。作品遵循系统的减少动态效果偏好。

## 内容和模型

玻璃折射率取 1.50，折射液取 1.47。二维光线在界面的折射由斯涅尔定律计算，反射强度采用未偏振光的菲涅耳模型。半透片近似为无厚度的 50:50 分光元件。脉冲速度、液体铺展和底片冲洗经过演示处理，底片记录模拟路径。 [OpenStax 全反射](https://openstax.org/books/university-physics-volume-3/pages/1-4-total-internal-reflection) · [Thorlabs 分光元件比较](https://www.thorlabs.com/images/TabImages/Beamsplitter_Performance_Lab_Fact.pdf)

片头、仪器材质、个人底片和声音由程序原创绘制或合成。光与材料的构图参考了摄影师让光直接接触感光纸形成的摄影实验。 [大都会艺术博物馆藏《Fotogramm》](https://www.metmuseum.org/art/collection/search/265200)

## 继续编辑

正式工程有片头、连续实验台与暗房、光纤尾声三页。前两页分别是可编辑 HTML Source，尾声的标题、说明、标注和返回按钮是独立果铃对象，光纤剖面为单独 Source。实验台里的光学计算、分光件、脉冲、暗房、声音和互动分别位于 [src](src/)。返回实验时保留当前播放会话中的底片，重开作品时从片头开始。

从仓库根目录使用现有果铃依赖与 Electron 工具重新导出。

```powershell
node docs/creative-production/works/light-boundary/production/src/make-stage.mjs output/light-boundary-rebuild/stage.html
node docs/creative-production/works/light-boundary/production/src/assemble.mjs output/light-boundary-rebuild/stage.html output/light-boundary-rebuild/final
```
