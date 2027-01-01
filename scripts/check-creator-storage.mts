import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { prisma } from '../src/lib/db'
import { addBeijingMonths, betaGiftEnd, BETA_GIFT_ID, giftedPlanLabel } from '../src/lib/beta-gift'
import { CREATOR_GIFT_ID } from '../src/lib/creator-gift'
import { resolveTeamEntitlements } from '../src/lib/team-entitlements'
import { DEFAULT_TEAM_QUOTA, effectiveQuota, getTeamStorageBreakdown } from '../src/lib/platform-access'
import { claimStorageNotice } from '../src/lib/team-storage-notice'
import { reserveUpload, resetStorageNotices, validateUploadTarget } from '../src/lib/team-upload-quota'

const start = new Date('2027-01-01T12:00:00+08:00')
const end = addBeijingMonths(start, 1)
const createdAt = new Date(start.getTime() - 1)
const campaign = { id: CREATOR_GIFT_ID, startsAt: start, expiresAt: end, rolledBackAt: null }
const team = {
  status: 'ACTIVE', subscriptionPlan: 'FREE', subscriptionExpiresAt: null, createdAt,
  creatorGift: { teamCreatedAt: createdAt, campaign },
}
const base = { ...DEFAULT_TEAM_QUOTA, source: 'PLAN' }
const plan = (time: Date) => resolveTeamEntitlements(team, [], time)
assert.equal(end.toISOString(), '2027-02-01T04:00:00.000Z')
assert.equal(addBeijingMonths(new Date('2027-01-31T23:15:00+08:00'), 1).toISOString(), '2027-02-28T15:15:00.000Z')
assert.equal(addBeijingMonths(new Date('2028-01-31T01:00:00+08:00'), 1).toISOString(), '2028-02-28T17:00:00.000Z')
assert.equal(plan(createdAt).displayPlan, 'FREE')
assert.equal(plan(start).displayPlan, 'CREATOR')
assert.equal(plan(new Date(end.getTime() - 1)).displayPlan, 'CREATOR')
assert.equal(plan(end).displayPlan, 'FREE')
assert.equal(resolveTeamEntitlements({ ...team, createdAt: start }, [], start).displayPlan, 'FREE')
assert.equal(resolveTeamEntitlements({ ...team, status: 'DISABLED' }, [], start).displayPlan, 'FREE')
assert.equal(resolveTeamEntitlements({ ...team, subscriptionPlan: 'ENTERPRISE' }, [], start).displayPlan, 'ENTERPRISE')
const betaGift = { teamCreatedAt: createdAt, revokedAt: null,
  campaign: { ...campaign, id: BETA_GIFT_ID, cutoffAt: createdAt, expiresAt: betaGiftEnd(start) } }
