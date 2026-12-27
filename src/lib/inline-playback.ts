import { onboardingTutorial as source } from './onboarding-tutorial-manifest'
import aliases from './playback-aliases.json'
import { admitPlayback, digest, type Evidence } from './playback-identity'
import { siblingPlayback, tutorialPlayback } from './playback-rendition'
import { playbackSnapshot } from './verified-playback'
import { PlaybackMismatch } from './playback-block-stream'
import { uploadIndex, uploadRevision, type ReadUploadReceipt } from './playback-upload-index'
import { isS3Mode } from './storage'
import { playbackChecksumScope } from './s3-storage'

type Binding = { keyHash: string; bytes: number; sha256: string; reference: string; revision: string; evidence: Evidence }
const bindings = new Map((aliases as Binding[]).map(b => [b.keyHash, b]))
const checked = new Map<string, boolean>()
const checking = new Map<string, Promise<boolean>>()

// Called only for an already authorized inline object. The input version,
// not the name, ETag or length, can reuse a previous successful inspection.
async function matchesInput(key: string, bytes: number, sha256: string, binding?: Binding) {
  const evidence = binding?.evidence
  const scope = evidence?.mode === 'checksum' ? playbackChecksumScope(key) : undefined
  const snap = await playbackSnapshot(key, scope, evidence?.mode === 'cos')
  if (!snap || snap.size !== bytes) return false
  const immutable = isS3Mode() ? ('immutable' in snap ? snap.immutable : undefined) : snap.version
  if (evidence) {
    if (evidence.mode === 'checksum') return scope === evidence.proof && 'fullSha256' in snap && snap.fullSha256 === sha256
    return (evidence.mode === 'local') === !isS3Mode() && !!immutable && immutable === evidence.proof
  }
  if (!immutable) return admitPlayback(snap, { bytes, sha256 })
  const id = digest(JSON.stringify([key, immutable, sha256]))
  if (checked.has(id)) return checked.get(id)!
  const peer = checking.get(id)
  if (peer) return peer
  const check = admitPlayback(snap, { bytes, sha256 })
  checking.set(id, check)
  try {
    const result = await check
    if (checked.size >= 256) checked.delete(checked.keys().next().value!)
    checked.set(id, result)
    return result
  } finally { checking.delete(id) }
}

export type InlineRead = {
  inspect: () => Promise<number>
  receipt: ReadUploadReceipt
}

export async function inlinePlayback(key: string, video: {
  originalStoragePath: string; originalFileSize: bigint
  sourceQualityPath: string | null; sourceQualityBytes: bigint | null
}, read?: InlineRead) {
  const original = key === video.originalStoragePath
  const upload = video.sourceQualityPath
  if ((original || key === upload) && upload && uploadRevision(upload)) {
    const blocks = await uploadIndex(upload, video.sourceQualityBytes, read?.receipt)
    return { path: upload, size: blocks.size, revision: blocks.revision, blocks }
  }
  if (!source) return null
  const copy = tutorialPlayback(source)
  if (!copy) throw new PlaybackMismatch('Missing approved tutorial')
  if (key === source.videoStoragePath) {
    if (original && Number(video.originalFileSize) !== source.fileSize) throw new PlaybackMismatch('Wrong tutorial revision')
    return copy
  }
  const binding = bindings.get(digest(key))
  if (binding) {
    if (binding.reference !== source.sha256 || binding.revision !== copy.revision ||
        !await matchesInput(key, binding.bytes, binding.sha256, binding)) {
      throw new PlaybackMismatch('Playback binding changed')
    }
  } else {
    // Ignore unrelated originals without downloading them. A different
    // preview key has its own byte count, independent of the original.
    if (original && Number(video.originalFileSize) !== source.fileSize) return null
    // This is only a negative size filter. A length match still requires
    // the full comparison. Delivery rechecks the inspected object identity.
    if (!original && read && await read.inspect() !== source.fileSize) return null
    if (!await matchesInput(key, source.fileSize, source.sha256)) return null
  }
  const path = siblingPlayback(key, copy.revision)
  // A registered pair is fixed. Unregistered exact copies can use the same
  // public tutorial if no sibling has been published in their directory.
  if (!binding && !await playbackSnapshot(path)) return copy
  return { ...copy, path }
}
