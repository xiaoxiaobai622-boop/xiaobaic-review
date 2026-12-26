import { digest, needsAvcReview } from '../lib/playback-identity'
import { indexPlayback } from '../lib/playback-index'
import { uploadIndex } from '../lib/playback-upload-index'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { inspectTracks, prepareRendition } from '../lib/prepare-playback-rendition'
import { downloadFile, getStoredFileSize, uploadFile } from '../lib/storage'
import { teamProjectStorageKey } from '../lib/storage-keys'
import type { VideoMetadata } from '../lib/ffmpeg'

type Input = {
  videoId: string
  projectId: string
  teamId: string
  originalStoragePath: string
  input: string
  metadata: VideoMetadata
}

/** Admission policy for the tested SDR AVC class. A level tag alone neither
 * proves nor rules out a decoder failure. Keep other formats on their own
 * pipelines, especially HDR, alpha and high-frame-rate material. */
export async function prepareUploadPlayback(options: Input) {
  const { input, metadata, videoId, projectId, teamId, originalStoragePath } = options
  const { width, height, codec, hdr, hasAlpha } = metadata
  if (hdr || hasAlpha || !needsAvcReview(codec, width, height)) return null
  // The stream determines policy, independent of filename, byte count,
  // skipTranscoding, preview protocol and today's source visibility switch.
  const tracks = await inspectTracks(input)
  const video = tracks.filter(t => t.codec_type === 'video')
  const v = video[0]
  if (video.length !== 1 || v.codec_name !== 'h264' || !needsAvcReview(v.codec_name, v.width, v.height) ||
      v.pix_fmt !== 'yuv420p' || !(Number(v.nb_frames) > 0) ||
      ['smpte2084', 'arib-std-b67'].includes(v.color_transfer ?? '') ||
      tracks.some(t => t.codec_type === 'audio' && t.codec_name !== 'aac')) return null
  const [num, den] = v.avg_frame_rate.split('/').map(Number)
  const mb = Math.ceil(v.width / 16) * Math.ceil(v.height / 16)
  if (!(num / den > 0) || mb > 36864 || mb * num / den > 2073600) return null

  const scratch = await mkdtemp(join(dirname(input), 'playback-'))
  try {
    const output = join(scratch, 'source.mp4')
    const entry = await prepareRendition(input, originalStoragePath, output)
    const index = Buffer.from(JSON.stringify(await indexPlayback(output, entry)))
    const path = teamProjectStorageKey(teamId, projectId, 'videos', videoId, 'playback', digest(index), entry.playbackSha256 + '.mp4')
    if (await getStoredFileSize(path) === null) {
      await uploadFile(path, createReadStream(output), entry.playbackBytes, 'video/mp4')
    }
    const hash = createHash('sha256')
    for await (const chunk of await downloadFile(path)) hash.update(chunk)
    if (hash.digest('hex') !== entry.playbackSha256) throw new Error('Stored playback rendition did not verify')
    if (await getStoredFileSize(path + '.index.json') === null) {
      await uploadFile(path + '.index.json', index, index.length, 'application/json')
    }
    await uploadIndex(path, BigInt(entry.playbackBytes))
    return { sourceQualityPath: path, sourceQualityBytes: BigInt(entry.playbackBytes), sourceQualityError: null }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}
