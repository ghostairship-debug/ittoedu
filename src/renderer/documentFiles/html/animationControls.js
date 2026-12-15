(function animationControls() {
  if (!document.getAnimations || !window.CSSAnimation) return
  // Keep the initial CSSAnimation objects. Once a short, non-filling animation
  // ends it disappears from getAnimations(), but it can still be sought.
  const tracks = []
  let clock, duration = 0
  for (const animation of document.getAnimations()) {
    if (!(animation instanceof CSSAnimation) || animation.timeline !== document.timeline ||
        animation.playState !== 'running' || animation.playbackRate !== 1) continue
    const end = animation.effect.getComputedTiming().endTime
    if (!Number.isFinite(end) || end <= 0) continue
    tracks.push(animation)
    if (end > duration) { duration = end; clock = animation }
  }
  if (!clock) {
    // A DOMContentLoaded or load handler may start the opening sequence.
    // Sample once after load, never subscribe to later interaction effects.
    if (document.readyState !== 'complete')
      window.addEventListener('load', () => requestAnimationFrame(animationControls), { once: true })
    return
  }

  const host = document.createElement('div')
  host.setAttribute('data-cw-animation-controls', '')
  host.setAttribute('data-html-preview-edit-markers', '')
  host.style.cssText = 'all:initial!important;position:fixed!important;right:12px!important;bottom:max(var(--cw-playback-bottom,12px),env(safe-area-inset-bottom))!important;z-index:2147483647!important;pointer-events:none!important'
  const root = host.attachShadow({ mode: 'open' })
  root.innerHTML = `
    <style>
      div{display:flex;align-items:center;gap:3px;padding:5px;pointer-events:auto;color:#f8fafc;background:#162333f2;border-radius:24px;box-shadow:0 3px 14px #0c18253d;outline:1px solid #ffffff36;font:13px/1.3 system-ui,sans-serif;font-variant-numeric:tabular-nums;user-select:none}
      button{display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:50%;background:none;color:inherit;cursor:pointer}
      button:hover,button[aria-pressed=true]{background:#34485d}
      button:focus-visible,input:focus-visible{outline:2px solid #9ef5df;outline-offset:2px}
      svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
      input{width:clamp(48px,100vw - 280px,176px);margin:0 6px;cursor:pointer;accent-color:#72e6c8}
      span{white-space:nowrap;margin-right:4px}
      #play{background:#89edd3;color:#0a2831}
      #fold[aria-expanded=false] svg{transform:rotate(180deg)}
      .folded>:not(#fold){display:none}
      @media(max-width:340px){span{display:none}input{width:max(36px,100vw - 200px)}}
      @media print{div{display:none}}
    </style>
    <div role="group" aria-label="过场播放">
      <button id="reset" type="button" title="回到起点" aria-label="回到起点"><svg viewBox="0 0 24 24"><path d="M5 5v14M19 5 9 12l10 7z"/></svg></button>
      <button id="back" type="button" title="倒放" aria-label="倒放" aria-pressed="false"><svg viewBox="0 0 24 24"><path d="m11 6-8 6 8 6zM21 6l-8 6 8 6z"/></svg></button>
      <button id="play" type="button"><svg viewBox="0 0 24 24"><path stroke-width="3" d="M8 6v12m8-12v12"/></svg></button>
      <input type="range" min="0" step="0.01" aria-label="过场进度">
      <span aria-hidden="true"></span>
      <button id="fold" type="button" aria-expanded="true"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button>
    </div>`
  document.documentElement.append(host)
  const find = selector => root.querySelector(selector)
  const slider = find('input'), play = find('#play'), back = find('#back'), fold = find('#fold')
  const time = find('span'), icon = play.querySelector('path')
  slider.max = String(duration / 1000)
  let frame, direction = 1, playing = true
  const position = () => Math.min(duration, Math.max(0, clock.currentTime || 0))
  function label(button, text) {
    button.title = text
    button.setAttribute('aria-label', text)
  }
  function buttons() {
    label(play, playing ? '暂停' : '继续')
    icon.setAttribute('d', playing ? 'M8 6v12m8-12v12' : 'M8 5l10 7-10 7z')
    back.setAttribute('aria-pressed', String(direction < 0))
  }
  function draw() {
    const seconds = position() / 1000
    slider.value = String(seconds)
    time.textContent = seconds.toFixed(1) + ' / ' + (duration / 1000).toFixed(1) + ' s'
  }
  function tick() {
    if (!host.isConnected || clock.playState === 'idle') { host.remove(); return }
    if (clock.playState === 'finished') {
      if (direction < 0) { pause(0, 1); return }
      playing = false
      buttons()
    }
    draw()
    if (playing) frame = requestAnimationFrame(tick)
  }
  function pause(at, rate) {
    cancelAnimationFrame(frame)
    playing = false
    direction = rate
    for (const animation of tracks) {
      if (animation.playState === 'idle') continue
      animation.pause()
      animation.playbackRate = rate
      animation.currentTime = at
    }
    buttons()
    draw()
  }
  function run(rate) {
    cancelAnimationFrame(frame)
    let at = position()
    if (rate > 0 && at >= duration) at = 0
    if (rate < 0 && at <= 0) at = duration
    const start = document.timeline.currentTime - at / rate
    playing = true
    direction = rate
    for (const animation of tracks) {
      if (animation.playState === 'idle') continue
      animation.playbackRate = rate
      // A shared origin keeps a short effect outside its active interval until
      // reverse playback actually reaches it. Preserve the author's fill mode.
      animation.startTime = start
    }
    buttons()
    tick()
  }
  slider.oninput = () => pause(slider.valueAsNumber * 1000, 1)
  play.onclick = () => playing ? pause(position(), direction) : run(direction)
  back.onclick = () => run(-direction)
  find('#reset').onclick = () => pause(0, 1)
  label(fold, '收起播放条')
  fold.onclick = () => {
    const closed = find('div').classList.toggle('folded')
    fold.setAttribute('aria-expanded', String(!closed))
    label(fold, closed ? '展开播放条' : '收起播放条')
  }
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown', 'keyup', 'input', 'change'])
    root.addEventListener(type, event => event.stopPropagation())
  buttons()
  tick()
})()
