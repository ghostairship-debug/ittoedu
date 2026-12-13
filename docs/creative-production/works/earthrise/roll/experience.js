(() => {
  const byId = (name) => document.getElementById(name);
  const query = (selector) => [...document.querySelectorAll(selector)];
  const source = Object.fromEntries(query('[data-asset]').map(node => [node.dataset.asset, node]));
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const duration = 660;
  const ease = 'cubic-bezier(.22,.77,.21,1)';
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const frames = {
    2502: { asset: 'w2502', window: 5, time: '075:47:42.367', label: '5 号窗 · 拍下黑白照片的时刻', summary: '安德斯从 5 号窗拍下黑白地出。重建画面中，地球刚刚露出月缘。' },
    3541: { asset: 'w3541', window: 5, time: '075:48:17', label: '5 号窗 · 地球已离开视野', summary: '地球离开了 5 号窗。舱外重建表明，此刻它仍在月缘上方。' },
    3961: { asset: 'w3961', window: 3, time: '075:48:31', label: '3 号窗 · 洛弗尔重新看见地球', summary: '洛弗尔从 3 号舱门窗再度看见地球。随着飞船转动，可见地球的窗发生了变化。' },
    4224: { asset: 'w4224', window: 4, time: '075:48:39.767', label: '4 号窗 · 首幅彩照对应的重建', summary: '安德斯从 4 号窗取景。再向前一步，查看这次曝光留下的彩色档案。' }
  };
  const chapters = {
    start: { context: '阿波罗 8 号 · 绕月第 4 圈', kicker: '24 DEC 1968 / LUNAR ORBIT',
      lines: ['地球从', '一扇窗消失'], lead: '威廉·安德斯从月缘上看见了地球。拍完第一张黑白照片后，他再望向 5 号窗，却以为错过了。',
      primary: '进入 5 号窗', secondary: '看看第一张黑白底片' },
    field: { context: '075:48:17 · 暂停任务时钟', kicker: 'SAME SECOND / TWO VIEWS',
      lines: ['是月缘，', '还是窗缘？'], lead: '把窗缘向左移，看原本被遮住的区域。再拨到同一秒的舱外，核对地球和月缘的位置。',
      primary: '先移开窗缘', secondary: '直接追踪窗号' },
    roll: { context: '绕月第 4 圈 · 随飞船滚转', kicker: 'APOLLO 8 / PHOTO SEQUENCE',
      lines: ['地球', '换了一扇窗'], lead: '同一秒的两幅画面说明地球此刻仍在月缘上方。向前拨时钟，看看它如何先后出现在 3 号窗和 4 号窗。',
      primary: '跟到下一个窗号', secondary: '回同秒调查' },
    photo: { context: '约 075:48:40 · 首幅彩色地出', kicker: 'AS08-14-2383 / WILLIAM ANDERS',
      lines: ['首幅彩色', '地出'], lead: '窗框以外，地球悬在月面之上。1968 年 12 月 24 日，安德斯从 4 号窗拍下这张彩照。',
      primary: '打开影像档案', secondary: '回看拍摄前的重建' },
    archive: { context: '阿波罗 8 号 · 摄影档案', kicker: 'CONTACT SHEET / 24 DEC 1968',
      lines: ['把这一秒', '带回来'], lead: '向左揭开纸页，看三张地出照片。你留下的证据也在这里，点一下就能回到取景位置。',
      primary: '揭开档案封页', secondary: '返回首幅彩照' }
  };
  const presets = {
    window: { x: 0, y: .465, w: .29, h: .32 },
    exterior: { x: .525, y: .235, w: .24, h: .325 }
  };
  const findings = {
    window: { name: '原窗缘之外', asset: 'w3541', marks: [[.018, .588], [.242, .619]], text: '地球已经到了 5 号窗的左边界之外。虚线保留原窗缘的位置。' },
    exterior: { name: '月缘上方', asset: 'outside', marks: [[.617, .345], [.621, .477]], text: '同一秒的舱外重建中，地球与月缘之间还有空隙。' }
  };
  const prints = [
    { asset: 'first', caption: 'AS08-13-2329 · 第一张，黑白 · 5 号窗 · NASA / 威廉·安德斯（SVS 配准）' },
    { asset: 'color', caption: 'AS08-14-2383 · 首幅彩色 · 4 号窗 · NASA / 威廉·安德斯' },
    { asset: 'third', caption: 'AS08-14-2384 · 第二幅彩色 · NASA / 威廉·安德斯（SVS 配准）' }
  ];
  const motion = new Map();
  const crops = { window: { ...presets.window }, exterior: { ...presets.exterior } };
  const evidence = new Map();
  const work = byId('work');
  const title = byId('scene-title');
  const plot = byId('plot');
  const shot = byId('shot');
  const outgoing = byId('outgoing');
  const rimSet = byId('rim-set');
  const exterior = byId('exterior');
  const cropBox = byId('crop-box');
  const paper = byId('paper');
  const range = byId('view-range');
  const note = byId('field-note');
  const voice = byId('voice');
  const film = byId('film');
  const shutter = byId('shutter');
  const proofCanvas = byId('archive-crop');
  let section = 'start';
  let frame = 2502;
  let view = 0;
  let aperture = 0;
  let paperProgress = 0;
  let activeEvidence = null;
  let referenceMarked = false;
  let compared = false;
  let runningView = 0;
  let runningPaper = 0;

  const src = (key) => source[key].src;

  function animate(node, frames, options) {
    motion.get(node)?.cancel();
    if (reduce.matches) return Promise.resolve(true);
    const animation = node.animate(frames, { easing: ease, ...options });
    motion.set(node, animation);
    return animation.finished.then(() => {
      if (motion.get(node) === animation) motion.delete(node);
      return true;
    }, () => false);
  }

  function stopAnimation(node) {
    motion.get(node)?.cancel();
    motion.delete(node);
  }

  function label(name, description, time) {
    byId('source-type').textContent = name;
    byId('view-title').textContent = description;
    byId('timecode').textContent = time;
  }

  function showFrame(id, shouldAnimate) {
    const next = frames[id];
    const lastFrame = frame;
    frame = id;
    stopAnimation(outgoing);
    if (shouldAnimate && !reduce.matches && shot.src !== src(next.asset)) {
      outgoing.src = shot.src;
      outgoing.hidden = false;
      const direction = id > lastFrame ? 1 : -1;
      const edge = direction > 0 ? 'inset(0 0 0 100%)' : 'inset(0 100% 0 0)';
      animate(outgoing, [
        { clipPath: 'inset(0)', transform: 'scale(1)' },
        { clipPath: edge, transform: 'scale(1.045)' }
      ], { duration: 560 }).then(complete => {
        if (complete) outgoing.hidden = true;
      });
    } else {
      outgoing.hidden = true;
    }
    shot.src = src(next.asset);
    shot.alt = 'NASA 重建：' + next.label;
    rimSet.hidden = next.window === 3;
    rimSet.style.clipPath = '';
    rimSet.style.transform = '';
    byId('rim').src = src(next.window === 4 ? 'rim4' : 'rim5');
    label('NASA SVS 重建', next.label, next.time);
    byId('time-summary').textContent = next.summary;
    for (const button of query('[data-frame]')) button.setAttribute('aria-pressed', String(Number(button.dataset.frame) === id));
    if (section === 'roll') {
      byId('forward').firstElementChild.textContent = id === 4224 ? '看这次曝光留下的照片' : '跟到下一个窗号';
    }
  }

  function updateAudio() {
    voice.pause();
    const available = section === 'field' || section === 'roll';
    byId('transcript').hidden = !available;
    if (!available) return;
    const isField = section === 'field';
    voice.src = src(isField ? 'missed' : 'film');
    byId('transcript-copy').querySelector('q').textContent = isField ? '我想我们错过了。' : '快，把彩色胶卷给我。';
    byId('transcript-copy').querySelector('span').textContent = isField ? '安德斯 · 舱内录音译文' : '换胶卷对话 · 约 075:47:46 · 舱内录音译文';
  }

  function setSection(next, { focus = true, restore = null } = {}) {
    const previous = section;
    section = next;
    work.dataset.scene = next;
    const page = chapters[next];
    const navScene = next === 'photo' ? 'roll' : next;
    for (const button of query('.sections [data-section]')) {
      if (button.dataset.section === navScene) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
    byId('context').textContent = page.context;
    byId('kicker').textContent = page.kicker;
    title.replaceChildren(page.lines[0], document.createElement('br'), page.lines[1]);
    byId('lead').textContent = page.lead;
    byId('forward').firstElementChild.textContent = page.primary;
    byId('aside-action').textContent = page.secondary;
    byId('aside-action').hidden = !page.secondary;
    byId('lab').hidden = next !== 'field';
    byId('roll-controls').hidden = next !== 'roll';
    byId('archive-panel').hidden = next !== 'archive';
    const peelIntoArchive = next === 'archive' && previous !== 'archive' && !reduce.matches;
    plot.hidden = next === 'archive' && !peelIntoArchive;
    archiveVisibility(next === 'archive');
    ++runningView;
    ++runningPaper;
    fieldVisibility(false);
    exterior.hidden = true;
    if (!peelIntoArchive) film.hidden = true;
    stopAnimation(film);
    stopAnimation(shutter);
    shutter.style.background = '';
    shutter.style.clipPath = '';
    referenceMarked = false;
    renderTray();
    updateAudio();
    if (focus) title.focus({ preventScroll: true });

    if (next === 'start') {
      showFrame(2502, previous !== next);
    } else if (next === 'field') {
      showFrame(3541, previous !== next);
      if (restore) {
        crops[restore.kind] = { ...restore.region };
        activeEvidence = restore.kind;
      }
      aperture = restore?.kind === 'window' ? 1 : previous === 'field' ? aperture : 0;
      updateView(restore?.kind === 'exterior' ? 1 : 0);
      note.textContent = restore
        ? '已回到你留下的裁片。任务时刻 075:48:17，原视角与取景范围已恢复。'
        : '检查 5 号窗的边界，再拉到舱外。任务时钟停在同一秒。';
    } else if (next === 'roll') {
      const nextFrame = previous === 'photo' ? 4224 : 3541;
      showFrame(nextFrame, previous !== next);
      if (evidence.size) {
        const first = findings[activeEvidence ?? evidence.keys().next().value];
        byId('lead').textContent = '你留下了「' + first.name + '」的画面。两种视角共同说明，地球仍在月缘上方。再沿时钟看它出现在哪扇窗。';
      }
    } else if (next === 'photo') {
      showFrame(4224, false);
      void exposeColor();
    } else {
      byId('archive-panel').inert = false;
      label('史料档案', '三张地出照片与取证记录', '1968.12.24');
      refreshArchive();
      renderPaper(paperProgress);
      if (peelIntoArchive) {
        void animate(byId('archive-panel'), [
          { clipPath: 'polygon(100% 24%, 100% 0, 100% 100%, 100% 100%)', transform: 'scale(.98)' },
          { clipPath: 'polygon(0% 2%,100% 0,100% 100%,0% 100%)', transform: 'scale(1)' },
          { clipPath: 'polygon(0% 0%,100% 0,100% 100%,0% 100%)', transform: 'scale(1)' }
        ], { duration: 790 }).then(complete => {
          if (complete && section === 'archive') {
            plot.hidden = true;
            film.hidden = true;
          }
        });
      }
    }
  }

  function archiveVisibility(active) {
    if (active) return;
    byId('archive-panel').inert = true;
    paper.hidden = true;
    stopAnimation(byId('archive-panel'));
  }

  function setAperture(value) {
    aperture = clamp(value, 0, 1);
    updateView(view);
  }

  function displayCrop(kind) {
    const region = crops[kind];
    cropBox.style.left = region.x * 100 + '%';
    cropBox.style.top = region.y * 100 + '%';
    cropBox.style.width = region.w * 100 + '%';
    cropBox.style.height = region.h * 100 + '%';
    const pair = byId('target-pair');
    pair.hidden = !referenceMarked;
    for (const [index, [x, y]] of findings[kind].marks.entries()) {
      pair.children[index].style.left = x * 100 + '%';
      pair.children[index].style.top = y * 100 + '%';
    }
  }

  function fieldVisibility(active) {
    for (const name of ['view-fold', 'old-edge', 'aperture-button', 'crop-box', 'target-pair']) byId(name).hidden = !active;
  }

  function updateView(value) {
    view = clamp(value, 0, 1);
    range.value = String(Math.round(view * 100));
    const windowVisible = view < .015;
    const exteriorVisible = view > .985;
    if (exteriorVisible) compared = true;
    const kind = exteriorVisible ? 'exterior' : 'window';
    const guide = windowVisible && aperture >= .96 || exteriorVisible;
    exterior.hidden = view <= 0;
    exterior.style.clipPath = 'inset(0 0 0 ' + (100 - view * 100) + '%)';
    byId('exterior-shot').style.transform = reduce.matches ? '' : 'scale(' + (1 + .075 * (1 - view)) + ') translateX(' + ((1 - view) * 4) + '%)';
    byId('exterior-shot').style.transformOrigin = '61.7% 34.5%';
    rimSet.style.clipPath = 'inset(0 0 0 ' + aperture * 24 + '%)';
    rimSet.style.transform = reduce.matches ? '' : 'translateX(' + (-view * 4) + '%) scale(' + (1 + view * .06) + ')';
    const fold = byId('view-fold');
    fold.hidden = windowVisible || exteriorVisible || reduce.matches;
    fold.style.left = (100 - view * 100) + '%';
    byId('old-edge').hidden = !windowVisible || aperture < .05;
    byId('aperture-button').hidden = !windowVisible;
    byId('aperture-button').style.left = (24 - aperture * 16) + '%';
    byId('widen').hidden = !windowVisible;
    byId('widen').type = 'button';
    byId('widen').textContent = aperture < .5 ? '移开窗缘' : '合回窗缘';
    byId('aperture-button').setAttribute('aria-label', aperture < .5 ? '移开原窗缘的分析遮挡' : '合回原窗缘的分析遮挡');
    cropBox.hidden = !guide;
    byId('suggest').hidden = !guide;
    byId('save-proof').hidden = !guide;
    if (guide) displayCrop(kind);
    else byId('target-pair').hidden = true;
    const type = windowVisible ? '5 号窗' : exteriorVisible ? '舱外' : '同秒视角切换';
    byId('forward').firstElementChild.textContent = compared ? '继续沿窗号追踪'
      : windowVisible && aperture < .96 ? '先移开窗缘' : '看同秒舱外';
    range.setAttribute('aria-valuetext', type);
    byId('range-value').textContent = type;
    byId('view-window').setAttribute('aria-pressed', String(windowVisible));
    byId('view-exterior').setAttribute('aria-pressed', String(exteriorVisible));
    const message = windowVisible
      ? aperture < .05 ? '5 号窗 · 地球已离开视野' : '5 号窗 · 原窗缘分析'
      : exteriorVisible ? '舱外 · 地球仍在月缘上方' : '原窗与舱外 · 同一任务时刻';
    label('NASA SVS 重建', message, frames[3541].time);
  }

  function tween(start, end, length, render, current) {
    if (reduce.matches || start === end) {
      render(end);
      return;
    }
    const begin = performance.now();
    function tick(now) {
      if (!current()) return;
      const fraction = clamp((now - begin) / length, 0, 1);
      const curved = 1 - (1 - fraction) ** 3;
      render(start + (end - start) * curved);
      if (fraction < 1) requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  function selectView(value) {
    const run = ++runningView;
    referenceMarked = false;
    const isCurrent = () => run === runningView && section === 'field';
    tween(view, value, duration, updateView, isCurrent);
    note.textContent = value === 1 ? findings.exterior.text : '移开窗缘，核对地球在窗框哪一侧。';
  }

  function toggleAperture() {
    const end = aperture < .5 ? 1 : 0;
    const run = ++runningView;
    referenceMarked = false;
    tween(aperture, end, 490, setAperture, () => run === runningView && section === 'field');
    note.textContent = end ? findings.window.text : '窗缘已合回。还可以拉到舱外，核对同一秒的地球。';
  }

  function drawCrop(canvas, proof) {
    const archiveImage = source[findings[proof.kind].asset];
    const draw = () => {
      const { x, y, w, h } = proof.region;
      const { naturalWidth, naturalHeight } = archiveImage;
      if (!naturalWidth || !naturalHeight) return;
      const ctx = canvas.getContext('2d');
      const width = w * naturalWidth;
      const height = h * naturalHeight;
      const scale = Math.min(canvas.width / width, canvas.height / height);
      ctx.fillStyle = '#090a09';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(archiveImage, x * naturalWidth, y * naturalHeight, width, height,
        (canvas.width - width * scale) / 2, (canvas.height - height * scale) / 2, width * scale, height * scale);
    };
    if (archiveImage.complete) draw();
    else archiveImage.addEventListener('load', draw, { once: true });
  }

  function renderTray() {
    const tray = byId('tray');
    tray.replaceChildren();
    tray.hidden = !evidence.size || section === 'archive' || section === 'start';
    for (const proof of evidence.values()) {
      const button = document.createElement('button');
      const canvas = document.createElement('canvas');
      const text = document.createElement('span');
      button.type = 'button';
      button.className = 'proof';
      button.dataset.proof = proof.kind;
      canvas.width = 124;
      canvas.height = 79;
      canvas.setAttribute('aria-hidden', 'true');
      text.textContent = '回看 · ' + findings[proof.kind].name;
      button.append(canvas, text);
      button.addEventListener('click', () => setSection('field', { restore: proof }));
      tray.append(button);
      drawCrop(canvas, proof);
    }
  }

  function capture() {
    const kind = view >= .985 ? 'exterior' : 'window';
    activeEvidence = kind;
    const proof = { kind, frame: 3541, region: { ...crops[kind] } };
    evidence.set(kind, proof);
    renderTray();
    const thumb = document.querySelector('[data-proof="' + kind + '"] canvas');
    void animate(cropBox, [
      { boxShadow: 'inset 0 0 0 1px #d9edc400' },
      { boxShadow: 'inset 0 0 0 2px #d9edc4bf', offset: .26 },
      { boxShadow: 'inset 0 0 0 1px #d9edc400' }
    ], { duration: 320 });
    void animate(thumb, [
      { clipPath: 'inset(0 100% 0 0)' },
      { clipPath: 'inset(0)' }
    ], { duration: 410, delay: 125 });
    const { x, y, w, h } = proof.region;
    const containsMarks = findings[kind].marks.every(([px, py]) => x <= px && px <= x + w && y <= py && py <= y + h);
    note.textContent = containsMarks
      ? '已留下「' + findings[kind].name + '」的裁片。另一视角可补齐证据，也可继续追踪窗号。'
      : '已留下你选的裁片。想同时看地球和' + (kind === 'window' ? '原窗缘' : '月缘') + '，可用「标出参照」再取景。';
  }

  function showPrint(index) {
    const info = prints[index];
    const photo = byId('print-image');
    const dialog = byId('print-dialog');
    photo.src = src(info.asset);
    photo.alt = info.caption;
    byId('print-caption').textContent = info.caption;
    dialog.showModal();
    void animate(photo, [
      { transform: 'translateY(12px) scale(.95)', clipPath: 'inset(10% 5%)' },
      { transform: 'none', clipPath: 'inset(0)' }
    ], { duration: 400 });
  }

  async function exposeColor() {
    film.hidden = true;
    const photo = byId('film-photo');
    photo.src = src('color');
    photo.alt = '威廉·安德斯拍摄的首幅彩色地出照片，地球位于远处月缘上方';
    if (!reduce.matches) {
      shutter.style.background = '#050605';
      const completed = await animate(shutter, [
        { clipPath: 'inset(50% 0 50% 0)' },
        { clipPath: 'inset(0)', offset: .39 },
        { clipPath: 'inset(0)' }
      ], { duration: 320 });
      if (!completed || section !== 'photo') return;
      shutter.style.clipPath = 'inset(0)';
    }
    film.hidden = false;
    label('NASA 档案原照', 'AS08-14-2383 · 威廉·安德斯 摄', '约 075:48:40');
    if (reduce.matches) return;
    const clear = await animate(shutter, [
      { clipPath: 'inset(0)' },
      { clipPath: 'inset(50% 0 50% 0)' }
    ], { duration: 520 });
    if (clear) {
      shutter.style.background = '';
      shutter.style.clipPath = '';
    }
  }

  function refreshArchive() {
    const proof = evidence.get(activeEvidence);
    proofCanvas.hidden = !proof;
    byId('archive-fallback').hidden = Boolean(proof);
    byId('archive-proof-label').textContent = proof
      ? '回到我的裁片 · ' + findings[proof.kind].name + ' ↗'
      : '返回同秒取证 ↗';
    if (proof) drawCrop(proofCanvas, proof);
  }

  function renderPaper(value) {
    paperProgress = clamp(value, 0, 1);
    paper.hidden = paperProgress === 1 || section !== 'archive';
    if (!paper.hidden) window.drawEarthrisePaper?.(paper, paperProgress);
    byId('paper-grip').lastElementChild.textContent = paperProgress === 1 ? '合回封页' : '揭开档案封页';
    byId('forward').firstElementChild.textContent = paperProgress === 1 ? '回到取证现场' : '揭开档案封页';
    const detail = byId('return-proof').parentElement;
    detail.inert = paperProgress < 1;
    if (paperProgress > 0 && paperProgress < 1) {
      byId('paper-grip').style.right = (5 + paperProgress * 61) + '%';
    } else {
      byId('paper-grip').style.right = '';
    }
  }

  function setPaper(end) {
    const run = ++runningPaper;
    tween(paperProgress, end, 880, renderPaper, () => run === runningPaper && section === 'archive');
  }

  function drag(node, { start, move, end, activate }) {
    let action;
    let ignoreClickUntil = 0;
    node.addEventListener('pointerdown', event => {
      if (event.button !== 0 || action) return;
      action = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: start(), moved: false };
      node.setPointerCapture(event.pointerId);
    });
    node.addEventListener('pointermove', event => {
      if (action?.id !== event.pointerId) return;
      const dx = event.clientX - action.x;
      const dy = event.clientY - action.y;
      if (!action.moved && Math.hypot(dx, dy) < 4) return;
      action.moved = true;
      move(action.origin, dx, dy);
    });
    function finish(event, cancelled) {
      if (action?.id !== event.pointerId) return;
      const { moved, origin } = action;
      action = null;
      if (moved || cancelled) {
        ignoreClickUntil = performance.now() + 350;
        end?.(origin, cancelled);
      }
    }
    node.addEventListener('pointerup', event => finish(event, false));
    node.addEventListener('pointercancel', event => finish(event, true));
    node.addEventListener('click', (event) => {
      if (event.detail && performance.now() < ignoreClickUntil) return;
      activate?.();
    });
  }

  function moveCrop(kind, original, dx, dy) {
    const r = crops[kind];
    r.x = clamp(original.x + dx, 0, 1 - r.w);
    r.y = clamp(original.y + dy, 0, 1 - r.h);
    displayCrop(kind);
  }

  drag(byId('aperture-button'), {
    start: () => { ++runningView; return aperture; },
    move: (previous, dx) => setAperture(previous - dx / Math.max(46, plot.clientWidth * .16)),
    end: (previous, cancelled) => {
      setAperture(cancelled ? previous : aperture > .48 ? 1 : 0);
      if (aperture === 1) note.textContent = findings.window.text;
    },
    activate: toggleAperture
  });
  drag(cropBox, {
    start: () => { const kind = view >= .985 ? 'exterior' : 'window'; return { kind, region: { ...crops[kind] } }; },
    move: ({ kind, region }, dx, dy) => moveCrop(kind, region, dx / plot.clientWidth, dy / plot.clientHeight),
    end: ({ kind, region }, cancelled) => { if (cancelled) moveCrop(kind, region, 0, 0); }
  });
  cropBox.addEventListener('keydown', event => {
    const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!direction) return;
    event.preventDefault();
    const kind = view >= .985 ? 'exterior' : 'window';
    const step = event.shiftKey ? .025 : .008;
    moveCrop(kind, { ...crops[kind] }, direction[0] * step, direction[1] * step);
  });
  drag(byId('paper-grip'), {
    start: () => { ++runningPaper; return paperProgress; },
    move: (previous, dx) => renderPaper(previous - dx / (byId('archive-panel').clientWidth * .72)),
    end: (previous, cancelled) => setPaper(cancelled ? previous : paperProgress > .34 ? 1 : 0),
    activate: () => setPaper(paperProgress === 1 ? 0 : 1)
  });
  new ResizeObserver(() => {
    if (section === 'archive' && paperProgress !== 1) renderPaper(paperProgress);
  }).observe(byId('camera'));

  for (const button of query('[data-section]')) button.addEventListener('click', () => {
    const next = button.dataset.section;
    if (next !== section) setSection(next);
  });
  for (const button of query('[data-frame]')) button.addEventListener('click', () => showFrame(Number(button.dataset.frame), true));
  for (const button of query('[data-print]')) button.addEventListener('click', () => showPrint(Number(button.dataset.print)));

  byId('sources-open').addEventListener('click', () => byId('sources').showModal());
  byId('view-window').addEventListener('click', () => selectView(0));
  byId('view-exterior').addEventListener('click', () => selectView(1));
  byId('widen').addEventListener('click', toggleAperture);
  byId('save-proof').addEventListener('click', capture);
  byId('suggest').addEventListener('click', () => {
    const kind = view >= .985 ? 'exterior' : 'window';
    referenceMarked = true;
    crops[kind] = { ...presets[kind] };
    displayCrop(kind);
    note.textContent = findings[kind].text;
  });
  range.addEventListener('input', () => {
    ++runningView;
    referenceMarked = false;
    updateView(Number(range.value) / 100);
  });
  range.addEventListener('change', () => {
    note.textContent = view > .985 ? findings.exterior.text
      : view < .015 ? '移开窗缘，核对地球在窗框哪一侧。' : '继续向任一端拨动，查看完整视角与取景范围。';
  });

  byId('return-proof').addEventListener('click', () => setSection('field', { restore: evidence.get(activeEvidence) }));
  byId('forward').addEventListener('click', () => {
    if (section === 'start') setSection('field');
    else if (section === 'field') {
      if (compared) setSection('roll');
      else if (view < .015 && aperture < .96) toggleAperture();
      else selectView(1);
    }
    else if (section === 'roll' && frame === 4224) setSection('photo');
    else if (section === 'roll') {
      const order = [2502, 3541, 3961, 4224];
      showFrame(order[order.indexOf(frame) + 1], true);
    } else if (section === 'photo') setSection('archive');
    else if (paperProgress < 1) setPaper(1);
    else setSection('field', { restore: evidence.get(activeEvidence) });
  });
  byId('aside-action').addEventListener('click', () => {
    if (section === 'start') showPrint(0);
    else if (section === 'field') setSection('roll');
    else if (section === 'roll') setSection('field', { restore: evidence.get(activeEvidence) });
    else if (section === 'photo') setSection('roll');
    else if (section === 'archive') setSection('photo');
  });
  byId('audio-button').addEventListener('click', () => {
    if (voice.paused) void voice.play().catch(() => { byId('audio-label').textContent = '舱音读取失败，可阅读译文'; });
    else voice.pause();
  });
  function audioStatus() {
    const active = !voice.paused && !voice.ended;
    byId('audio-button').setAttribute('aria-pressed', String(active));
    byId('audio-label').textContent = active ? '暂停舱内实录' : '播放舱内实录';
    byId('audio-button').firstElementChild.textContent = active ? 'Ⅱ' : '▷';
  }
  for (const event of ['play', 'pause', 'ended']) voice.addEventListener(event, audioStatus);
  setSection('start', { focus: false });
})();
