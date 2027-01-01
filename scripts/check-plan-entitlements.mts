/**
 * 免费版与企业版全链路自动化验收脚本（纯函数单元测试 + localhost:3000 真实接口集成测试）。
 *
 * 跑法：
 *   npx tsx scripts/check-plan-entitlements.mts
 *
 * 全程使用带时间戳的一次性测试夹具，结束时在 finally 中彻底清理并读回核对 0 残留。
 */
import 'dotenv/config'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, relative } from 'node:path'
import { PrismaClient } from '@prisma/client'
import { hashPassword } from '../src/lib/encryption'
import {
  ENTERPRISE_PLAN,
  FREE_PLAN,
  LEGACY_ENTITLEMENT_FEATURE_KEY,
  PLAN_ENTITLEMENT_ERROR_CODE,
  resolveTeamEntitlements,
} from '../src/lib/team-entitlements'
import { isTrue1080Source } from '../src/lib/local-1080'
import { isLocal1080AllowedForDimensions, local1080TierLabel, normalizePlaybackQuality } from '../src/lib/playback-quality'

const BASE = process.env.PLAN_CHECK_BASE || 'http://localhost:3000'
if (BASE !== 'http://localhost:3000' || !['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL!).hostname)) {
  throw new Error('Local fixtures only')
}
const prisma = new PrismaClient()
const legacyFeatureExisted = await prisma.platformFeature.findUnique({ where: { key: LEGACY_ENTITLEMENT_FEATURE_KEY } })
const stamp = Date.now()
const failures: string[] = []
let passed = 0

function assert(cond: unknown, label: string, detail?: unknown) {
  if (cond) {
    passed += 1
    console.log(`PASS ${label}`)
  } else {
    const msg = detail !== undefined ? `${label} -> ${JSON.stringify(detail)}` : label
    failures.push(msg)
    console.error(`FAIL ${msg}`)
  }
}

// ============================================================================
// Part 1: Pure unit tests
// ============================================================================
{
  const free = resolveTeamEntitlements({ id: 't1', subscriptionPlan: FREE_PLAN, subscriptionExpiresAt: null }, [])
  assert(free.displayPlan === 'FREE' && free.entitlementTier === 'FREE', 'unit: FREE plan resolves to FREE')
  assert(free.canPlay720p && !free.canPlay1080p && !free.canPlaySourceQuality && !free.canDownloadAssets && !free.canUseInternalComments, 'unit: FREE capabilities match matrix')

  assert(!resolveTeamEntitlements({ subscriptionPlan: FREE_PLAN, subscriptionExpiresAt: null },
    [{ featureKey: 'video_1080p', enabled: true }]).canPlay1080p, 'unit: manual feature cannot lift FREE ceiling')
  assert(!resolveTeamEntitlements({ subscriptionPlan: ENTERPRISE_PLAN, subscriptionExpiresAt: new Date(0) }, []).canDownloadAssets, 'unit: expired enterprise')
  const ent = resolveTeamEntitlements({ id: 't2', subscriptionPlan: ENTERPRISE_PLAN, subscriptionExpiresAt: null }, [])
  assert(ent.displayPlan === 'ENTERPRISE' && ent.isEnterprise, 'unit: ENTERPRISE resolves to ENTERPRISE')
  assert(ent.canPlay1080p && ent.canPlaySourceQuality && ent.canDownloadAssets && ent.canUseInternalComments, 'unit: ENTERPRISE has full capabilities')

  const legacy = resolveTeamEntitlements({ id: 't3', subscriptionPlan: 'BETA', subscriptionExpiresAt: null }, [])
  assert(legacy.displayPlan === 'FREE' && legacy.entitlementTier === 'LEGACY_PRESERVED' && legacy.hasLegacyEntitlement, 'unit: BETA team preserves legacy entitlement')
  assert(legacy.canPlay1080p && legacy.canPlaySourceQuality && legacy.canDownloadAssets && legacy.canUseInternalComments, 'unit: legacy team retains full capabilities')

  const legacyDowngraded = resolveTeamEntitlements(
    { id: 't4', subscriptionPlan: 'BETA', subscriptionExpiresAt: null },
    [{ featureKey: LEGACY_ENTITLEMENT_FEATURE_KEY, enabled: true }],
  )
  assert(legacyDowngraded.hasLegacyEntitlement && legacyDowngraded.canDownloadAssets, 'unit: explicit legacy grant keeps capabilities after cancel')

  assert(normalizePlaybackQuality('2160p', true) === '1080p', 'unit: 2160p migrates to 1080p when allowed')
  assert(normalizePlaybackQuality('2160p', false) === '720p', 'unit: 2160p migrates to 720p on Free team')
  assert(normalizePlaybackQuality('900p', true) === '720p', 'unit: 900p migrates to 720p')
  assert(isTrue1080Source(1920, 1080) === true && isTrue1080Source(1600, 900) === false, 'unit: 900p excluded from 1080p source')
  assert(local1080TierLabel(1600, 900) === '1080P', 'unit: local1080TierLabel never outputs 900P')
  assert(isLocal1080AllowedForDimensions(1600, 900) === false, 'unit: 900p video not mislabelled as 1080P')
}

// ============================================================================
// Part 2: Live HTTP integration tests on localhost:3000
// ============================================================================
if (process.env.STORAGE_PROVIDER === 's3' || !process.env.STORAGE_ROOT) throw new Error('Local storage only')
const fixtureDir = mkdtempSync(join(process.env.STORAGE_ROOT, 'plan-test-'))
const fixturePath = (file: string) => relative(process.env.STORAGE_ROOT!, join(fixtureDir, file))
const createdUserIds: string[] = []
const createdTeamIds: string[] = []
const tokensToLogout: string[] = []

async function login(email: string, password: string): Promise<string> {
  const res = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  const data = await res.json().catch(() => null)
  const token = data?.tokens?.accessToken
  if (!token) throw new Error(`Login failed for ${email}: ${res.status}`)
  tokensToLogout.push(token)
  return token
}

async function loginPlatform(identifier: string, password: string): Promise<string> {
  const res = await fetch(`${BASE}/api/platform/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identifier, password }),
  })
  const data = await res.json().catch(() => null)
  const token = data?.tokens?.accessToken
  if (!token) throw new Error(`Platform login failed for ${identifier}: ${res.status}`)
  return token
}

try {
  for (const [name, size] of [['720', '1280x720'], ['1080', '1920x1080']]) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=size=' + size,
      '-frames:v', '2', '-c:v', 'libx264', join(fixtureDir, name + '.mp4')])
  }
  const pw = `plan-test-${stamp}`
  const hashedPassword = await hashPassword(pw)

  const legacyOwner = await prisma.user.create({
    data: {
      email: `plan-legacy-${stamp}@example.invalid`,
      name: 'PlanLegacyOwner',
      password: hashedPassword,
      passwordSetAt: new Date(),
      phone: `137${String(stamp).slice(-8)}`,
    },
  })
  createdUserIds.push(legacyOwner.id)

  const freeOwner = await prisma.user.create({
    data: {
      email: `plan-free-${stamp}@example.invalid`,
      name: 'PlanFreeOwner',
      password: hashedPassword,
      passwordSetAt: new Date(),
      phone: `138${String(stamp).slice(-8)}`,
    },
  })
  createdUserIds.push(freeOwner.id)

  const platformAdmin = await prisma.user.create({
    data: {
      email: `plan-platform-${stamp}@example.invalid`,
      name: 'PlanPlatformAdmin',
      password: hashedPassword,
      passwordSetAt: new Date(),
      phone: `139${String(stamp).slice(-8)}`,
      isPlatformAdmin: true,
    },
  })
  createdUserIds.push(platformAdmin.id)

  const [legacyToken, freeToken, platformToken] = await Promise.all([
    login(legacyOwner.email, pw),
    login(freeOwner.email, pw),
    loginPlatform(platformAdmin.email, pw),
  ])

  // 1. Legacy user creates a new team -> must default to FREE
  const createTeamRes = await fetch(`${BASE}/api/teams`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}` },
    body: JSON.stringify({ name: `PlanCheckFree-${stamp}` }),
  })
  const createTeamJson = await createTeamRes.json()
  const freeTeamId: string | undefined = createTeamJson?.team?.id
  assert(createTeamRes.status === 201 && freeTeamId, 'api: POST /api/teams creates team', createTeamJson)
  if (freeTeamId) createdTeamIds.push(freeTeamId)
  assert(createTeamJson?.team?.subscriptionPlan === 'FREE', 'api: new team defaults to FREE', createTeamJson?.team?.subscriptionPlan)

  // Also create an Enterprise team for legacyOwner so same user has both FREE & ENTERPRISE teams
  const entTeamRes = await fetch(`${BASE}/api/teams`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}` },
    body: JSON.stringify({ name: `PlanCheckEnt-${stamp}` }),
  })
  const entTeamJson = await entTeamRes.json()
  const entTeamId: string = entTeamJson.team.id
  createdTeamIds.push(entTeamId)

  // Regular user cannot call platform plan API
  const unauthPlatformRes = await fetch(`${BASE}/api/platform/teams/${entTeamId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}` },
    body: JSON.stringify({ action: 'ENABLE_ENTERPRISE', reason: 'unauthorized test' }),
  })
  assert(unauthPlatformRes.status === 401 || unauthPlatformRes.status === 403, 'api: regular user blocked from platform plan API', unauthPlatformRes.status)

  // Platform admin enables Enterprise on entTeamId (reason required check first)
  const emptyReasonRes = await fetch(`${BASE}/api/platform/teams/${entTeamId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${platformToken}` },
    body: JSON.stringify({ action: 'ENABLE_ENTERPRISE', reason: '   ' }),
  })
  assert(emptyReasonRes.status === 400, 'api: platform plan API requires reason', emptyReasonRes.status)

  const enableEntRes = await fetch(`${BASE}/api/platform/teams/${entTeamId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${platformToken}` },
    body: JSON.stringify({ action: 'ENABLE_ENTERPRISE', reason: '自动化验收开通企业版' }),
  })
  const enableEntJson = await enableEntRes.json()
  assert(enableEntRes.status === 200 && enableEntJson?.entitlements?.isEnterprise === true, 'api: platform admin enables Enterprise', enableEntJson?.entitlements)

  // Create projects, videos, folder, upload, asset, photo, share links on FREE & ENTERPRISE teams
  const freeProject = await prisma.project.create({
    data: {
      teamId: freeTeamId!,
      createdById: legacyOwner.id,
      projectCode: `P${String(stamp).slice(-6)}`,
      title: `FreeProj-${stamp}`,
      slug: `free-proj-${stamp}`,
      shareSlug: `free-share-${stamp}`,
      authMode: 'NONE',
      allowAssetDownload: true,
      allowPhotoDownload: true,
    },
  })
  const entProject = await prisma.project.create({
    data: {
      teamId: entTeamId,
      createdById: legacyOwner.id,
      projectCode: `E${String(stamp).slice(-6)}`,
      title: `EntProj-${stamp}`,
      slug: `ent-proj-${stamp}`,
      shareSlug: `ent-share-${stamp}`,
      authMode: 'NONE',
      allowAssetDownload: true,
      allowPhotoDownload: true,
    },
  })

  const freeFolder = await prisma.projectFolder.create({
    data: { projectId: freeProject.id, name: 'Folder1' },
  })
  const freeVideo = await prisma.video.create({
    data: {
      projectId: freeProject.id,
      folderId: freeFolder.id,
      name: 'ClipA',
      version: 1,
      versionLabel: 'v1',
      originalFileName: 'clip.mp4',
      originalFileSize: BigInt(1024),
      originalStoragePath: `teams/${freeTeamId}/projects/${freeProject.id}/videos/v1/original.mp4`,
      preview720Path: fixturePath('720.mp4'),
      preview1080Path: fixturePath('1080.mp4'),
      local1080Status: 'READY',
      duration: 10,
      width: 1920,
      height: 1080,
      status: 'READY',
      approved: true,
    },
  })
  const freeAsset = await prisma.videoAsset.create({
    data: {
      videoId: freeVideo.id,
      fileName: 'ref.pdf',
      originalFileName: 'ref.pdf',
      fileSize: BigInt(100),
      fileType: 'application/pdf',
      storagePath: `teams/${freeTeamId}/projects/${freeProject.id}/videos/v1/ref.pdf`,
      uploadCompletedAt: new Date(),
    },
  })
  const freeUpload = await prisma.projectUpload.create({
    data: {
      projectId: freeProject.id,
      fileName: 'raw.mov',
      originalFileName: 'raw.mov',
      fileSize: BigInt(200),
      fileType: 'video/quicktime',
      storagePath: `teams/${freeTeamId}/projects/${freeProject.id}/uploads/raw.mov`,
      uploadCompletedAt: new Date(),
    },
  })
  const freeAlbum = await prisma.photoAlbum.create({
    data: { projectId: freeProject.id, name: 'Album1' },
  })
  const freePhoto = await prisma.photo.create({
    data: {
      projectId: freeProject.id,
      albumId: freeAlbum.id,
      name: 'Pic1',
      fileName: 'pic1.jpg',
      originalFileName: 'pic1.jpg',
      fileSize: BigInt(500),
      fileType: 'image/jpeg',
      storagePath: `teams/${freeTeamId}/projects/${freeProject.id}/photos/pic1.jpg`,
      status: 'READY',
      uploadCompletedAt: new Date(),
    },
  })

  const entVideo = await prisma.video.create({
    data: {
      projectId: entProject.id,
      name: 'EntClip',
      version: 1,
      versionLabel: 'v1',
      originalFileName: 'ent.mp4',
      originalFileSize: BigInt(2048),
      originalStoragePath: `teams/${entTeamId}/projects/${entProject.id}/videos/v1/original.mp4`,
      preview720Path: fixturePath('720.mp4'),
      preview1080Path: fixturePath('1080.mp4'),
      local1080Status: 'READY',
      duration: 10,
      width: 1920,
      height: 1080,
      status: 'READY',
      approved: true,
    },
  })

  // Share links
  const freeShareLink = await prisma.shareLink.create({
    data: {
      projectId: freeProject.id,
      token: `shfree${stamp}`,
      name: 'FreeShareWithDownload',
      type: 'DELIVERY',
      permissions: ['view', 'comment', 'download'],
      authMode: 'NONE',
      status: 'ACTIVE',
    },
  })
  const entShareDlLink = await prisma.shareLink.create({
    data: {
      projectId: entProject.id,
      token: `shentdl${stamp}`,
      name: 'EntShareWithDownload',
      type: 'DELIVERY',
      permissions: ['view', 'comment', 'download'],
      authMode: 'NONE',
      status: 'ACTIVE',
    },
  })
  const entShareNoDlLink = await prisma.shareLink.create({
    data: {
      projectId: entProject.id,
      token: `shentnodl${stamp}`,
      name: 'EntShareNoDownload',
      type: 'REVIEW',
      permissions: ['view', 'comment'],
      authMode: 'NONE',
      status: 'ACTIVE',
    },
  })

  // 2. Studio video-token enforcement on FREE vs ENTERPRISE
  const free720 = await fetch(`${BASE}/api/studio/video-token?videoId=${freeVideo.id}&projectId=${freeProject.id}&quality=720p`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! },
  })
  assert(free720.status === 200, 'api: FREE team 720p token allowed', free720.status)

  await prisma.video.update({ where: { id: freeVideo.id }, data: { preview720Path: fixturePath('missing.mp4') } })
  const missing = await fetch(`${BASE}/api/studio/video-token?videoId=${freeVideo.id}&projectId=${freeProject.id}&quality=720p`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! },
  })
  assert(missing.status === 409 && !(await missing.json()).token, 'api: missing preview refuses mint even on a cache hit', missing.status)
  await prisma.video.update({ where: { id: freeVideo.id }, data: { preview720Path: fixturePath('720.mp4') } })
  const free1080 = await fetch(`${BASE}/api/studio/video-token?videoId=${freeVideo.id}&projectId=${freeProject.id}&quality=1080p`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! },
  })
  const free1080Json = await free1080.json().catch(() => ({}))
  assert(free1080.status === 403 && free1080Json.code === PLAN_ENTITLEMENT_ERROR_CODE, 'api: FREE team 1080p token blocked with 403', free1080.status)

  const freeSource = await fetch(`${BASE}/api/studio/video-token?videoId=${freeVideo.id}&projectId=${freeProject.id}&quality=source`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! },
  })
  assert(freeSource.status === 403, 'api: FREE team source token blocked with 403', freeSource.status)

  const free2160 = await fetch(`${BASE}/api/studio/video-token?videoId=${freeVideo.id}&projectId=${freeProject.id}&quality=2160p`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! },
  })
  assert(free2160.status === 400, 'api: 2160p quality rejected with 400', free2160.status)

  const ent1080 = await fetch(`${BASE}/api/studio/video-token?videoId=${entVideo.id}&projectId=${entProject.id}&quality=1080p`, {
    headers: { authorization: `Bearer ${legacyToken}`, 'x-team-id': entTeamId },
  })
  const ent1080Json = await ent1080.json().catch(() => ({}))
  assert(ent1080.status === 200 && ent1080Json.token, 'api: ENTERPRISE team 1080p token allowed', ent1080.status)

  const entDlTokenRes = await fetch(`${BASE}/api/videos/${entVideo.id}/download-token`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}`, 'x-team-id': entTeamId },
    body: '{}',
  })
  const entDlJson = await entDlTokenRes.json().catch(() => ({}))
  assert(entDlTokenRes.status === 200 && entDlJson.url, 'api: ENTERPRISE team download-token allowed', entDlTokenRes.status)

  // 3. All download routes blocked on FREE team
  const freeHeaders = { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}`, 'x-team-id': freeTeamId! }
  const dlChecks: Array<[string, RequestInit, string]> = [
    [`/api/videos/${freeVideo.id}/assets/${freeAsset.id}`, { headers: freeHeaders }, 'legacy direct asset'],
    [`/api/videos/${freeVideo.id}/download`, { headers: freeHeaders }, 'single video download'],
    [`/api/videos/${freeVideo.id}/download-token`, { method: 'POST', headers: freeHeaders, body: '{}' }, 'video download-token'],
    [`/api/videos/${freeVideo.id}/assets/${freeAsset.id}/download-token`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ mode: 'download' }) }, 'asset download-token'],
    [`/api/videos/${freeVideo.id}/assets/download-zip`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ assetIds: [freeAsset.id] }) }, 'asset download-zip'],
    [`/api/videos/${freeVideo.id}/assets/download-zip-token`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ assetIds: [freeAsset.id] }) }, 'asset download-zip-token'],
    [`/api/projects/${freeProject.id}/videos/download-zip-token`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ videoIds: [freeVideo.id] }) }, 'batch video zip-token'],
    [`/api/projects/${freeProject.id}/folders/download-zip-token`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ folderId: freeFolder.id }) }, 'folder zip-token'],
    [`/api/projects/${freeProject.id}/photos/download-zip-token`, { method: 'POST', headers: freeHeaders, body: JSON.stringify({ scope: 'project' }) }, 'photos zip-token'],
    [`/api/projects/${freeProject.id}/project-uploads/${freeUpload.id}/download-token`, { method: 'POST', headers: freeHeaders, body: '{}' }, 'project-upload download-token'],
    [`/api/projects/${freeProject.id}/project-uploads/${freeUpload.id}/download`, { headers: freeHeaders }, 'project-upload direct download'],
  ]
  for (const [path, init, label] of dlChecks) {
    const r = await fetch(`${BASE}${path}`, init)
    const j = await r.json().catch(() => ({}))
    assert(r.status === 403 && j.code === PLAN_ENTITLEMENT_ERROR_CODE, `api: FREE blocked on ${label}`, r.status)
  }

  // 4. Share link isolation by resource owning team
  const freeShareMeta = await (await fetch(`${BASE}/api/share/${freeShareLink.token}`)).json()
  assert(freeShareMeta.allowAssetDownload === false && freeShareMeta.allowPhotoDownload === false, 'api: FREE share link disables download even when link has download permission')
  const freeShare1080 = await fetch(`${BASE}/api/share/${freeShareLink.token}/video-token?videoId=${freeVideo.id}&quality=1080p`, {
    headers: { authorization: `Bearer ${freeShareMeta.shareToken}` },
  })
  assert(freeShare1080.status === 403, 'api: Enterprise user on FREE share link still blocked from 1080p', freeShare1080.status)

  const entShareDlMeta = await (await fetch(`${BASE}/api/share/${entShareDlLink.token}`, {
    headers: { authorization: `Bearer ${freeToken}` },
  })).json()
  assert(entShareDlMeta.allowAssetDownload === true, 'api: FREE user on ENTERPRISE share link with download gets allowAssetDownload=true')
  const entShareNoDlMeta = await (await fetch(`${BASE}/api/share/${entShareNoDlLink.token}`, {
    headers: { authorization: `Bearer ${freeToken}` },
  })).json()
  assert(entShareNoDlMeta.allowAssetDownload === false, 'api: ENTERPRISE team does not bypass share link without download permission')

  // 5. Internal comments gating & read-only history on downgrade
  const freeInternalCommentRes = await fetch(`${BASE}/api/comments`, {
    method: 'POST',
    headers: freeHeaders,
    body: JSON.stringify({
      projectId: freeProject.id,
      videoId: freeVideo.id,
      timecode: '00:00:01:00',
      content: 'Should be blocked',
      visibility: 'INTERNAL',
    }),
  })
  assert(freeInternalCommentRes.status === 403, 'api: FREE team blocked from creating INTERNAL video comment', freeInternalCommentRes.status)

  const freePublicCommentRes = await fetch(`${BASE}/api/comments`, {
    method: 'POST',
    headers: freeHeaders,
    body: JSON.stringify({
      projectId: freeProject.id,
      videoId: freeVideo.id,
      timecode: '00:00:01:00',
      content: 'Public comment ok',
      visibility: 'PUBLIC',
    }),
  })
  assert(freePublicCommentRes.status === 200, 'api: FREE team allowed to create PUBLIC video comment', freePublicCommentRes.status)

  const freePhotoInternalRes = await fetch(`${BASE}/api/comments`, {
    method: 'POST',
    headers: freeHeaders,
    body: JSON.stringify({
      projectId: freeProject.id,
      photoId: freePhoto.id,
      content: 'Photo internal blocked',
      visibility: 'INTERNAL',
    }),
  })
  assert(freePhotoInternalRes.status === 403, 'api: FREE team blocked from creating INTERNAL photo comment', freePhotoInternalRes.status)

  // Enterprise creates an internal comment, then downgrades
  const entHeaders = { 'content-type': 'application/json', authorization: `Bearer ${legacyToken}`, 'x-team-id': entTeamId }
  const entInternalRes = await fetch(`${BASE}/api/comments`, {
    method: 'POST',
    headers: entHeaders,
    body: JSON.stringify({
      projectId: entProject.id,
      videoId: entVideo.id,
      timecode: '00:00:02:00',
      content: 'Ent internal note',
      visibility: 'INTERNAL',
    }),
  })
  const entCommentsList = await entInternalRes.json()
  const internalCommentId: string | undefined = Array.isArray(entCommentsList) ? entCommentsList[0]?.id : undefined
  assert(entInternalRes.status === 200 && internalCommentId, 'api: ENTERPRISE creates INTERNAL comment', entInternalRes.status)

  // Cancel Enterprise via platform admin
  const cancelEntRes = await fetch(`${BASE}/api/platform/teams/${entTeamId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${platformToken}` },
    body: JSON.stringify({ action: 'CANCEL_ENTERPRISE', reason: '自动化验收降级测试' }),
  })
  const cancelEntJson = await cancelEntRes.json()
  assert(cancelEntRes.status === 200 && cancelEntJson?.entitlements?.isEnterprise === false, 'api: platform admin cancels Enterprise', cancelEntJson?.entitlements)

  // Replay previously minted Enterprise tokens -> must fail 403 immediately
  const replay1080 = await fetch(`${BASE}/api/content/${ent1080Json.token}`, { headers: { authorization: `Bearer ${legacyToken}` } })
  assert(replay1080.status === 403, 'api: previously minted 1080p token converges to 403 after downgrade', replay1080.status)
  const replayDl = await fetch(`${BASE}${entDlJson.url}`, { headers: { authorization: `Bearer ${legacyToken}` } })
  assert(replayDl.status === 403, 'api: previously minted download token converges to 403 after downgrade', replayDl.status)

  // Downgraded team: team member still reads historical INTERNAL comment, external visitor does NOT, reply/resolve returns 403
  const afterDowngradeMemberRead = await (await fetch(`${BASE}/api/comments?projectId=${entProject.id}`, { headers: entHeaders })).json()
  assert(Array.isArray(afterDowngradeMemberRead) && afterDowngradeMemberRead.some((c: any) => c.id === internalCommentId), 'api: downgraded team keeps read-only access to historical INTERNAL comment')
  const afterDowngradeShareRead = await (await fetch(`${BASE}/api/share/${entShareDlLink.token}/comments`, {
    headers: { authorization: `Bearer ${entShareDlMeta.shareToken}` },
  })).json()
  assert(Array.isArray(afterDowngradeShareRead) && !afterDowngradeShareRead.some((c: any) => c.id === internalCommentId), 'api: external visitor never sees historical INTERNAL comment after downgrade')

  if (internalCommentId) {
    const patchInternalAfterDowngrade = await fetch(`${BASE}/api/comments/${internalCommentId}`, {
      method: 'PATCH',
      headers: entHeaders,
      body: JSON.stringify({ resolved: true }),
    })
    assert(patchInternalAfterDowngrade.status === 403, 'api: downgraded team cannot resolve/modify historical INTERNAL comment', patchInternalAfterDowngrade.status)
  }

  const deleteInternal = await fetch(`${BASE}/api/comments/${internalCommentId}`, { method: 'DELETE', headers: entHeaders })
  assert(deleteInternal.status === 403, 'api: historical internal DELETE denied')
  const replyInternal = await fetch(`${BASE}/api/comments`, {
    method: 'POST', headers: entHeaders, body: JSON.stringify({
      projectId: entProject.id, videoId: entVideo.id, parentId: internalCommentId,
      content: 'Reply test', timecode: '00:00:02:00', visibility: 'PUBLIC',
    }),
  })
  assert(replyInternal.status === 403, 'api: historical internal reply denied', replyInternal.status)

  // Re-enable Enterprise -> historical internal comment operations restore
  const reEnableRes = await fetch(`${BASE}/api/platform/teams/${entTeamId}/plan`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${platformToken}` },
    body: JSON.stringify({ action: 'ENABLE_ENTERPRISE', reason: '自动化验收恢复企业版' }),
  })
  assert(reEnableRes.status === 200, 'api: platform admin re-enables Enterprise', reEnableRes.status)
  if (internalCommentId) {
    const patchInternalRestored = await fetch(`${BASE}/api/comments/${internalCommentId}`, {
      method: 'PATCH',
      headers: entHeaders,
      body: JSON.stringify({ resolved: true }),
    })
    assert(patchInternalRestored.status === 200, 'api: re-enabled Enterprise restores INTERNAL comment operation', patchInternalRestored.status)
  }
  // Use only a disposable team. Verify both subscription dates, manual quota
  // and the original grant after consecutive platform operations.
  for (const plan of ['BETA', 'MONTHLY']) {
    const baseline = {
      subscriptionPlan: plan, subscriptionStartedAt: new Date(stamp - 69 * 86400000),
      subscriptionExpiresAt: plan === 'MONTHLY' ? new Date(stamp + 86400000) : null,
    }
    const id = freeTeamId!
    await prisma.team.update({ where: { id }, data: baseline })
    await prisma.teamQuota.update({ where: { teamId: id }, data: { maxMembers: 37, maxStorageGB: 217, source: 'MANUAL' } })
    const grant = await prisma.teamFeatureGrant.upsert({
      where: { teamId_featureKey: { teamId: id, featureKey: 'video_1080p' } },
      create: { teamId: id, featureKey: 'video_1080p', enabled: true }, update: {},
    })
    for (const round of [1, 2]) {
      for (const action of ['ENABLE_ENTERPRISE','ENABLE_ENTERPRISE','CANCEL_ENTERPRISE','CANCEL_ENTERPRISE']) {
        const res = await fetch(`${BASE}/api/platform/teams/${id}/plan`, {
          method: 'PATCH', headers: { 'content-type': 'application/json', authorization: `Bearer ${platformToken}` },
          body: JSON.stringify({ action, reason: '验收原权益和有效期' }),
        })
        assert(res.ok, `${plan} ${round} ${action}`, res.status)
      }
      const fresh = await login(legacyOwner.email, pw)
      const response = await fetch(`${BASE}/api/teams/${id}/overview`, { headers: { authorization: `Bearer ${fresh}` } })
      const data = await response.json()
      const saved = await prisma.teamFeatureGrant.findUnique({ where: { id: grant.id } })
      assert(data.team?.subscriptionPlan === plan && data.team.subscriptionStartedAt === baseline.subscriptionStartedAt.toISOString() &&
        data.team.subscriptionExpiresAt === (baseline.subscriptionExpiresAt?.toISOString() ?? null) &&
        data.entitlements?.hasLegacyEntitlement && data.quota.maxMembers === 37 && data.quota.maxStorageGB === 5 && data.quota.base.maxStorageGB === 217 &&
        saved?.enabled && saved.updatedAt.valueOf() === grant.updatedAt.valueOf(), `${plan} ${round} exact baseline after login`)
    }
  }
} finally {
  rmSync(fixtureDir, { recursive: true, force: true })
  for (const tok of tokensToLogout) {
    await fetch(`${BASE}/api/auth/logout`, { method: 'POST', headers: { authorization: `Bearer ${tok}` } }).catch(() => null)
  }
  if (createdTeamIds.length > 0) {
    await prisma.project.deleteMany({ where: { teamId: { in: createdTeamIds } } })
    await prisma.team.deleteMany({ where: { id: { in: createdTeamIds } } })
  }
  if (!legacyFeatureExisted) {
    await prisma.platformFeature.deleteMany({ where: { key: LEGACY_ENTITLEMENT_FEATURE_KEY, grants: { none: {} }, createdAt: { gte: new Date(stamp) } } })
  }
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } })
  }
  const leftoverTeams = await prisma.team.count({ where: { name: { contains: String(stamp) } } })
  const leftoverUsers = await prisma.user.count({ where: { email: { contains: String(stamp) } } })
  assert(leftoverTeams === 0 && leftoverUsers === 0, 'cleanup: 0 leftover test fixtures in DB', { leftoverTeams, leftoverUsers })
  await prisma.$disconnect()
}

console.log(`\nSummary: ${passed} passed, ${failures.length} failed`)
if (failures.length > 0) process.exit(1)
