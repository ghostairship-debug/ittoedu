import type { WebContents } from 'electron'
import type { ObservationViewport } from '../../../shared/workbench/toolPorts'

export async function sizeMobileView(contents: WebContents, { width, height }: ObservationViewport) {
  const debuggerPort = contents.debugger
  await debuggerPort.sendCommand('Emulation.setDeviceMetricsOverride', {
    mobile: true, width, height, screenWidth: width, screenHeight: height, deviceScaleFactor: 1,
    screenOrientation: width > height ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 },
  })
  await debuggerPort.sendCommand('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 })
}
