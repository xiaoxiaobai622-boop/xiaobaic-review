import { timingSamples } from './mp4-index'
import { visitFragmentSamples } from './mp4-fragments'
import { videoImpact, type RepairedPage } from './mp4-impact'

// Optional, attachment-local evidence only. A missing index (old or evicted
// worker, unsupported layout or sparse range) cannot establish recovery.
type WireTables = {
  movie: Uint8Array
  media?: [number, number]
  pairs?: { offset: number; header: Uint8Array }[]
}
export function workerImpact(page: RepairedPage & { tables?: WireTables }) {
  const { tables } = page
  if (!tables || !(tables.movie instanceof Uint8Array) || tables.movie.length > 4 * 1024 * 1024) return
  const impact = videoImpact(page)
  if (!impact) return
  if (tables.media && tables.media.length === 2 && tables.media.every(Number.isSafeInteger)) {
    impact.table(timingSamples(tables.movie, tables.media))
  } else if (tables.pairs && tables.pairs.length <= 32) {
    visitFragmentSamples(tables.movie, tables.pairs, impact.add)
  }
  return impact.finish()
}
