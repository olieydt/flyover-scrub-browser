import {
  ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BlobSource, canEncodeAudio, EncodedPacketSink,
  EncodedVideoPacketSource, Input, MkvOutputFormat, MovOutputFormat, Mp4OutputFormat, Output, Quality, WebMOutputFormat,
  type InputAudioTrack, type InputVideoTrack, type Target, type VideoCodec,
} from 'mediabunny'
import { scrub, type ScrubReport } from '../scrub/scrub'

export type Stage = 'decode' | 'scrub' | 'write'

export interface PipelineResult {
  extension: string
  mimeType: string
  duration: number
  sampleRate: number
  audio: ScrubReport[] | null
  droppedTracks: number
}

/** An error whose message is meant for the person using the page. */
export class UserError extends Error {}

const AAC_BITRATE = 256_000

/** Same container family as the input where that makes sense; MP4 otherwise. */
function chooseFormat(codec: VideoCodec, inputName: string) {
  const web = inputName === 'WebM'
  const options = web
    ? [new WebMOutputFormat(), new MkvOutputFormat()]
    : [new Mp4OutputFormat({ fastStart: false }), new MovOutputFormat({ fastStart: false }), new MkvOutputFormat()]
  const format = options.find((f) => f.getSupportedVideoCodecs().includes(codec))
  if (!format) throw new UserError(`This video uses ${codec}, which can't be written back out.`)
  return format
}

async function decodeAudio(track: InputAudioTrack, onProgress: (p: number) => void) {
  const sampleRate = await track.getSampleRate()
  const channelCount = await track.getNumberOfChannels()
  const end = await track.computeDuration()
  let capacity = Math.max(1, Math.ceil((end + 1) * sampleRate))
  let channels = Array.from({ length: channelCount }, () => new Float32Array(capacity))
  let length = 0
  let start: number | null = null
  for await (const sample of new AudioSampleSink(track).samples()) {
    if (sample.sampleRate !== sampleRate || sample.numberOfChannels !== channelCount) {
      sample.close()
      throw new UserError('The audio changes format partway through, which is not supported.')
    }
    // Encoder padding and trimmed-off audio sit before zero. They are not part of the video.
    const skip = Math.min(sample.numberOfFrames, Math.max(0, Math.round(-sample.timestamp * sampleRate)))
    const frames = sample.numberOfFrames - skip
    if (frames > 0) {
      const t = sample.timestamp + skip / sampleRate
      start ??= t
      // Keep real gaps, ignore timestamp rounding
      const gap = Math.round((t - start) * sampleRate) - length
      if (gap > sampleRate * 0.02) length += gap
      if (length + frames > capacity) {
        capacity = Math.ceil((length + frames) * 1.25)
        channels = channels.map((c) => {
          const n = new Float32Array(capacity)
          n.set(c)
          return n
        })
      }
      for (let c = 0; c < channelCount; c++) {
        sample.copyTo(channels[c].subarray(length, length + frames), { planeIndex: c, format: 'f32-planar', frameOffset: skip, frameCount: frames })
      }
      length += frames
      onProgress(Math.min(1, (t + frames / sampleRate) / end))
    }
    sample.close()
  }
  return { sampleRate, start: start ?? 0, channels: channels.map((c) => c.subarray(0, length)) }
}

async function audioEncoding(output: 'aac' | 'opus', numberOfChannels: number, sampleRate: number) {
  const quality = new Quality({ bitrate: AAC_BITRATE })
  const opusRate = [8000, 12000, 16000, 24000, 48000].includes(sampleRate) ? sampleRate : 48000
  const check = { numberOfChannels, sampleRate: output === 'opus' ? opusRate : sampleRate, quality }
  if (!(await canEncodeAudio(output, check))) {
    if (output === 'aac') {
      // Firefox and some Linux browsers have no AAC encoder of their own
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder')
      registerAacEncoder()
    }
    if (!(await canEncodeAudio(output, check))) {
      throw new UserError(`This browser can't encode ${numberOfChannels}-channel ${sampleRate} Hz audio.`)
    }
  }
  return { codec: output, quality, ...(output === 'opus' && opusRate !== sampleRate ? { transform: { sampleRate: opusRate } } : {}) }
}

