export type TranscoderProvider = 'ci' | 'mps' | 'local'

/**
 * TRANSCODER_PROVIDER picks the HLS transcode backend. Leaving it unset keeps
 * the pre-migration behavior: MPS when it is enabled, otherwise local FFmpeg.
 * MPS stays reachable as the manual rollback path.
 */
export function getTranscoderProvider(): TranscoderProvider {
  const raw = process.env.TRANSCODER_PROVIDER?.trim().toLowerCase()
  if (!raw) return process.env.TENCENT_MPS_ENABLED === 'true' ? 'mps' : 'local'
  if (raw === 'mps' && process.env.TENCENT_MPS_ENABLED !== 'true') {
    throw new Error('TRANSCODER_PROVIDER=mps requires TENCENT_MPS_ENABLED=true')
  }
  if (raw === 'ci' || raw === 'mps' || raw === 'local') return raw
  throw new Error(`TRANSCODER_PROVIDER must be ci, mps, or local (got "${raw}")`)
}
