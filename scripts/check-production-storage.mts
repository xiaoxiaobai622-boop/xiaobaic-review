import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { NextRequest } from 'next/server'
import { prisma } from '../src/lib/db'
import { getRedis } from '../src/lib/redis'
import { checkTeamStorageQuota, getTeamStorageBreakdown } from '../src/lib/platform-access'
import { getPlatformTeamsList, getTeamOverview } from '../src/lib/platform-team-360'
import { createRecycleBinItem, permanentlyDeleteRecycleBinItem, restoreRecycleBinItem } from '../src/lib/recycle-bin'
import { claimStorageNotice } from '../src/lib/team-storage-notice'
import { reserveUpload, validateUploadTarget } from '../src/lib/team-upload-quota'
import { getFilePath, TUS_TMP_DIR } from '../src/lib/storage'
import { CREATOR_GIFT_ID } from '../src/lib/creator-gift'
import { PLAN_STORAGE_GB } from '../src/lib/plan-storage'
import { addBeijingMonths } from '../src/lib/beta-gift'

const database = new URL(process.env.DATABASE_URL ?? '')
if (database.hostname !== '127.0.0.1' || process.env.REDIS_HOST !== '127.0.0.1' || !process.env.STORAGE_ROOT || process.env.STORAGE_PROVIDER === 's3') {
  throw new Error('仅支持独立本地测试库和本地存储')
}
for (const key of ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'SHARE_TOKEN_SECRET']) process.env[key] = randomBytes(32).toString('hex')
const { issueAdminTokens } = await import('../src/lib/auth')
const { GET: overview } = await import('../src/app/api/teams/[id]/overview/route')
const limit = PLAN_STORAGE_GB.CREATOR * 1024 ** 3
const free = PLAN_STORAGE_GB.FREE * 1024 ** 3
const createdAt = new Date('2026-12-01T00:00:00Z')
const startsAt = new Date(Date.now() - 60000)
const user = await prisma.user.create({ data: { email: randomUUID() + '@example.invalid', name: 'QA', password: randomUUID(), phone: '19900000777', onboardingCompleted: true } })
const token = await issueAdminTokens(user)
await prisma.creatorGiftCampaign.create({ data: {
  id: CREATOR_GIFT_ID, batchId: 'isolated-meter', startsAt, expiresAt: addBeijingMonths(startsAt, 1),
  actor: 'QA', reason: 'test', manifestSha256: 'test', issuedCount: 8,
} })
const projects = new Map<string, string>()
async function seed(teamId: string, bytes: number) {
  await prisma.team.create({ data: { id: teamId, name: teamId, slug: teamId, shareKey: randomUUID(),
    subscriptionPlan: 'BETA', createdAt, createdById: user.id } })
  await prisma.teamMember.create({ data: { teamId, role: 'OWNER', userId: user.id } })
  await prisma.teamCreatorGift.create({ data: { teamId, teamCreatedAt: createdAt, campaignId: CREATOR_GIFT_ID } })
  const id = 'qa-' + teamId
  await prisma.project.create({ data: { id, title: id, projectCode: id, slug: id, shareSlug: id, teamId, createdById: user.id } })
  projects.set(teamId, id)
  await video(teamId, bytes, 'READY')
}
async function video(teamId: string, bytes: number, status: 'UPLOADING' | 'ERROR' | 'READY', deleted = false) {
  const id = randomUUID()
  const projectId = projects.get(teamId)!
  const originalStoragePath = id + '.mp4'
  const row = await prisma.video.create({ data: {
    id, projectId, name: id, version: 1, versionLabel: 'V1', originalFileName: 'qa.mp4', originalStoragePath,
    originalFileSize: bytes, status, width: 1280, height: 720, duration: 1, createdAt, deletedAt: deleted ? new Date() : null,
  } })
  if (deleted) await recycle(row)
  return row
}
async function recycle(row: { id: string; projectId: string; originalStoragePath: string }) {
  return createRecycleBinItem(prisma, row.projectId, {
    itemType: 'VIDEO', itemName: 'qa', metadata: { videoId: row.id }, paths: [row.originalStoragePath],
  })
}
async function check(teamId: string, expected: number, reserved = 0, bin = reserved, cap = limit) {
  const data = await getTeamStorageBreakdown(teamId)
  assert.equal(data.totalBytes, BigInt(expected))
  assert.equal(data.reservedBytes, BigInt(reserved))
  assert.equal(data.recycleBinBytes, BigInt(bin))
  const remaining = Math.max(0, cap - expected)
  const gate = await checkTeamStorageQuota(teamId, remaining)
  assert.equal(gate.allowed, expected <= cap)
  assert.equal(gate.availableBytes, BigInt(remaining))
  assert.equal((await checkTeamStorageQuota(teamId, remaining + 1)).allowed, false)
  const summary = (await getTeamOverview(teamId))!.storage
  assert.equal(summary.totalBytes, expected)
  assert.equal(summary.availableBytes, remaining)
  const list = (await getPlatformTeamsList()).find(row => row.id === teamId)!
  assert.equal(list.storage.totalBytes, expected)
  assert.equal(list.quota.maxStorageGB * 1024 ** 3, cap)
  assert.equal(list.storage.reservedBytes, reserved)
  const response = await overview(new NextRequest('http://localhost/api/teams/' + teamId + '/overview?storage=1', {
    headers: { authorization: 'Bearer ' + token.accessToken, 'x-team-id': teamId },
  }), { params: Promise.resolve({ id: teamId }) })
  assert.equal(response.status, 200)
  const { usage, quota } = await response.json()
  assert.equal(quota.maxStorageGB * 1024 ** 3, cap)
  assert.equal(usage.totalBytes, String(expected))
  assert.equal(usage.reservedBytes, String(reserved))
  assert.equal(usage.availableBytes, String(remaining))
  assert.equal(BigInt(usage.usedBytes) + BigInt(usage.recycleBinBytes), BigInt(expected))
  console.log('PASS', teamId, 'display/overview/list/detail/gate', expected, 'reserved', reserved, 'available', remaining)
}
async function checkOverage(teamId: string, expected: number, bin: number) {
  const projectId = projects.get(teamId)!
  const saved = await prisma.teamQuota.findUniqueOrThrow({ where: { teamId } })
  const { GET: playback } = await import('../src/app/api/studio/video-token/route')
  const original = await prisma.video.findFirstOrThrow({ where: { projectId, status: 'READY' } })
  const preview720Path = original.id + '.preview.mp4'
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1280x720:r=10:d=1', '-an',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', getFilePath(preview720Path)])
  await prisma.video.update({ where: { id: original.id }, data: { preview720Path } })
  const play = async () => {
    const response = await playback(new NextRequest('http://localhost/api/studio/video-token?projectId=' + projectId + '&videoId=' + original.id + '&quality=720p', {
      headers: { authorization: 'Bearer ' + token.accessToken, 'x-team-id': teamId },
    }))
    assert.equal(response.status, 200)
  }
  const blocked = await reserveUpload(teamId, 1, async () => null)
  assert.equal(blocked?.status, 413)
  await play()
  const notice = await claimStorageNotice(teamId, user.id)
  assert.equal(notice?.limit, String(limit))
  assert.equal(notice?.used, String(expected))
  await claimStorageNotice(teamId, user.id, 'ack', notice!.leaseId)
  assert.equal(await claimStorageNotice(teamId, user.id), null)
  const toRelease = expected - limit + 1
  await prisma.video.update({ where: { id: original.id }, data: { originalFileSize: original.originalFileSize - BigInt(toRelease) } })
  const old = await video(teamId, toRelease, 'READY', true)
  const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { projectId, metadata: { path: ['videoId'], equals: old.id } } })
  await check(teamId, expected, 0, bin + toRelease)
  assert.ok(await permanentlyDeleteRecycleBinItem(item.id))
  await check(teamId, limit - 1, 0, bin)
  assert.equal(await claimStorageNotice(teamId, user.id), null)
  const upload = await reserveUpload(teamId, 1, tx => tx.projectUpload.create({
    data: { projectId, storagePath: randomUUID(), fileName: 'last-byte', fileSize: 1 },
  }))
  assert.ok('id' in upload)
  const next = await claimStorageNotice(teamId, user.id)
  assert.ok(next)
  await claimStorageNotice(teamId, user.id, 'ack', next.leaseId)
  assert.equal(await claimStorageNotice(teamId, user.id), null)
  await play()
  assert.ok(existsSync(getFilePath(preview720Path)))
  assert.deepEqual(await prisma.teamQuota.findUniqueOrThrow({ where: { teamId } }), saved)
  console.log('PASS', teamId, 'overage, 720p, blocked new bytes, purge, refill, notice and retained quota row')
}
async function checkS3() {
  let mode = 'absent'
  let heads = 0
  const server = createServer((request, response) => {
    const url = new URL(request.url!, 'http://127.0.0.1')
    if (request.method === 'HEAD') {
      heads++
      const present = mode === 'present' || (mode === 'reappears' && heads === 2)
      response.writeHead(present ? 200 : mode === 'denied' ? 403 : 404, present ? { 'Content-Length': 53 } : {})
      response.end()
      return
    }
    if (mode === 'list-error') {
      response.writeHead(503).end()
      return
    }
    response.setHeader('Content-Type', 'application/xml')
    const key = url.searchParams.get('prefix')
    const multipart = url.searchParams.has('uploads')
    const name = multipart ? 'ListMultipartUploadsResult' : 'ListBucketResult'
    const entry = multipart && mode === 'multipart' ? '<Upload><Key>' + key + '</Key></Upload>' :
      !multipart && mode === 'listed' ? '<Contents><Key>' + key + '</Key></Contents>' : ''
    response.end('<' + name + '><IsTruncated>' + (mode === 'truncated') + '</IsTruncated>' + entry + '</' + name + '>')
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  Object.assign(process.env, {
    STORAGE_PROVIDER: 's3', S3_ENDPOINT: 'http://127.0.0.1:' + address.port, S3_BUCKET: 'isolated-test',
    S3_ACCESS_KEY_ID: 'local-test', S3_SECRET_ACCESS_KEY: 'local-test', S3_FORCE_PATH_STYLE: 'true',
  })
  try {
    const id = '390733'
    const failed = await prisma.video.findFirstOrThrow({ where: { projectId: projects.get(id), status: 'ERROR', originalFileSize: 599254030 } })
    await prisma.video.updateMany({ where: { projectId: failed.projectId, status: 'ERROR', id: { not: failed.id } }, data: { status: 'READY' } })
    const baseline = 463144614 + 27
    for (const [caseName, charge] of [
      ['absent', 0], ['present', 53], ['reappears', 53], ['multipart', 599254030],
      ['listed', 599254030], ['truncated', 599254030], ['denied', 599254030], ['list-error', 599254030],
    ] as const) {
      mode = caseName
      heads = 0
      const storage = await getTeamStorageBreakdown(id)
      assert.equal(storage.totalBytes, BigInt(baseline + charge), caseName)
      if (mode === 'absent') assert.equal(heads, 2)
      console.log('PASS local S3 responses', mode, 'charge', charge)
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

try {
  mkdirSync(TUS_TMP_DIR, { recursive: true })
  for (const [teamId, count, reserved, total, bin] of [
    ['126232', 5, 107445057, 728123428, 151512055],
    ['549836', 2, 2137991922, 5269518179, 3131854362],
    ['826299', 15, 1787752741, 1911958721, 1799613390],
  ] as const) {
    await seed(teamId, total - bin)
    await video(teamId, bin - reserved, 'READY', true)
    for (let i = 0; i < count; i++) {
      await video(teamId, Math.floor(reserved / count) + (i < reserved % count ? 1 : 0), 'UPLOADING', true)
    }
    await check(teamId, total, reserved, bin)
  }
  const teamId = '549836'
  const projectId = projects.get(teamId)!
  const item = await prisma.recycleBinItem.findFirstOrThrow({ where: { projectId, itemType: 'VIDEO' }, orderBy: { deletedAt: 'desc' } })
  const row = await prisma.video.findFirstOrThrow({ where: { id: (item.metadata as { videoId: string }).videoId, deletedAt: { not: null } } })
  assert.equal(row.status, 'UPLOADING')
  assert.ok((await restoreRecycleBinItem(item.id, projectId)).ok)
  await check(teamId, 5269518179, 2137991922, 3131854362 - Number(row.originalFileSize))
  await prisma.video.update({ where: { id: row.id }, data: { deletedAt: new Date() } })
  const again = await recycle(row)
  assert.ok(await permanentlyDeleteRecycleBinItem(again.id))
  const released = Number(row.originalFileSize)
  await check(teamId, 5269518179 - released, 2137991922 - released, 3131854362 - released)
  await check('126232', 728123428, 107445057, 151512055)
  const remaining = limit - 5269518179 + released
  const filler = await video(teamId, remaining - 1, 'READY')
  const upload = () => reserveUpload(teamId, 1, tx => tx.projectUpload.create({
    data: { projectId, fileName: 'qa', storagePath: randomUUID(), fileSize: 1 },
  }))
  const attempts = await Promise.all([upload(), upload(), upload()])
  const accepted = attempts.filter(result => 'id' in result)
  assert.equal(accepted.length, 1)
  assert.equal(await validateUploadTarget({ projectUploadId: accepted[0].id }, 1), null)
  await check(teamId, limit, 2137991922 - released + 1, 3131854362 - released)
  const notices = await Promise.all([claimStorageNotice(teamId, user.id), claimStorageNotice(teamId, user.id)])
  assert.equal(notices.filter(Boolean).length, 1)
  const receipt = notices.find(Boolean)!
  assert.equal(receipt.used, String(limit))
  await claimStorageNotice(teamId, user.id, 'ack', receipt.leaseId)
  assert.equal(await claimStorageNotice(teamId, user.id), null)
  await prisma.projectUpload.update({ where: { id: accepted[0].id }, data: { uploadCompletedAt: new Date() } })
  await check(teamId, limit, 2137991922 - released, 3131854362 - released)
  await prisma.video.delete({ where: { id: filler.id } })
  console.log('PASS restore, purge, isolation, concurrent last byte, completion and single reminder')
  for (const [id, declared, expected] of [['390733', 599254030, 463144614], ['665876', 1018849786, 1018849786]] as const) {
    await seed(id, expected)
    const failed = await video(id, declared, 'ERROR')
    await check(id, expected)
    writeFileSync(getFilePath(failed.originalStoragePath), Buffer.alloc(17))
    await check(id, expected + 17)
    await prisma.video.update({ where: { id: failed.id }, data: { preview720Path: 'derived-' + failed.id } })
    writeFileSync(getFilePath('derived-' + failed.id), Buffer.alloc(7))
    await check(id, expected + 17)
    const shared = await prisma.projectUpload.create({ data: {
      projectId: failed.projectId, fileName: 'qa', storagePath: failed.originalStoragePath,
      fileSize: declared, uploadCompletedAt: new Date(),
    } })
    await check(id, expected + declared)
    await prisma.projectUpload.delete({ where: { id: shared.id } })
    await check(id, expected + 17)
    assert.ok(existsSync(getFilePath('derived-' + failed.id)))
    const missing = await video(id, 27, 'ERROR')
    writeFileSync(join(TUS_TMP_DIR, missing.id + '.info'), JSON.stringify({ metadata: { videoId: missing.id } }))
    await check(id, expected + 44)
    assert.equal((await prisma.video.findUniqueOrThrow({ where: { id: failed.id } })).originalFileSize, BigInt(declared))
  }
  await seed('915127', 56197244515 - 251939499)
  await prisma.teamQuota.create({ data: { teamId: '915127', source: 'MANUAL', maxStorageGB: 100, maxMembers: 5 } })
  await video('915127', 251939499, 'READY', true)
  const paths = Array.from({ length: 10 }, (_, i) => 'legacy-' + i)
  for (let i = 0; i < paths.length; i++) {
    writeFileSync(getFilePath(paths[i]), Buffer.alloc(i === 9 ? 145892747 - 9 * 1000 : 1000))
  }
  for (const itemType of ['FOLDER', 'PROJECT_UPLOAD']) {
    await createRecycleBinItem(prisma, projects.get('915127')!, { itemType, itemName: 'legacy', paths })
  }
  await check('915127', 56343137262, 0, 397832246)
  const unknown = await createRecycleBinItem(prisma, projects.get('915127')!, { itemType: 'FOLDER', itemName: 'missing', paths: ['unknown'] })
  assert.equal((await checkTeamStorageQuota('915127', 1)).allowed, false)
  assert.equal((await getTeamStorageBreakdown('915127')).unresolvedObjects, 1)
  await permanentlyDeleteRecycleBinItem(unknown.id)
  console.log('PASS 10 legacy paths, deduplication, unknown and manual quota')
  const unknownSize = await video('665876', 0, 'ERROR')
  writeFileSync(getFilePath(unknownSize.originalStoragePath), Buffer.alloc(29))
  await check('665876', 1018849786 + 44 + 29)
  await prisma.video.delete({ where: { id: unknownSize.id } })
  await seed('387414', 47813755367 - 264536968)
  await prisma.team.update({ where: { id: '387414' }, data: {
    subscriptionPlan: 'MONTHLY', subscriptionExpiresAt: new Date('2026-10-04T05:11:04.014Z'),
  } })
  await prisma.teamQuota.create({ data: { teamId: '387414', source: 'PLAN', maxStorageGB: 50, maxMembers: 10 } })
  await video('387414', 264536968, 'READY', true)
  await check('387414', 47813755367, 0, 264536968)
  await seed('298063', 9088004871)
  await check('298063', 9088004871)
  assert.equal(await claimStorageNotice('298063', user.id), null)
  await checkOverage('915127', 56343137262, 397832246)
  await checkOverage('387414', 47813755367, 264536968)
  const expired = new Date('2026-10-01T00:00:00Z')
  await prisma.creatorGiftCampaign.update({ where: { id: CREATOR_GIFT_ID }, data: {
    startsAt: expired, expiresAt: addBeijingMonths(expired, 1),
  } })
  // Use a valid creation date before the simulated expired window.
  for (const id of ['298063', '915127', '387414']) {
    const before = new Date('2026-09-01T00:00:00Z')
    await prisma.team.update({ where: { id }, data: { createdAt: before } })
    await prisma.teamCreatorGift.update({ where: { teamId: id }, data: { teamCreatedAt: before } })
    const row = (await getTeamOverview(id))!
    assert.equal(row.team.entitlements.creatorGift?.status, 'EXPIRED')
    assert.equal(row.quota.maxStorageGB, 5)
    assert.equal((await reserveUpload(id, 1, async () => null))?.status, 413)
  }
  await check('298063', 9088004871, 0, 0, free)
  const expiredNotice = await claimStorageNotice('298063', user.id)
  assert.equal(expiredNotice?.limit, String(free))
  await claimStorageNotice('298063', user.id, 'ack', expiredNotice!.leaseId)
  assert.equal(await claimStorageNotice('298063', user.id), null)
  for (const id of ['915127', '387414']) assert.equal(await claimStorageNotice(id, user.id), null)
  console.log('PASS 30 to 5 GiB, expired gift, new overage and continuous full interval')
  await checkS3()

} finally {
  getRedis().disconnect()
  await prisma.$disconnect()
}
