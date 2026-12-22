import { existsSync } from 'node:fs'
import { chromium, type LaunchOptions } from 'playwright'

/** CI installs Playwright Chromium. Local checkouts can select their browser or use installed Chrome. */
export function launchTestChromium({ h264 = false, ...options }: LaunchOptions & { h264?: boolean } = {}) {
  const launch = { headless: true, ...options }
  if (options.executablePath || options.channel) return chromium.launch(launch)
  const executablePath = process.env.GUOLING_TEST_CHROMIUM_EXECUTABLE || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  if (executablePath) return chromium.launch({ ...launch, executablePath })
  // Use the same AVC-capable Chrome as local desktop checks when installed.
  // CI also installs Edge for hosts without Chrome. Bundled Chromium can lack AVC.
  const channel = process.env.GUOLING_TEST_BROWSER_CHANNEL || (h264
    ? process.env.CI && !existsSync('/opt/google/chrome/chrome') ? 'msedge' : 'chrome'
    : existsSync(chromium.executablePath()) ? undefined : 'chrome')
  return chromium.launch({ ...launch, channel })
}
