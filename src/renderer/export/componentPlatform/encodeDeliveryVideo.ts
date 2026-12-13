import { BufferSource, BufferTarget, EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink,
  EncodedVideoPacketSource, Input, MP4, Mp4OutputFormat, Output, VideoSampleSink,
  type BaseTrackMetadata, type InputTrack, type InputAudioTrack } from 'mediabunny'
import type { ComponentAsset } from '../../../shared/contracts/component-platform'
import { resourceContentSha256Async } from '../../../shared/resourceContent'

type Timing = { timestamp: number; duration: number }
export type DeliveryVideoResult = { bytes: Uint8Array; mimeType: 'video/mp4' } | { preservedReason: string }
const minimumBytes = 2 * 1024 * 1024

async function metadata(track: InputTrack): Promise<BaseTrackMetadata> {
  return { languageCode: await track.getLanguageCode(), name: await track.getName() ?? undefined,
    disposition: await track.getDisposition() }
}

async function timings(track: InputTrack, signal: AbortSignal): Promise<{ values: Timing[]; byteLength: number }> {
  const values: Timing[] = []; let byteLength = 0
  for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
    signal.throwIfAborted()
    values.push({ timestamp: packet.timestamp, duration: packet.duration }); byteLength += packet.byteLength
  }
  values.sort((a, b) => a.timestamp - b.timestamp)
  return { values, byteLength }
}

const sameTime = (a: number, b: number, resolution: number) => Math.abs(a - b) <= Math.max(1e-7, 0.01 / resolution)
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index])

