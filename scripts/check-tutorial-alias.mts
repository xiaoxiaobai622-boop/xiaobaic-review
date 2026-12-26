// Read-only single-object verification. Output is a build-time receipt, never
// read from a user-controlled path. No inventory or project scan required.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { onboardingTutorial as source } from '../src/lib/onboarding-tutorial-manifest'
import { siblingPlayback, tutorialPlayback } from '../src/lib/playback-rendition'
import { digest, type Evidence } from '../src/lib/playback-identity'
import { storageProof, requireRelease, releaseFailure } from '../src/lib/playback-deployment'
import { timelineProof } from '../src/lib/playback-track-proof'

async function identity(file: string) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { bytes: (await stat(file)).size, sha256: hash.digest('hex') }
}

try {
  const [store, key, reference, remux, ...rest] = process.argv.slice(2)
  requireRelease(source && key && /^(teams|projects)\/[^/]+\/.+/.test(key) &&
    !/[%?#\\\x00-\x1f]/.test(key) && !rest.length && !!reference === !!remux, 'INPUT_REQUIRED')
  const output = tutorialPlayback(source)
  requireRelease(output, 'UNKNOWN_REFERENCE')
  const path = siblingPlayback(key, output.revision)
  const mode = store as Evidence['mode']
  let item = { bytes: source.fileSize, sha256: source.sha256 }
  if (remux) {
    const ref = resolve(reference)
    const candidate = resolve(remux)
    requireRelease((await identity(ref)).sha256 === source.sha256, 'WRONG_REFERENCE')
    item = await identity(candidate)
    requireRelease(await timelineProof(ref) === await timelineProof(candidate) &&
      (await identity(ref)).sha256 === source.sha256 && (await identity(candidate)).sha256 === item.sha256,
      'TIMELINE_MISMATCH')
  }
  const evidence = await storageProof(key, item, mode, true)
  await storageProof(path, { bytes: output.size, sha256: output.revision }, mode, true)
  requireRelease((await storageProof(key, item, mode, false)).proof === evidence.proof, 'INPUT_CHANGED')
  console.log(JSON.stringify([{keyHash: digest(key), ...item, reference: source.sha256,
    revision: output.revision, evidence}]))
} catch (error) { releaseFailure(error) }