assert.equal(resolveTeamEntitlements({ ...team, betaGift }, [], start).displayPlan, 'ENTERPRISE')
assert.equal(resolveTeamEntitlements({ ...team, betaGift }, [], end).displayPlan, 'ENTERPRISE')
const paidUntil = new Date('2027-04-01T00:00:00+08:00')
const paid = { ...team, subscriptionPlan: 'CREATOR', subscriptionExpiresAt: paidUntil }
for (const now of [createdAt, start, end]) {
  const current = resolveTeamEntitlements(paid, [], now)
  assert.equal(current.effectiveExpiresAt, paidUntil.toISOString())
  assert.equal(giftedPlanLabel(current), '创作者版 · 有效期至 2027-04-01')
}
const rolledBack = { ...paid, creatorGift: { teamCreatedAt: createdAt, campaign: { ...campaign, rolledBackAt: start } } }
assert.equal(resolveTeamEntitlements(rolledBack, [], start).effectiveExpiresAt, paidUntil.toISOString())
assert.equal(resolveTeamEntitlements({ ...paid, subscriptionExpiresAt: null }, [], start).effectiveExpiresAt, null)
assert.equal(resolveTeamEntitlements({ ...paid, subscriptionExpiresAt: new Date(start.getTime() + 1000) }, [], start).effectiveExpiresAt, end.toISOString())
assert.equal(resolveTeamEntitlements({ ...paid, betaGift }, [], start).effectiveExpiresAt, betaGiftEnd(start).toISOString())
assert.equal(resolveTeamEntitlements({ ...paid, subscriptionPlan: 'ENTERPRISE' }, [], end).effectiveExpiresAt, paidUntil.toISOString())
assert.equal(plan(start).effectiveExpiresAt, end.toISOString())
assert.equal(plan(end).effectiveExpiresAt, null)
const rights = plan(start)
assert.ok(rights.canCollectExternalFiles)
assert.equal(plan(end).canCollectExternalFiles, false)
assert.ok(rights.canPlay720p && rights.canUseFrameReview && rights.canUsePublicComments && rights.canUseShareReview)
assert.ok(!rights.canPlay1080p && !rights.canPlaySourceQuality && !rights.canDownloadAssets && !rights.canUseInternalComments)
assert.deepEqual(effectiveQuota(base, rights), { ...base, maxMembers: 3, maxStorageGB: 30 })
assert.deepEqual(effectiveQuota(base, plan(end)), base)
const manual = { ...base, source: 'MANUAL', maxStorageGB: 100, maxMembers: 12 }
assert.deepEqual(effectiveQuota(manual, rights), { ...manual, maxStorageGB: 30 })
assert.equal(effectiveQuota(manual, plan(end)).maxStorageGB, 5)
assert.equal(effectiveQuota(manual, resolveTeamEntitlements({ ...team, subscriptionPlan: 'ENTERPRISE' }, [], start)).maxStorageGB, 1024)
assert.equal(effectiveQuota(manual, resolveTeamEntitlements({ ...team, betaGift }, [], start)).maxStorageGB, 1024)
assert.equal(effectiveQuota(manual, resolveTeamEntitlements(paid, [], end)).maxStorageGB, 30)
assert.equal(effectiveQuota({ ...manual, maxStorageGB: 0 }, plan(end)).maxStorageGB, 5)
assert.equal(effectiveQuota(manual, resolveTeamEntitlements({ ...team, status: 'DISABLED' }, [], start)).maxStorageGB, 5)
assert.equal(effectiveQuota({ ...manual, maxStorageGB: 0 }, rights).maxStorageGB, 30)
console.log('PASS calendar, activation, expiry, suspension, higher rights and manual quotas')