/**
 * Reads the file, scrubs the first audio track and writes a new file holding
 * exactly one video track (copied bit for bit) and one audio track. Nothing else
 * is carried over: no other tracks, tags, dates, chapters or attachments.
 */
export async function scrubVideo(file: Blob, target: Target, onProgress: (stage: Stage, p: number) => void): Promise<PipelineResult> {
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) })
  try {
    if (!(await input.canRead())) throw new UserError("This file isn't a video format that can be read here. MP4, MOV, MKV and WebM work.")
    const tracks = await input.getTracks()
    const video = (await input.getPrimaryVideoTrack()) as InputVideoTrack | null
    if (!video) throw new UserError('There is no video track in this file.')
    const codec = await video.getCodec()
    if (!codec) throw new UserError('The video track uses a codec that is not supported.')
    const audioTracks = await input.getAudioTracks()
    const audioTrack = audioTracks[0] ?? null
    if (audioTrack && !(await audioTrack.canDecode())) {
      throw new UserError(`This browser can't decode the audio (${(await audioTrack.getCodec()) ?? 'unknown codec'}). A recent Chrome, Edge or Safari may work.`)
    }
    const duration = await video.computeDuration()

    let cleaned: ReturnType<typeof scrub> | null = null
    let sampleRate = 0
    let start = 0
    if (audioTrack) {
      const decoded = await decodeAudio(audioTrack, (p) => onProgress('decode', p))
      sampleRate = decoded.sampleRate
      start = decoded.start
      if (decoded.channels[0].length === 0) throw new UserError('The audio track is empty.')
      onProgress('decode', 1)
      cleaned = scrub(decoded.channels, sampleRate, { onProgress: (p) => onProgress('scrub', p) })
    }

    const format = chooseFormat(codec, (await input.getFormat()).name)
    const output = new Output({ format, target })
    // null, not undefined: undefined would write the current date and time
    output.setMetadataTags({ creationTime: null })

    const videoSource = new EncodedVideoPacketSource(codec)
    const decoderConfig = (await video.getDecoderConfig()) ?? undefined
    output.addVideoTrack(videoSource, { transformationMatrix: await video.getTransformationMatrix() })

    let audioSource: AudioSampleSource | null = null
    if (cleaned) {
      const codecOut = format.getSupportedAudioCodecs().includes('aac') && !(format instanceof WebMOutputFormat) ? 'aac' : 'opus'
      audioSource = new AudioSampleSource(await audioEncoding(codecOut, cleaned.channels.length, sampleRate))
      output.addAudioTrack(audioSource)
    }
    await output.start()

    const writeVideo = async () => {
      const sink = new EncodedPacketSink(video)
      // Start at the key frame the first visible frame depends on
      const first = (await sink.getKeyPacket(0)) ?? (await sink.getFirstPacket())
      let sent = false
      for await (const packet of sink.packets(first ?? undefined)) {
        await videoSource.add(packet, sent ? undefined : { decoderConfig })
        sent = true
        onProgress('write', Math.min(0.99, Math.max(0, packet.timestamp / duration)))
      }
      videoSource.close()
    }
    const writeAudio = async () => {
      if (!cleaned || !audioSource) return
      const chans = cleaned.channels
      const n = chans[0].length
      const step = 8192
      for (let i = 0; i < n; i += step) {
        const len = Math.min(step, n - i)
        const data = new Float32Array(len * chans.length)
        for (let c = 0; c < chans.length; c++) data.set(chans[c].subarray(i, i + len), c * len)
        const s = new AudioSample({ data, format: 'f32-planar', numberOfChannels: chans.length, sampleRate, timestamp: start + i / sampleRate })
        await audioSource.add(s)
        s.close()
      }
      audioSource.close()
    }
    try {
      await Promise.all([writeVideo(), writeAudio()])
      await output.finalize()
    } catch (e) {
      await output.cancel().catch(() => {})
      throw e
    }
    onProgress('write', 1)
    return {
      extension: format.fileExtension.replace('.', ''),
      mimeType: format.mimeType,
      duration,
      sampleRate,
      audio: cleaned?.reports ?? null,
      droppedTracks: tracks.length - 1 - (audioTrack ? 1 : 0),
    }
  } finally {
    input.dispose()
  }
}
