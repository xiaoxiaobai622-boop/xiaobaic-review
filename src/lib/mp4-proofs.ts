import { digest, shaPattern } from './playback-identity'
import { BLOCK_BYTES, type PlaybackIndex } from './playback-index'

// This file is server build input, not data from the CDN, an upload name,
// user metadata or the client. The seal detects accidental receipt changes.
export type RangeProof = { keyHash: string; identity: string; blocks: PlaybackIndex; seal: string }

export function proofSeal({ keyHash, identity, blocks }: Omit<RangeProof, 'seal'>) {
  return digest(JSON.stringify([keyHash, identity, blocks.size, blocks.revision, blocks.blockBytes, blocks.hashes]))
}

export function approvedBlocks(proofs: RangeProof[]) {
  const trusted = new Map<string, RangeProof>()
  for (const proof of proofs) {
    const { keyHash, identity, blocks } = proof
    if (!shaPattern.test(keyHash) || !shaPattern.test(identity) || trusted.has(keyHash) ||
        !blocks || blocks.blockBytes !== BLOCK_BYTES || !shaPattern.test(blocks.revision) ||
        !Number.isSafeInteger(blocks.size) || blocks.size <= 0 || !Array.isArray(blocks.hashes) ||
        blocks.hashes.length !== Math.ceil(blocks.size / BLOCK_BYTES) ||
        !blocks.hashes.every(h => typeof h === 'string' && shaPattern.test(h)) ||
        proof.seal !== proofSeal(proof)) throw new Error('Invalid or duplicate MP4 receipt')
    trusted.set(keyHash, proof)
  }
  return (key: string, snapshot: { identity: string; size: number }) => {
    if (!trusted.size) return
    const proof = trusted.get(digest(key))
    if (!proof) return
    // Once enrolled, never silently revert this key to header-only checks.
    if (proof.identity !== snapshot.identity || proof.blocks.size !== snapshot.size) return null
    return proof.blocks
  }
}
