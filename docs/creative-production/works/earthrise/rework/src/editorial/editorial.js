const stage = document.querySelector(".stage");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const fit = () => stage.style.setProperty("--fit", Math.min(innerWidth / 1920, innerHeight / 1080));
fit();
window.addEventListener("resize", fit);

window.courseNavigationReady?.then(nav => {
  document.querySelectorAll("[data-nav-next]").forEach(control =>
    nav.bindControl(control, { type: control.dataset.navNext || "step.next" }));
  window.dispatchEvent(new CustomEvent("edition:navigation", { detail: nav }));
}).catch(() => {});

function watchEvidence(renderEvidence) {
  const carrier = document.querySelector("[data-earth-evidence]");
  if (!carrier) return;
  const render = () => {
    let value = null;
    try { value = JSON.parse(carrier.getAttribute("data-earth-restore")); } catch {}
    if (value && value.frame === 3541 && ["window", "horizon"].includes(value.kind) &&
      ["personal", "archive"].includes(value.source)) {
      const region = value.region;
      const fields = [region?.x, region?.y, region?.w, region?.h];
      if (fields.every(Number.isFinite) && region.x >= 0 && region.y >= 0 &&
        region.w > 0 && region.h > 0 && region.x + region.w <= 1.003 && region.y + region.h <= 1.003) {
        renderEvidence(value);
        return;
      }
    }
    renderEvidence(null);
  };
  render();
  new MutationObserver(render).observe(carrier, { attributes:true, attributeFilter:["data-earth-restore"] });
}

function drawEvidence(canvas, value) {
  if (!value) return;
  const image = document.querySelector(`[data-evidence-image="${value.kind}"]`);
  if (!image) return;
  const paint = () => {
    const { x, y, w, h } = value.region;
    const dw = image.naturalWidth;
    const dh = image.naturalHeight;
    if (!dw || !dh) return;
    const sx = x * dw, sy = y * dh;
    const sw = Math.min(w * dw, dw - sx), sh = Math.min(h * dh, dh - sy);
    const scale = Math.min(canvas.width / sw, canvas.height / sh);
    const context = canvas.getContext("2d");
    context.fillStyle = "#101014";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, sx, sy, sw, sh, (canvas.width - sw * scale) / 2, (canvas.height - sh * scale) / 2, sw * scale, sh * scale);
  };
  if (image.complete && image.naturalWidth) paint();
  else image.addEventListener("load", paint, { once:true });
}

function bindInvestigationReturn(control, nav) {
  const scene = nav.read().scenes.find(entry => entry.name.includes("找回地球"));
  const target = scene?.targets?.find(entry => entry.name === "证据合流");
  if (target?.action) nav.bindControl(control, target.action);
  else if (scene?.id) nav.bindControl(control, { type:"scene.go", sceneId:scene.id });
}