/** Decode each stored frame once; no clock, video playback, canvas recording or frame-rate resampling. */
export async function optimizeVideoForDelivery(bytes: Uint8Array, mimeType: string, signal?: AbortSignal): Promise<DeliveryVideoResult | undefined> {
  signal?.throwIfAborted()
  if (mimeType !== 'video/mp4' || bytes.length < minimumBytes) return
  if (typeof VideoEncoder !== 'function' || typeof VideoDecoder !== 'function')
    return { preservedReason: '当前环境没有离线视频编码能力' }

  const input = new Input({ source: new BufferSource(bytes), formats: [MP4] })
  const controller = new AbortController(), stop = controller.signal
  let output: Output<Mp4OutputFormat, BufferTarget> | undefined, encodedInput: Input | undefined, encoder: VideoEncoder | undefined
  let cancellation: Promise<void> | undefined
  const release = () => {
    if (encoder && encoder.state !== 'closed') encoder.close()
    input.dispose(); encodedInput?.dispose()
    if (output && output.state !== 'finalized') cancellation ??= output.cancel().catch(() => {})
  }
  const abort = () => controller.abort(signal?.reason)
  stop.addEventListener('abort', release, { once: true })
  signal?.addEventListener('abort', abort, { once: true })
  try {
    if (signal?.aborted) abort()
    stop.throwIfAborted()
    const tracks = await input.getTracks(), video = tracks.filter(track => track.isVideoTrack()), audio = tracks.filter(track => track.isAudioTrack())
    if (video.length !== 1 || tracks.length !== video.length + audio.length)
      return { preservedReason: '包含多视频轨或暂不支持的附加轨道' }
    const track = video[0]!, config = await track.getDecoderConfig(), width = await track.getCodedWidth(), height = await track.getCodedHeight()
    const aspect = await track.getPixelAspectRatio()
    if (await track.getCodec() !== 'avc' || !config || await track.hasHighDynamicRange() || await track.canBeTransparent()
      || await track.getRotation() !== 0 || await track.getFlip() || aspect.num !== aspect.den)
      return { preservedReason: '此视频的编码、色彩或显示变换暂不适合交付压缩' }
    if (!await track.canDecode()) return { preservedReason: '当前环境无法逐帧解码此视频' }
    const original = await timings(track, stop), expected = original.values, resolution = await track.getTimeResolution()
    if (!expected.length || !Number.isFinite(resolution) || resolution <= 0 || resolution > 1_000_000
      || expected.some((value, index) => !Number.isFinite(value.timestamp) || value.timestamp < 0 || !Number.isFinite(value.duration) || value.duration <= 0
        || index > 0 && Math.round(value.timestamp * 1e6) <= Math.round(expected[index - 1]!.timestamp * 1e6)))
      return { preservedReason: '视频帧时间戳无法完整保留' }
    const duration = expected.at(-1)!.timestamp + expected.at(-1)!.duration - expected[0]!.timestamp
    const frameRate = expected.length / duration, sourceBitrate = original.byteLength * 8 / duration
    // A conservative delivery bitrate at the original resolution. Already compact
    // videos retain their source instead of spending another lossy generation.
    const bitrate = Math.round(width * height * frameRate * 0.08)
    if (!Number.isFinite(bitrate) || bitrate <= 0 || bitrate > sourceBitrate * 0.8)
      return { preservedReason: '视频已经较紧凑，预计压缩收益不足' }
    const encoderConfig: VideoEncoderConfig = { codec: config.codec, width, height, bitrate, framerate: frameRate,
      bitrateMode: 'variable', latencyMode: 'quality', hardwareAcceleration: 'no-preference', avc: { format: 'avc' } }
    if (!(await VideoEncoder.isConfigSupported(encoderConfig)).supported)
      return { preservedReason: '当前环境没有适合此分辨率的 H.264 编码器' }
    stop.throwIfAborted()

    const target = new BufferTarget(), format = new Mp4OutputFormat({ fastStart: 'in-memory' })
    output = new Output({ format, target })
    const videoSource = new EncodedVideoPacketSource('avc')
    // EncodedPacketSource never resamples. Use the source time grid for muxing;
    // the separate encoder config above keeps the actual frame-rate hint.
    output.addVideoTrack(videoSource, { ...await metadata(track), frameRate: resolution })
    const audioTracks: { track: InputAudioTrack; source: EncodedAudioPacketSource; decoderConfig: AudioDecoderConfig }[] = []
    for (const audioTrack of audio) {
      const codec = await audioTrack.getCodec(), decoderConfig = await audioTrack.getDecoderConfig()
      if (!codec || !decoderConfig || !format.getSupportedAudioCodecs().includes(codec))
        return { preservedReason: '音频轨无法原样复制到交付 MP4' }
      const source = new EncodedAudioPacketSource(codec)
      output.addAudioTrack(source, { ...await metadata(audioTrack), decoderConfig })
      audioTracks.push({ track: audioTrack, source, decoderConfig })
    }
    output.setMetadataTags(await input.getMetadataTags())
    await output.start()
    let writes = Promise.resolve(), encodedFrames = 0, decodedFrames = 0, nextKeyFrame = expected[0]!.timestamp
    const pending = new Map<number, Timing>()
    const fail = (error: unknown) => { if (!stop.aborted) controller.abort(error) }
    encoder = new VideoEncoder({ error: fail, output: (chunk, meta) => {
      const timing = pending.get(chunk.timestamp)
      if (!timing) { fail(new Error('编码帧时间戳与原视频不一致')); return }
      pending.delete(chunk.timestamp); encodedFrames++
      const packet = EncodedPacket.fromEncodedChunk(chunk).clone(timing)
      writes = writes.then(() => { stop.throwIfAborted(); return videoSource.add(packet, meta) })
      void writes.catch(fail)
    } })
    encoder.configure(encoderConfig)
    const encodeFrames = async () => {
      for await (const sample of new VideoSampleSink(track).samples()) {
        try {
          stop.throwIfAborted()
          const timing = expected[decodedFrames]
          if (!timing || Math.abs(sample.timestamp - timing.timestamp) > 0.000001 || sample.codedWidth !== width || sample.codedHeight !== height)
            throw new Error('解码后的帧序列或分辨率发生变化')
          while (encoder!.encodeQueueSize >= 4) await new Promise<void>((resolve, reject) => {
            const cleanup = () => { encoder!.removeEventListener('dequeue', ready); stop.removeEventListener('abort', stopped) }
            const ready = () => { cleanup(); resolve() }, stopped = () => { cleanup(); reject(stop.reason) }
            encoder!.addEventListener('dequeue', ready, { once: true }); stop.addEventListener('abort', stopped, { once: true })
            if (stop.aborted) stopped()
          })
          const frame = sample.toVideoFrame()
          try {
            pending.set(frame.timestamp, timing)
            const keyFrame = timing.timestamp >= nextKeyFrame
            if (keyFrame) nextKeyFrame = timing.timestamp + 2
            encoder!.encode(frame, { keyFrame })
          } finally { frame.close() }
          decodedFrames++
          await writes
        } finally { sample.close() }
      }
      await encoder!.flush(); await writes
      if (decodedFrames !== expected.length || encodedFrames !== expected.length || pending.size) throw new Error('压缩前后的完整视频帧数不一致')
      videoSource.close()
    }
    const copyAudio = async (entry: typeof audioTracks[number]) => {
      for await (const packet of new EncodedPacketSink(entry.track).packets()) {
        stop.throwIfAborted()
        await entry.source.add(packet, { decoderConfig: entry.decoderConfig })
      }
      entry.source.close()
    }
    const work = [encodeFrames(), ...audioTracks.map(copyAudio)]
    try { await Promise.all(work) }
    catch (error) { fail(error); await Promise.allSettled(work); throw error }
    await output.finalize(); stop.throwIfAborted()
    const encoded = new Uint8Array(target.buffer!)
    if (!encoded.length || encoded.length > bytes.length * 0.8) return { preservedReason: '实际体积收益不足 20%' }

    // Re-read the muxed file. Frame counts alone cannot detect dropped/repeated
    // frames at different times, and matching audio codec names is not passthrough.
    encodedInput = new Input({ source: new BufferSource(encoded), formats: [MP4] })
    const finalVideo = await encodedInput.getVideoTracks(), finalAudio = await encodedInput.getAudioTracks()
    if (finalVideo.length !== 1 || finalAudio.length !== audio.length || await finalVideo[0]!.getCodedWidth() !== width || await finalVideo[0]!.getCodedHeight() !== height)
      throw new Error('交付视频的轨道或分辨率校验失败')
    const actual = (await timings(finalVideo[0]!, stop)).values
    if (actual.length !== expected.length || actual.some((value, index) => !sameTime(value.timestamp, expected[index]!.timestamp, resolution)
      || !sameTime(value.duration, expected[index]!.duration, resolution))) throw new Error('交付视频的帧时间序列校验失败')
    for (const [index, audioTrack] of audio.entries()) {
      const copiedTrack = finalAudio[index]!, timeResolution = await audioTrack.getTimeResolution()
      if (await copiedTrack.getCodec() !== await audioTrack.getCodec() || await copiedTrack.getSampleRate() !== await audioTrack.getSampleRate()
        || await copiedTrack.getNumberOfChannels() !== await audioTrack.getNumberOfChannels()) throw new Error('交付音轨信息校验失败')
      const from = new EncodedPacketSink(audioTrack).packets(), to = new EncodedPacketSink(copiedTrack).packets()
      try {
        while (true) {
          stop.throwIfAborted()
          const [a, b] = await Promise.all([from.next(), to.next()])
          if (a.done || b.done) { if (a.done !== b.done) throw new Error('交付音轨分包数改变'); break }
          if (!sameBytes(a.value.data, b.value.data) || !sameTime(a.value.timestamp, b.value.timestamp, timeResolution)
            || !sameTime(a.value.duration, b.value.duration, timeResolution)) throw new Error('交付音轨未保持原始分包与时间戳')
        }
      } finally { await from.return(); await to.return() }
    }
    stop.throwIfAborted()
    return { bytes: encoded, mimeType: 'video/mp4' }
  } catch (error) {
    signal?.throwIfAborted()
    return { preservedReason: error instanceof Error ? error.message : '离线视频编码或完整性校验未完成' }
  } finally {
    signal?.removeEventListener('abort', abort); stop.removeEventListener('abort', release)
    release(); await cancellation
  }
}

/** One export owns this small deduplication map and its cancellation; no cross-job cache. */
export function beginDeliveryVideoEncoding(signal?: AbortSignal) {
  const results = new Map<string, Promise<DeliveryVideoResult | undefined>>()
  return {
    async encode(asset: Readonly<ComponentAsset>, bytes: Uint8Array) {
      signal?.throwIfAborted()
      if (asset.mimeType !== 'video/mp4' || bytes.length < minimumBytes) return
      const key = await resourceContentSha256Async(bytes)
      signal?.throwIfAborted()
      let promise = results.get(key)
      if (!promise) { promise = optimizeVideoForDelivery(bytes, asset.mimeType, signal); results.set(key, promise) }
      const result = await promise
      signal?.throwIfAborted()
      if (result && 'preservedReason' in result) throw new Error(`视频 ${asset.filename ?? asset.id} 保留原件：${result.preservedReason}。`)
      return result
    },
  }
}
