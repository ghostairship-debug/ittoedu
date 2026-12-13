# 玻璃里的闪电 · 光印版

[离线试玩修订版](玻璃里的闪电·底片修订版.html) · [修订版果铃工程](玻璃里的闪电·底片修订版.glx) · [视觉与交互策划](../02-视觉与动效重做策划.md)

拖蓝点改变光束方向。看到全反射后，点「放入挡片」再尝试第一次曝光。拖动折射片，或直接切换「盖住反射点」和「错开反射点」，用同一角度比较右侧落点。固定位置后留第二次曝光。把副片放进上方或下方的空位，先对准直行光 A，再转半透片，让另一束到达 B。暗房显出深炭色的透光底片和银色轨迹，点「比较加液前后」可以直接叠看片。叠片和分界保留在当前播放会话，可从光纤尾声返回。 [此前光印版](玻璃里的闪电·光印版.html)

群青和暖赭用来区分画面的光迹。折射、漏光和分光落点来自二维求解。显影、脉冲时间和接触印样经过演示处理。可开启声音，减少动态偏好下保留同样的布置和比较能力。 [模型出处](../README.md)

片头、连续工作间和原理尾声是三张正式 Slides。片头和工作间各有可编辑 Source，尾声标题与原理文字由独立果铃对象承载。物理解算从正式版沿用，纸面、光迹、输入及暗房程序在 [src](src/) 内。仓库根目录可以重组到独立目录。

```powershell
node docs/creative-production/works/light-boundary/production/rework/src/make-studio.mjs output/light-print-rebuild/studio.html
node docs/creative-production/works/light-boundary/production/rework/src/assemble.mjs output/light-print-rebuild/studio.html output/light-print-rebuild/delivery
```
