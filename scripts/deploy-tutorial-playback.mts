// Default operations are read-only. Rollback never removes a content-addressed
// object: earlier pages, signed links or another app revision may still use it.
import { onboardingTutorial as source } from '../src/lib/onboarding-tutorial-manifest'
import { tutorialPlayback } from '../src/lib/playback-rendition'
import { ensureCopy, releaseFailure, requireRelease, storageProof, verifyIndex } from '../src/lib/playback-deployment'
import type { Evidence } from '../src/lib/playback-identity'

try {
  const [action, store, local, confirmation, ...extra] = process.argv.slice(2)
  const mode = store as Evidence['mode']
  requireRelease(['--check','--create-missing','--rollback-check'].includes(action) && !extra.length, 'INVALID_ACTION')
  const create = action === '--create-missing'
  requireRelease(source, 'MISSING_TUTORIAL')
  const output = tutorialPlayback(source)
  requireRelease(output?.blocks && output.size === output.blocks.size && output.revision === output.blocks.revision, 'MISSING_INDEX')
  requireRelease(create ? local && confirmation === output.revision : !confirmation, 'REVIEWED_REVISION_REQUIRED')
  if (local) await verifyIndex(local, output.blocks)
  const input = {bytes:source.fileSize, sha256:source.sha256}
  const original = await storageProof(source.videoStoragePath, input, mode, true)
  if (action === '--rollback-check') {
    console.log(JSON.stringify({action, originalVerified:true, deleted:false, trafficChanged:false}))
  } else {
    const result = await ensureCopy(output.path, output.blocks, mode, create ? local : undefined)
    requireRelease((await storageProof(source.videoStoragePath,input,mode,false)).proof === original.proof, 'SOURCE_CHANGED')
    console.log(JSON.stringify({blocked:false, action, created:result.created, originalVerified:true,
      revision:output.revision, bytes:output.size, readback:true, originalChanged:false}))
  }
} catch (error) { releaseFailure(error) }