async function databaseCases() {
  const db = prisma
  const teamId = '987650'
  const projectId = 'guide-project'
  const owner = 'guide-owner'
  const member = 'guide-member'
  const gib = BigInt(1024 ** 3)
  // The isolated guide fixture starts at 31.875 GiB. Reduce two synthetic
  // archive records to reach exactly one reservation below the 30 GiB limit.
  const original = await getTeamStorageBreakdown(teamId)
  assert.equal(original.totalBytes, gib * BigInt(255) / BigInt(8))
  const archive = await db.video.findMany({ where: { projectId: 'guide-archive' }, take: 2 })
  assert.equal(archive.length, 2)
  await db.video.deleteMany({ where: { id: { in: archive.map(row => row.id) } } })
  const data = await getTeamStorageBreakdown(teamId)
  assert.equal(data.totalBytes, gib * BigInt(239) / BigInt(8))
  assert.equal(data.bySource.history, gib * BigInt(13) / BigInt(8))
  assert.equal(data.recycleBinBytes, gib / BigInt(2))
  assert.equal(data.byProject.get(projectId)?.historyCount, 2)
  const shared = await db.video.findFirstOrThrow({ where: { projectId, version: 3 } })
  const common = { projectId, fileName: 'sample.mp4', uploadCompletedAt: new Date() }
  const alias = await db.projectUpload.create({ data: { ...common, storagePath: shared.originalStoragePath, fileSize: gib } })
  assert.equal((await getTeamStorageBreakdown(teamId)).totalBytes, data.totalBytes)
  await db.projectUpload.delete({ where: { id: alias.id } })
  const quota = async (maxStorageGB: number) => db.$transaction(async tx => {
    await tx.teamQuota.upsert({
      where: { teamId }, create: { teamId, ...base, maxStorageGB }, update: { maxStorageGB },
    })
    await resetStorageNotices(tx, teamId)
  })
  await quota(0)
  assert.equal(await claimStorageNotice(teamId, owner), null)
  const size = Number(gib) / 8
  const prepare = () => reserveUpload(teamId, size, tx => tx.projectUpload.create({
    data: { projectId, fileName: 'sample.mp4', storagePath: randomUUID(), fileSize: size },
  }))
  const results = await Promise.all([prepare(), prepare(), prepare()])
  const issued = results.filter(row => 'id' in row)
  assert.equal(issued.length, 1)
  const reserved = await getTeamStorageBreakdown(teamId)
  assert.equal(reserved.totalBytes, gib * BigInt(30))
  assert.equal(reserved.reservedBytes, BigInt(size))
  const target = { projectUploadId: issued[0].id }
  assert.equal((await validateUploadTarget(target, size + 1))?.status, 400)
  assert.equal(await validateUploadTarget(target, size), null)
  await db.projectUpload.update({ where: { id: issued[0].id }, data: { uploadCompletedAt: new Date() } })
  assert.equal((await getTeamStorageBreakdown(teamId)).totalBytes, gib * BigInt(30))
  const claims = await Promise.all([claimStorageNotice(teamId, owner), claimStorageNotice(teamId, owner)])
  assert.equal(claims.filter(Boolean).length, 1)
  const lease = claims.find(Boolean)!
  await claimStorageNotice(teamId, owner, 'ack', lease.leaseId)
  const memberLease = await claimStorageNotice(teamId, member)
  assert.equal(memberLease?.canManage, false)
  assert.ok(memberLease)
  await claimStorageNotice(teamId, member, 'release', memberLease.leaseId)
  const retried = await claimStorageNotice(teamId, member)
  assert.ok(retried)
  assert.notEqual(retried.leaseId, memberLease.leaseId)
  await claimStorageNotice(teamId, member, 'ack', memberLease.leaseId)
  assert.ok(await claimStorageNotice(teamId, member, 'verify', retried.leaseId))
  await claimStorageNotice(teamId, member, 'ack', retried.leaseId)
  assert.equal(await claimStorageNotice(teamId, member), null)
  assert.equal(await claimStorageNotice(teamId, 'outsider'), null)
  await quota(100)
  assert.equal(await claimStorageNotice(teamId, owner), null)
  await db.projectUpload.delete({ where: { id: issued[0].id } })
  await quota(0)
  assert.equal(await claimStorageNotice(teamId, owner), null)
  const filled = await prepare()
  assert.ok('id' in filled)
  assert.ok(await claimStorageNotice(teamId, owner))
  await db.projectUpload.delete({ where: { id: filled.id } })
  await quota(100)
  assert.equal((await reserveUpload(teamId, Number(gib) + 1, async () => null))?.status, 413)
  assert.equal((await reserveUpload(teamId, size + 1, async () => null))?.status, 413)
  assert.equal((await claimStorageNotice(teamId, owner)), null)
  const extra = await reserveUpload(teamId, size, tx => tx.projectUpload.create({
    data: { projectId, fileName: 'check.mp4', storagePath: randomUUID(), fileSize: size },
  }), true)
  assert.ok('id' in extra)
  await db.projectUpload.delete({ where: { id: extra.id } })
  console.log('PASS shared paths, history, recycle, fixed limits, exact limit, 3 concurrent uploads, user isolation and reset')
}

if (process.argv.includes('--fixture-db')) {
  if (process.env.DATABASE_URL && new URL(process.env.DATABASE_URL).hostname === '127.0.0.1') {
    await databaseCases().finally(() => prisma.$disconnect())
  } else throw new Error('仅支持隔离测试库')
}
