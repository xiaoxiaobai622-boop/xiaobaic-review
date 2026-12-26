import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import type { ValidatedRendition } from './playback-rendition'

const run = promisify(execFile)

type Track = {
  codec_type: string
  codec_name: string
  width: number
  height: number
  avg_frame_rate: string
  nb_frames: string
  duration: string
  pix_fmt: string
  color_transfer?: string
}
export async function inspectTracks(file: string): Promise<Track[]> {
  const { stdout } = await run('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist',
    'mov,mp4,m4a,3gp,3g2,mj2,mpegts,matroska,webm,avi,asf,flv,mpeg,aac', '-show_streams', '-of', 'json', file,
  ], { encoding: 'utf8', timeout: 60000 })
  return JSON.parse(stdout).streams
}

async function digest(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function decode(file: string, hardware: boolean) {
  await run('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', ...(hardware ? ['-hwaccel', 'videotoolbox'] : []),
    '-i', file, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-',
  ], { timeout: 6 * 3600000 })
}

/** Worker and offline tools only. Never transcode in GET, mutate the source or reuse an
 * existing output. This SDR profile is not suitable for HDR or alpha. */
export async function prepareRendition(input: string, original: string, output: string): Promise<ValidatedRendition> {
  const tracks = await inspectTracks(input)
  const videos = tracks.filter(t => t.codec_type === 'video')
  const v = videos[0]
  const audio = tracks.filter(t => t.codec_type === 'audio')
  if (videos.length !== 1 || v.pix_fmt !== 'yuv420p' ||
    ['smpte2084', 'arib-std-b67'].includes(v.color_transfer ?? '') ||
    audio.some(t => t.codec_name !== 'aac') || !(Number(v.nb_frames) > 0)) {
    throw new Error('Expected one indexed SDR 4:2:0 video and optional AAC tracks')
  }
  const [num, den] = v.avg_frame_rate.split('/').map(Number)
  const mb = Math.ceil(v.width / 16) * Math.ceil(v.height / 16)
  if (!(num / den > 0) || mb > 36864 || mb * num / den > 2073600) {
    throw new Error('Outside the validated AVC profile, keep the original and review separately')
  }
  const sha256 = await digest(input)
  await run('ffmpeg', [
    '-nostdin', '-n', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-i', input, '-map', '0:v:0', '-map', '0:a?',
    '-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high',
    '-level:v', mb * num / den <= 983040 ? '5.1' : '5.2',
    '-pix_fmt', 'yuv420p', '-crf', '16', '-maxrate', '40M', '-bufsize', '60M',
    '-g', String(Math.round(2 * num / den)), '-keyint_min', String(Math.round(2 * num / den)),
    '-sc_threshold', '0', '-threads', '5', '-fps_mode', 'passthrough',
    '-c:a', 'copy', '-movflags', '+faststart', output,
  ])
  const result = await inspectTracks(output)
  const encoded = result.find(t => t.codec_type === 'video')
  const outAudio = result.filter(t => t.codec_type === 'audio')
  if (!encoded || encoded.codec_name !== 'h264' || encoded.width !== v.width || encoded.height !== v.height ||
    encoded.nb_frames !== v.nb_frames || encoded.avg_frame_rate !== v.avg_frame_rate ||
    !(Math.abs(Number(encoded.duration) - Number(v.duration)) <= den / num) ||
    outAudio.length !== audio.length || audio.some((t, i) => outAudio[i].nb_frames !== t.nb_frames) ||
    await digest(input) !== sha256) throw new Error('Rendition failed track or source identity checks')
  await decode(output, false)
  if (process.platform === 'darwin') await decode(output, true)
  return { original, bytes: (await stat(input)).size, sha256,
    playbackSha256: await digest(output), playbackBytes: (await stat(output)).size }
}
