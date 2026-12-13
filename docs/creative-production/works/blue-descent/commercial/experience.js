(() => {
  'use strict';

  const get = id => document.getElementById(id);
  const all = selector => Array.from(document.querySelectorAll(selector));
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const mix = (from, to, weight) => from + (to - from) * weight;
  const setText = (target, text) => { if (target.textContent !== text) target.textContent = text; };
  const waypoints = ['surface', 'fish', 'snow', 'vent', 'evidence'];
  const depths = { surface: 0, fish: 600, snow: 1700, vent: 3290, evidence: 4000 };
  const stageLabels = {
    surface: '海面 · 情境影像',
    fish: '暮光带 · 观察模型',
    snow: '暗海 · 颗粒追踪',
    vent: '热液循环 · 过程示意',
    evidence: '潜航终点 · 组合路线',
  };
  const archives = {
    vent: { chapter: 'vent', label: 'NOAA 档案 · 黑烟囱 · 约 3290 m' },
    worms: { chapter: 'vent', label: 'NOAA 档案 · 管虫 · 约 2560 m', element: 'worms-photo' },
    jelly: {
      chapter: 'evidence', label: 'NOAA 档案 · Crossota · 约 3700 m', element: 'jelly-video',
      credit: '2016 马里亚纳 · Enigma Seamount · 约 3700 米。无声选段，颜色随潜器照明变化。NOAA Ocean Exploration。',
      source: 'https://www.noaa.gov/stories/beauty-in-motion-jellyfish-thats-turning-heads',
    },
    rov: {
      chapter: 'evidence', label: 'NOAA 档案 · Deep Discoverer · 4755 m', element: 'rov-photo',
      credit: 'Deep Discoverer 照亮 4755 米深的断层壁。NOAA Ocean Exploration · 2025 Beyond the Blue。',
      source: 'https://oceanexplorer.noaa.gov/multimedia/deep-discoverer/',
    },
  };
  const fates = {
    eat: { title: '被动物吃掉', start: '摄食者接近时，颗粒上的有机物可被转入动物体内。', end: '颗粒已进入摄食者，部分有机物可以向食物网传递。' },
    break: { title: '被微生物分解', start: '微生物分解这粒有机物，颗粒会逐步消散。', end: '颗粒已分解，有机物的一部分被微生物利用和转化。' },
    sink: { title: '继续沉降', start: '它在这一段没有被截留，还能把有机物带向更深处。', end: '颗粒继续向下，可能在下一段水层或海底被利用。' },
  };
  const ventSteps = [
    '冷海水沿海底岩石的裂隙下渗。',
    '海水在深处受热并与岩石反应，携带溶解物质。',
    '热液从开口涌出，与周围冷海水相遇。析出的矿物形成羽流。',
  ];
  const evidenceReplies = {
    image: '更清晰的照片能帮助辨认管虫和位置；追溯有机物来源还需要样本。',
    flow: '羽流高度可以描述热液活动的一部分；要找碳的来源，可以取样检测。',
    sample: '管虫和水样可为检查共生微生物、化学物质和碳来源提供线索。再与不同热液条件下的样本对比，能让解释更扎实。',
  };

  const stage = get('stage');
  const stageWindow = get('stage-window');
  const sections = Object.fromEntries(waypoints.map(id => [id, get(id)]));
  const navigation = all('.chapter-nav [data-jump]');
  const depthInput = get('dive-depth');
  const depthNumber = get('depth-number');
  const zoneText = get('stage-zone');
  const viewportTitle = get('viewport-title');
  const fishCanvas = get('fish-visual');
  const fishTarget = get('fish-target');
  const fishAngle = get('fish-angle');
  const topLight = get('top-light');
  const bellyLight = get('belly-light');
  const snowTarget = get('snow-target');
  const trackSnow = get('track-snow');
  const pauseSnow = get('pause-snow');
  const snowButtons = all('[data-fate]');
  const ventButtons = all('[data-vent-step]');
  const archiveView = get('archive-visual');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const mobile = matchMedia('(max-width: 48rem)');
  const sound = window.createDiveSound();
  const soundToggle = get('sound-toggle');
  const storageKey = 'blue-descent.field-journal.v1';
  const journal = { snow: [], fish: null, plume: false };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (saved && Array.isArray(saved.snow)) journal.snow = saved.snow.filter(key => Object.hasOwn(fates, key));
    if (saved && saved.fish && ['angle', 'top', 'belly'].every(key => Number.isFinite(saved.fish[key]))) {
      journal.fish = { angle: clamp(saved.fish.angle, -1, 1), top: clamp(saved.fish.top, 0, 1), belly: clamp(saved.fish.belly, 0, 1) };
    }
    journal.plume = saved?.plume === true;
  } catch { /* The journal stays available in the active workbench preview when storage is unavailable. */ }

  function saveJournal() {
    try { localStorage.setItem(storageKey, JSON.stringify(journal)); } catch { /* An opaque authoring frame may deny storage. */ }
    renderJournal();
  }

  const state = {
    depth: 0, targetDepth: 0, active: 'surface', paused: false,
    particleProgress: 0, particleChoice: null, particleTracked: false,
    light: 0.58, diverAngle: -0.72, transition: null, ventStep: 0, archive: null,
  };
  const fish = {
    angle: journal.fish?.angle ?? -0.72, top: journal.fish?.top ?? 0.58, belly: journal.fish?.belly ?? 0.12,
  };
  const renderedFish = { ...fish };
  let camera = null;
  let ventArchive = null;
  let evidenceArchive = null;
  let plumemark = journal.plume;
  let scrollLockUntil = 0;
  let depthEditing = false;
  let displayedDepth = -1;
  let archiveAnimation = null;
  let lastFrame = 0;
  let visualRequest = 0;
  let scrollRequest = 0;
  let fishDrag = null;
  let particleFinished = false;
  let lastFishOpacity = '';
  let soundWanted = false;
  let soundSuppressed = false;

  const ocean = new window.DiveOcean(get('ocean'), {
    heroImage: get('surface-photo'), ventImage: get('vent-photo'), reducedMotion: motion.matches,
  });
  const fishRenderer = new window.DiveFish(fishCanvas, { image: get('fish-photo'), reducedMotion: motion.matches });

  soundToggle.addEventListener('click', async () => {
    soundWanted = !soundWanted;
    const enabled = await sound.setEnabled(soundWanted && !soundSuppressed).catch(() => false);
    if (!soundSuppressed) soundWanted = enabled;
    soundToggle.setAttribute('aria-pressed', String(soundWanted));
    setText(soundToggle, !soundWanted ? '音景：关' : soundSuppressed ? '音景：暂停' : '音景：开');
  });

  function suppressSound(suppressed) {
    if (soundSuppressed === suppressed) return;
    soundSuppressed = suppressed;
    if (soundWanted) {
      void sound.setEnabled(!suppressed).catch(() => false);
      setText(soundToggle, suppressed ? '音景：暂停' : '音景：开');
    }
  }

  function updateTime(now) {
    if (!camera) return;
    const progress = clamp((now - camera.start) / camera.duration, 0, 1);
    const eased = progress * progress * (3 - 2 * progress);
    state.depth = mix(camera.fromDepth, state.targetDepth, eased);
    if (state.transition) state.transition.progress = progress;
    if (progress === 1) {
      camera = null;
      state.transition = null;
      stage.removeAttribute('data-transition');
    }
  }

  function setChapter(chapter, depth = depths[chapter], immediate = false) {
    const previous = state.active;
    const changed = previous !== chapter;
    const now = performance.now();
    updateTime(now);
    state.active = chapter;
    state.targetDepth = depth;
    if (immediate || motion.matches || Math.abs(state.depth - depth) < 1) {
      camera = null;
      state.depth = depth;
      state.transition = null;
      stage.removeAttribute('data-transition');
    } else {
      camera = { fromDepth: state.depth, start: now, duration: clamp(680 + Math.abs(depth - state.depth) * 0.23, 760, 1540) };
      state.transition = { from: previous, to: chapter, progress: 0 };
      stage.dataset.transition = chapter;
    }
    if (!depthEditing) depthInput.value = depth;
    if (changed) {
      stage.dataset.chapter = chapter;
      for (const link of navigation) {
        if (link.dataset.jump === chapter) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
      fishTarget.hidden = chapter !== 'fish';
      if (chapter !== 'fish') get('object-tag').hidden = true;
      syncArchive();
    }
    requestFrame();
  }

  function chapterForDepth(depth) {
    if (depth < 260) return 'surface';
    if (depth < 1100) return 'fish';
    if (depth < 2500) return 'snow';
    if (depth < 3750) return 'vent';
    return 'evidence';
  }

  function jump(chapter, options = {}) {
    if (!Object.hasOwn(sections, chapter)) return;
    const { recordHistory = false, focus = false, immediate = false, preserveDepth = false } = options;
    const distance = Math.abs(waypoints.indexOf(chapter) - waypoints.indexOf(state.active));
    scrollLockUntil = performance.now() + (motion.matches || immediate || distance > 1 ? 250 : 1000);
    if (!preserveDepth) setChapter(chapter, depths[chapter], immediate);
    sections[chapter].scrollIntoView({ behavior: motion.matches || immediate || distance > 1 ? 'instant' : 'smooth', block: 'start' });
    if (recordHistory && location.hash !== '#' + chapter) {
      try { history.pushState(null, '', '#' + chapter); } catch { /* On opaque workbench previews, content movement still works. */ }
    }
    if (focus) {
      const heading = sections[chapter].querySelector('h1, h2');
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  function inspectScroll() {
    scrollRequest = 0;
    if (depthEditing || performance.now() < scrollLockUntil) return;
    const windowHeight = window.innerHeight;
    const line = mobile.matches ? Math.min(windowHeight - 44, stage.getBoundingClientRect().bottom + 76) : windowHeight * 0.48;
    let chapter = waypoints[0];
    for (const next of waypoints) {
      if (get(next).getBoundingClientRect().top > line) break;
      chapter = next;
    }
    if (chapter !== state.active) setChapter(chapter);
  }

  function pinScroll() {
    if (!scrollRequest) scrollRequest = requestAnimationFrame(inspectScroll);
  }

  document.addEventListener('click', event => {
    const link = event.target.closest('[data-jump]');
    if (!link || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    jump(link.dataset.jump, { recordHistory: true, focus: event.detail === 0 });
  });
  window.addEventListener('scroll', pinScroll, { passive: true });
  window.addEventListener('wheel', () => { if (!depthEditing) scrollLockUntil = 0; }, { passive: true });
  document.addEventListener('touchstart', event => {
    if (!stage.contains(event.target) && !event.target.closest('[data-jump]')) scrollLockUntil = 0;
  }, { passive: true });
  window.addEventListener('resize', () => { requestFrame(); pinScroll(); });
  window.addEventListener('popstate', () => jump(location.hash.slice(1) || 'surface', { immediate: true }));

  depthInput.addEventListener('input', () => {
    depthEditing = true;
    const value = Number(depthInput.value);
    setChapter(chapterForDepth(value), value, true);
  });
  function settleDepth() {
    if (!depthEditing) return;
    depthEditing = false;
    jump(state.active, { preserveDepth: true, recordHistory: true, immediate: true });
  }
  depthInput.addEventListener('change', settleDepth);
  depthInput.addEventListener('blur', settleDepth);

  function fishView(angle) {
    if (angle < -0.34) return '侧视';
    if (angle < 0.56) return '斜视';
    return '腹视';
  }

  function fishReport(observation) {
    if (observation.angle < 0.52) return '此时从侧缘容易辨认鱼体。转到腹面，比较它与上方水层的明暗。';
    const difference = observation.belly - observation.top;
    if (difference < -0.13) return '腹部偏暗，鱼的轮廓仍像是盖在亮水层上的剪影。';
    if (difference > 0.13) return '腹部比背景更亮，鱼的轮廓又显出来了。';
    if (observation.top < 0.1 && observation.belly < 0.1) return '上下都近乎无光，此时轮廓很难辨认。增加上方光可以重新验证。';
    return '鱼腹与上方水层亮度接近，从下方更难分辨鱼体。这种方式叫反照明。';
  }

  function syncFish() {
    fishAngle.value = Math.round(fish.angle * 100);
    topLight.value = Math.round(fish.top * 100);
    bellyLight.value = Math.round(fish.belly * 100);
    const view = fishView(fish.angle);
    setText(get('fish-angle-value'), view);
    setText(get('top-light-value'), `${topLight.value}%`);
    setText(get('belly-light-value'), `${bellyLight.value}%`);
    fishTarget.setAttribute('aria-valuenow', fishAngle.value);
    fishTarget.setAttribute('aria-valuetext', view);
    setText(get('fish-readout'), fishReport(fish));
    setText(get('record-fish'), '记下这个光线对照');
    requestFrame();
  }

  for (const [control, field] of [[fishAngle, 'angle'], [topLight, 'top'], [bellyLight, 'belly']]) {
    control.addEventListener('input', () => { fish[field] = Number(control.value) / 100; syncFish(); });
  }
  fishTarget.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    fishDrag = { id: event.pointerId, x: event.clientX, angle: fish.angle };
    fishTarget.setPointerCapture(event.pointerId);
  });
  fishTarget.addEventListener('pointermove', event => {
    if (!fishDrag || fishDrag.id !== event.pointerId) return;
    const travel = Math.max(100, stageWindow.clientWidth * 0.44);
    fish.angle = clamp(fishDrag.angle + (event.clientX - fishDrag.x) * 2 / travel, -1, 1);
    syncFish();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    fishTarget.addEventListener(type, () => { fishDrag = null; });
  }
  fishTarget.addEventListener('keydown', event => {
    const steps = { ArrowLeft: -0.1, ArrowDown: -0.1, ArrowRight: 0.1, ArrowUp: 0.1, PageDown: -0.25, PageUp: 0.25 };
    if (event.key === 'Home') fish.angle = -1;
    else if (event.key === 'End') fish.angle = 1;
    else if (event.key in steps) fish.angle = clamp(fish.angle + steps[event.key], -1, 1);
    else return;
    event.preventDefault();
    syncFish();
  });
  get('record-fish').addEventListener('click', () => {
    journal.fish = { ...fish };
    saveJournal();
    sound.cue('record');
    setText(get('record-fish'), '已记入手记');
  });

  function syncSnow() {
    const choice = state.particleChoice;
    for (const button of snowButtons) button.setAttribute('aria-pressed', button.dataset.fate === choice ? 'true' : 'false');
    trackSnow.setAttribute('aria-pressed', String(state.particleTracked));
    snowTarget.setAttribute('aria-pressed', String(state.particleTracked));
    setText(trackSnow, state.particleTracked ? '已锁定 · 重新追踪' : '锁定这一粒');
    const readout = !state.particleTracked ? '先锁定颗粒，再比较三种去向。'
      : !choice ? '已锁定。选择一项，观察同一颗粒。'
        : particleFinished ? fates[choice].end : fates[choice].start;
    setText(get('snow-readout'), readout);
    pauseSnow.hidden = !choice || particleFinished || motion.matches;
    pauseSnow.setAttribute('aria-pressed', String(state.paused));
    setText(pauseSnow, state.paused ? '继续追踪' : '暂停轨迹');
    stage.dataset.particle = particleFinished ? 'recorded' : state.paused ? 'paused' : choice ? 'following' : state.particleTracked ? 'locked' : 'idle';
    requestFrame();
  }

  function trackParticle() {
    state.particleTracked = true;
    state.particleChoice = null;
    state.particleProgress = 0;
    state.paused = false;
    particleFinished = false;
    sound.cue('lock');
    syncSnow();
  }
  function recordParticle() {
    particleFinished = true;
    if (!journal.snow.includes(state.particleChoice)) journal.snow.push(state.particleChoice);
    syncSnow();
    saveJournal();
    sound.cue('record');
  }
  for (const control of [trackSnow, snowTarget]) control.addEventListener('click', trackParticle);
  for (const button of snowButtons) {
    button.addEventListener('click', () => {
      state.particleTracked = true;
      state.particleChoice = button.dataset.fate;
      state.particleProgress = motion.matches ? 1 : 0;
      state.paused = false;
      particleFinished = false;
      if (motion.matches) recordParticle();
      else syncSnow();
    });
  }
  pauseSnow.addEventListener('click', () => { state.paused = !state.paused; syncSnow(); });

  function setCredit(target, archive) {
    target.replaceChildren();
    if (!archive) {
      target.append('选择档案后，可在观测窗放大观看。');
      return;
    }
    const link = document.createElement('a');
    link.href = archive.source;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = '查看原始档案 ↗';
    target.append(archive.credit, ' ', link);
  }

  function syncArchive() {
    const selected = state.active === 'vent' ? ventArchive : state.active === 'evidence' ? evidenceArchive : null;
    const changed = selected !== state.archive;
    state.archive = selected;
    const archive = selected ? archives[selected] : null;
    const inReveal = selected === 'vent' && !motion.matches && (changed || (ocean.archive?.reveal ?? 0) < 0.998);
    setText(viewportTitle, inReveal ? '过程示意 → NOAA 档案' : archive?.label ?? stageLabels[state.active]);
    const video = get('jelly-video');
    if (selected !== 'jelly') video.pause();
    suppressSound(selected === 'jelly');
    for (const item of Object.values(archives)) if (item.element) get(item.element).hidden = item !== archive;
    archiveView.hidden = !archive?.element;
    if (!archiveView.hidden && changed && !motion.matches) {
      archiveAnimation?.cancel();
      archiveAnimation = archiveView.animate([
        { clipPath: 'inset(34% 21% 34% 21%)', transform: 'scale(1.032)' },
        { clipPath: 'inset(0% 0% 0% 0%)', transform: 'scale(1)' },
      ], { duration: 560, easing: 'cubic-bezier(.2,.7,.25,1)' });
    }
    get('open-vent').setAttribute('aria-pressed', String(ventArchive === 'vent'));
    setText(get('open-vent'), ventArchive === 'vent' ? '回看过程示意' : '对照真实羽流');
    get('vent-record').hidden = ventArchive !== 'vent';
    get('open-worms').setAttribute('aria-pressed', String(ventArchive === 'worms'));
    setText(get('open-worms'), ventArchive === 'worms' ? '关闭管虫档案' : '在观测窗查看管虫');
    const marker = get('mark-plume');
    marker.setAttribute('aria-pressed', String(plumemark));
    setText(marker, plumemark ? '羽流已记入手记' : '标记可见的羽流');
    for (const button of all('[data-evidence-archive]')) {
      button.setAttribute('aria-pressed', String(button.dataset.evidenceArchive === evidenceArchive));
    }
    setCredit(get('evidence-credit'), evidenceArchive ? archives[evidenceArchive] : null);
    requestFrame();
  }

  for (const button of ventButtons) {
    button.addEventListener('click', () => {
      state.ventStep = Number(button.dataset.ventStep);
      for (const step of ventButtons) step.setAttribute('aria-pressed', String(step === button));
      setText(get('vent-readout'), ventSteps[state.ventStep]);
      if (ventArchive) { ventArchive = null; syncArchive(); }
      requestFrame();
    });
  }
  get('open-vent').addEventListener('click', () => {
    if (ventArchive === 'vent') ventArchive = null;
    else {
      ventArchive = 'vent';
      state.ventStep = 2;
      sound.cue('match');
      for (const step of ventButtons) step.setAttribute('aria-pressed', String(Number(step.dataset.ventStep) === 2));
      setText(get('vent-readout'), ventSteps[2]);
    }
    syncArchive();
  });
  function markPlume() {
    plumemark = !plumemark;
    journal.plume = plumemark;
    saveJournal();
    if (plumemark) sound.cue('record');
    syncArchive();
  }
  get('mark-plume').addEventListener('click', markPlume);
  get('plume-target').addEventListener('click', markPlume);
  get('open-worms').addEventListener('click', () => { ventArchive = ventArchive === 'worms' ? null : 'worms'; syncArchive(); });
  get('worms-note').addEventListener('toggle', event => {
    if (!event.target.open && ventArchive === 'worms') { ventArchive = null; syncArchive(); }
  });

  for (const button of all('[data-evidence-archive]')) {
    button.addEventListener('click', () => {
      evidenceArchive = evidenceArchive === button.dataset.evidenceArchive ? null : button.dataset.evidenceArchive;
      syncArchive();
    });
  }
  for (const control of all('[name="evidence"]')) {
    control.addEventListener('change', () => setText(get('evidence-readout'), evidenceReplies[control.value]));
  }

  function renderJournal() {
    const entries = get('log-entries');
    const notes = [];
    if (journal.fish) {
      const { angle, top, belly } = journal.fish;
      notes.push({ title: '光线对照', text: `${fishView(angle)} · 上方光 ${Math.round(top * 100)}% · 腹部发光 ${Math.round(belly * 100)}%。${fishReport(journal.fish)}`, chapter: 'fish' });
    }
    if (journal.snow.length) notes.push({ title: '海洋雪轨迹', text: `比较过的条件：${journal.snow.map(key => fates[key].title).join('、')}。`, chapter: 'snow' });
    if (journal.plume) notes.push({ title: '黑烟囱档案', text: '深色羽流从烟囱顶部上升。档案记录的 339°C 属于喷口流体。', chapter: 'vent' });
    setText(get('log-count'), String(notes.length));
    if (!notes.length) {
      const empty = document.createElement('li');
      empty.textContent = '你的光线对照、海洋雪去向和羽流标记会出现在这里。可沿航线回采任何一项。';
      entries.replaceChildren(empty);
      return;
    }
    entries.replaceChildren(...notes.map(note => {
      const item = document.createElement('li');
      const label = document.createElement('strong');
      const body = document.createElement('p');
      const link = document.createElement('a');
      label.textContent = note.title;
      body.textContent = note.text;
      link.href = '#' + note.chapter;
      link.dataset.jump = note.chapter;
      link.textContent = '回看';
      link.setAttribute('aria-label', '回看' + note.title);
      item.append(label, body, link);
      return item;
    }));
  }

  function renderOverlays() {
    const marker = ocean.particle;
    const snowVisible = state.active === 'snow' && marker?.visible && !particleFinished && !state.particleChoice;
    snowTarget.hidden = !snowVisible;
    if (snowVisible) {
      snowTarget.style.setProperty('--snow-x', `${clamp(marker.x, 25, stageWindow.clientWidth - 25)}px`);
      snowTarget.style.setProperty('--snow-y', `${clamp(marker.y, 50, stageWindow.clientHeight - 25)}px`);
    }
    const objectTag = get('object-tag');
    objectTag.hidden = state.active !== 'fish' || Math.abs(state.depth - depths.fish) > 140;
    if (!objectTag.hidden) setText(objectTag, `${fishView(fish.angle)} · 发光器官位置示意`);
    const annotation = get('stage-annotation');
    const archiveBounds = ocean.archive;
    const plumeTarget = get('plume-target');
    if (state.archive === 'vent' && archiveBounds?.reveal >= 0.998) setText(viewportTitle, archives.vent.label);
    const plumeVisible = state.archive === 'vent' && archiveBounds?.visible && archiveBounds.reveal >= 0.26;
    plumeTarget.hidden = !plumeVisible;
    annotation.hidden = !plumeVisible || !plumemark;
    if (plumeVisible) {
      const x = `${archiveBounds.x + archiveBounds.width * 0.62}px`;
      const y = `${archiveBounds.y + archiveBounds.height * 0.36}px`;
      plumeTarget.style.setProperty('--snow-x', x);
      plumeTarget.style.setProperty('--snow-y', y);
      plumeTarget.setAttribute('aria-pressed', String(plumemark));
      annotation.style.setProperty('--annotation-x', x);
      annotation.style.setProperty('--annotation-y', y);
      setText(annotation, '可见羽流');
    }
  }

  function render(now) {
    visualRequest = 0;
    const delta = lastFrame ? Math.min(0.05, Math.max(0, (now - lastFrame) / 1000)) : 0;
    lastFrame = now;
    updateTime(now);
    const reading = Math.round(state.depth / 5) * 5;
    if (reading !== displayedDepth) {
      displayedDepth = reading;
      setText(depthNumber, String(reading).padStart(4, '0'));
      sound.setDepth(reading);
      const zone = reading === 0 ? '水面' : reading < 200 ? '透光层' : reading < 1000 ? '暮光带' : reading < 4000 ? '无光带' : '潜航终点';
      setText(zoneText, zone);
    }
    if (state.active === 'snow' && state.particleChoice && !state.paused && !particleFinished) {
      state.particleProgress = motion.matches ? 1 : clamp(state.particleProgress + delta / 2.8, 0, 1);
      if (state.particleProgress === 1) recordParticle();
    }
    const response = motion.matches ? 1 : 1 - Math.exp(-Math.max(delta, 0.008) * 17);
    for (const field of ['angle', 'top', 'belly']) renderedFish[field] = mix(renderedFish[field], fish[field], response);
    state.light = renderedFish.top;
    state.diverAngle = renderedFish.angle;
    ocean.render(state);
    const onFishRoute = state.active === 'fish' || state.transition?.from === 'fish';
    const fishOpacity = onFishRoute ? clamp(1 - Math.abs(state.depth - depths.fish) / 470, 0, 1) : 0;
    const currentOpacity = fishOpacity.toFixed(3);
    if (lastFishOpacity !== currentOpacity) {
      fishCanvas.style.opacity = currentOpacity;
      lastFishOpacity = currentOpacity;
    }
    if (fishOpacity > 0.005) {
      fishRenderer.render({ angle: renderedFish.angle, topLight: renderedFish.top, bellyLight: renderedFish.belly, active: true });
      fishCanvas.style.setProperty('--fish-shift', `${(state.depth - depths.fish) * 0.025}px`);
    }
    renderOverlays();
    if (!motion.matches && !document.hidden) requestFrame();
  }

  function requestFrame() {
    if (!visualRequest) visualRequest = requestAnimationFrame(render);
  }

  for (const asset of [get('surface-photo'), get('fish-photo'), get('vent-photo')]) asset.addEventListener('load', requestFrame);
  new ResizeObserver(requestFrame).observe(stageWindow);
  document.addEventListener('visibilitychange', () => { lastFrame = 0; if (!document.hidden) requestFrame(); });
  motion.addEventListener('change', () => {
    ocean.reduced = motion.matches;
    if (camera) setChapter(state.active, state.targetDepth, motion.matches);
    if (motion.matches && state.particleChoice && !particleFinished) {
      state.particleProgress = 1;
      recordParticle();
    }
    syncSnow();
    requestFrame();
  });

  renderJournal();
  syncFish();
  syncSnow();
  syncArchive();
  const initialChapter = location.hash.slice(1);
  if (Object.hasOwn(sections, initialChapter)) jump(initialChapter, { immediate: true });
  requestFrame();
})();
