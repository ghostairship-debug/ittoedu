// Captured from the pre-pause writer. Do not produce this input with the writer under test.
export const legacyGestureScript = `<script>
{
  const element = document.querySelector("#卡片")
  if (element) {
    let active = true, epoch = 0
    function report(trigger, branch, reason) {
      element.dispatchEvent(new CustomEvent("glx.branch", { bubbles: true, detail: { trigger, branch, reason } }))
    }
    async function after(visit, seconds, enabled, action) {
      if (!enabled) return
      if (seconds) await new Promise(resolve => setTimeout(resolve, seconds * 1000))
      if (active && visit === epoch && element.isConnected) await action()
    }
    const click0Enabled = true
    async function click0(event, detail = event.detail) {
      if (!click0Enabled || !active) return
      const visit = epoch
      if (true) {
        report("click0", 0, "已触发动作")
        await Promise.all([
          after(visit, 0, true, () => window.reader.go("next", event)),
        ])
        return
      }
      report("click0", -1, "没有分支满足条件，请检查输入后重试。")
    }
    function blocked(event) {
      const control = event.target.closest?.("input,textarea,select,button,a[href],[contenteditable]")
      return event.defaultPrevented || control && control !== element && element.contains(control)
    }
    window.addEventListener("glx.pagehide", () => {
      active = false
      epoch++
    })
    window.addEventListener("glx.pageshow", event => {
      active = true
    })
    element.addEventListener("click", event => {
      if (blocked(event)) return
      click0(event).catch(error => report("click0", -1, error.message))
    })
  }
}
</script>`
