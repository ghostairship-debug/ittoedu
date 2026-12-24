import { readPageControls, type PageAnalysisRequest } from './pageAnalysisJob'

globalThis.onmessage = ({ data }: MessageEvent<PageAnalysisRequest>) => {
  globalThis.postMessage(readPageControls(data))
}
