import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { prisma } from '../src/lib/db'
import { hashPassword } from '../src/lib/encryption'
import { allocateTeamId } from '../src/lib/team-id'
import { buildOverwritePlan, findMatchingVideoTargets, getOverwriteTargets, type OverwriteTarget } from '../src/lib/overwrite-plan'

// Run against the local dev service and disposable local database/storage fixtures.
const BASE = process.env.SHARE_CHECK_BASE || 'http://localhost:3000'
const stamp = Date.now()
const failures: string[] = []
const teamSlug = `bov-${stamp}`
const ownerEmail = `bov-owner-${stamp}@example.invalid`
const ownerPw = randomBytes(24).toString('hex')
const UPLOAD_KEYS = [
  'bulkOverwrite',
  'overwriteConfirmTitle',
  'overwriteConfirmDescription',
  'overwriteInto',
  'overwriteSkipped',
  'overwriteNothingMatched',
  'overwriteProgress',
  'overwritePartial',
  'overwriteFailed',
  'overwriteRoot',
  'overwriteChooseTarget',
  'overwriteTargetMoved',
  'overwriteTargetDeleted',
]
const LOCALES = ['zh', 'en', 'de', 'nl']
const HERE = dirname(fileURLToPath(import.meta.url))
const STORAGE_ROOT = join(HERE, '..', process.env.STORAGE_ROOT?.replace(/^\.\//, '') || 'uploads')

type PlanItem = { id: string; fileName: string; fileType: string | null; transcodeStatus: string }
function report(ok: boolean, label: string, kind: '行为' | '结构' | '文案', detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} [${kind}] ${label}${detail ? ` → ${detail}` : ''}`)
  if (!ok) failures.push(`${label}${detail ? ` — ${detail}` : ''}`)
}

function readSource(rel: string): string | null {
  const file = join(HERE, '..', 'src', rel)
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, json: await res.json().catch(() => null) }
}

/** 收进来但还没覆盖的文件：一条 ProjectUpload 加一个真存在于磁盘上的原片。 */
async function collectFile(projectId: string, displayFileName: string, storageName: string) {
  const storagePath = `tests/${stamp}/${storageName}`
  const absolute = join(STORAGE_ROOT, storagePath)
  mkdirSync(dirname(absolute), { recursive: true })
  writeFileSync(absolute, Buffer.alloc(2048, 7))
  return prisma.projectUpload.create({
    data: {
      projectId,
      fileName: storageName,
      originalFileName: displayFileName,
      fileSize: BigInt(2048),
      fileType: 'video/mp4',
      storagePath,
      category: 'project',
      uploadCompletedAt: new Date(),
      transcodeStatus: 'READY',
    },
  })
}

const ready = (id: string, fileName: string): PlanItem => ({ id, fileName, fileType: 'video/mp4', transcodeStatus: 'READY' })

try {
  const owner = await prisma.user.create({
    data: { email: ownerEmail, name: 'bov-owner', password: await hashPassword(ownerPw), passwordSetAt: new Date(), phone: `139${String(stamp).slice(-8)}` },
  })
  const team = await prisma.team.create({
    data: {
      id: await allocateTeamId(prisma),
      name: teamSlug, slug: teamSlug, shareKey: teamSlug, createdById: owner.id,
      subscriptionPlan: 'BETA',
      members: { create: { userId: owner.id, role: 'OWNER', status: 'ACTIVE' } },
    },
  })
  const project = await prisma.project.create({
    data: {
      teamId: team.id, createdById: owner.id,
      projectCode: `BO${String(stamp).slice(-7)}`, title: `bov-${stamp}`,
      slug: `bov-${stamp}`, shareSlug: `bovs-${stamp}`,
    },
  })
  const login = await call('POST', '/api/auth/login', '', { email: ownerEmail, password: ownerPw })
  const token = login.json?.tokens?.accessToken as string | undefined
  if (!token) throw new Error(`登录失败 → ${login.status}`)

  const makeVideo = (name: string, folderId: string | null, version = 1) => prisma.video.create({
    data: {
      projectId: project.id, folderId, name, version, versionLabel: `v${version}`,
      originalFileName: `${name}.mp4`, originalFileSize: BigInt(2048),
      originalStoragePath: `tests/${stamp}/existing-${name}-${version}.mp4`,
      preview720Path: `tests/${stamp}/preview-${name}-${version}.mp4`,
      sourceQualityBytes: BigInt(4096),
      duration: 12, width: 1920, height: 1080, status: 'READY',
    },
  })
  const promote = (uploadId: string, request: unknown) =>
    call('POST', `/api/projects/${project.id}/project-uploads/${uploadId}/promote`, token, request)
  const folder = await prisma.projectFolder.create({ data: { projectId: project.id, name: '正片' } })
  const extraFolder = await prisma.projectFolder.create({ data: { projectId: project.id, name: '备选' } })
  const rootVideo = await makeVideo('宣传片', null)
  const episode = await makeVideo('第 02 集', folder.id)
  const target: OverwriteTarget = { videoId: episode.id, name: episode.name, folderId: folder.id, folderName: folder.name }
  const annotation = await prisma.comment.create({
    data: { projectId: project.id, videoId: episode.id, videoVersion: 1, timecode: '00:00:01:00', content: 'v1 批注', userId: owner.id },
  })
  const differentlyNamed = await collectFile(project.id, '第 02 集终版.mp4', 'final.mp4')
  const listed = (await call('GET', `/api/projects/${project.id}/project-uploads`, token)).json?.uploads
  report(listed?.some((item: { id: string; fileName: string }) => item.id === differentlyNamed.id && item.fileName === '第 02 集终版.mp4'), 'A1 收录列表显示原始文件名', '行为')

  const staleVersion = await promote(differentlyNamed.id, { target, expectedVersion: 1 })
  report(staleVersion.status === 409 && staleVersion.json?.code === 'VERSION_CHANGED' && staleVersion.json?.version === 2
    && await prisma.projectUpload.count({ where: { id: differentlyNamed.id } }) === 1,
    'A1b 已显示的版本号变化时先拒绝，收录文件保留', '行为')
  const ordinary = await promote(differentlyNamed.id, { target, expectedVersion: 2 })
  report(ordinary.status === 200 && ordinary.json?.version === 2 && ordinary.json?.folderId === folder.id, 'A2 不同名普通素材写入指定文件夹与版本组', '行为', `HTTP ${ordinary.status}`)
  const folderVersions = await prisma.video.findMany({ where: { projectId: project.id, name: episode.name } })
  report(folderVersions.length === 2 && folderVersions.every(video => video.folderId === folder.id), 'A3 同组两版留在正片，根目录无副本', '行为')
  const workspace = await call('GET', `/api/projects/${project.id}?includeComments=false`, token)
  report(workspace.status === 200 && workspace.json.videos.find((video: { id: string }) => video.id === episode.id)?.sourceQualityBytes === '4096',
    'A3b 带原始画质转码大小的视频可在工作区读取', '行为', `HTTP ${workspace.status}`)
  const comments = await call('GET', `/api/comments?projectId=${project.id}`, token)
  report(comments.status === 200 && comments.json.some((comment: { id: string; videoId: string }) => comment.id === annotation.id && comment.videoId === episode.id), 'A4 重新拉取后 v1 批注仍指向旧版', '行为')
  report(await prisma.projectUpload.count({ where: { id: differentlyNamed.id } }) === 0, 'A5 成功后该文件离开收录区', '行为')

  const rolledVideo = await makeVideo(rootVideo.name, null, 2)
  const rollback = await call('POST', `/api/videos/${rolledVideo.id}`, token, { action: 'rollback-to-collection' })
  const retained = rollback.status === 200 ? await promote(rollback.json.uploadId, { target }) : rollback
  const dbRetained = await prisma.video.findUnique({ where: { id: rolledVideo.id } })
  report(rollback.status === 200 && retained.status === 200 && retained.json?.reusedTranscode && dbRetained?.status === 'READY'
    && dbRetained.folderId === folder.id && dbRetained.name === episode.name && dbRetained.version === 3
    && dbRetained.preview720Path === rolledVideo.preview720Path, 'A6 实际回退后复用同一视频及转码文件，覆盖到其他目录/版本组', '行为', `回退 ${rollback.status}，覆盖 ${retained.status}`)

  const rootUpload = await collectFile(project.id, '宣传片.mp4', 'root.mp4')
  const root = await promote(rootUpload.id, { videoName: rootVideo.name })
  report(root.status === 200 && root.json?.folderId === null && root.json?.version === 2, 'A7 旧调用仍能覆盖根目录', '行为', `HTTP ${root.status}`)

  const staleUpload = await collectFile(project.id, '第 02 集.mp4', 'stale.mp4')
  const move = await call('PATCH', `/api/videos/${episode.id}`, token, { folderId: extraFolder.id, moveGroup: true })
  report(move.status === 200, 'A8a 通过正式接口移动整个版本组', '行为', `HTTP ${move.status}`)
  const moved = await promote(staleUpload.id, { target })
  report(moved.status === 409 && moved.json?.code === 'TARGET_MOVED' && moved.json?.target?.folderName === extraFolder.name
    && await prisma.projectUpload.count({ where: { id: staleUpload.id } }) === 1, 'A8 移动冲突返回最新位置并保留收录', '行为', `HTTP ${moved.status}`)
  const reconfirm = await promote(staleUpload.id, { target: moved.json?.target, matchFileName: true })
  report(reconfirm.status === 200 && reconfirm.json?.folderId === extraFolder.id && reconfirm.json?.version === 4, 'A9 用户重新确认后唯一同名覆盖到最新位置', '行为')

  const failedUpload = await collectFile(project.id, '收录失败保留.mp4', 'failed.mp4')
  await prisma.video.update({ where: { id: episode.id }, data: { deletedAt: new Date() } })
  const deleted = await promote(failedUpload.id, { target: moved.json?.target })
  report(deleted.status === 409 && deleted.json?.code === 'TARGET_DELETED'
    && await prisma.projectUpload.count({ where: { id: failedUpload.id } }) === 1
    && await prisma.video.count({ where: { projectId: project.id, name: episode.name } }) === 3, 'A10 已删除的目标不会产生版本或新视频', '行为', `HTTP ${deleted.status}`)

  const upper = await makeVideo('Trailer', folder.id)
  await makeVideo('trailer', extraFolder.id)
  const ambiguousUpload = await collectFile(project.id, 'TRAILER.mp4', 'ambiguous.mp4')
  const ambiguous = await promote(ambiguousUpload.id, {
    target: { videoId: upper.id, name: upper.name, folderId: folder.id, folderName: folder.name }, matchFileName: true,
  })
  report(ambiguous.status === 409 && ambiguous.json?.code === 'TARGET_NOT_UNIQUE'
    && await prisma.projectUpload.count({ where: { id: ambiguousUpload.id } }) === 1, 'A11 服务端复核同名歧义并保留文件', '行为')
  await prisma.project.update({ where: { id: project.id }, data: { enableRevisions: true, maxRevisions: 1 } })
  const capped = await promote(failedUpload.id, { target: { videoId: rootVideo.id, name: rootVideo.name, folderId: null, folderName: null } })
  report(capped.status === 400 && capped.json?.code === 'MAX_REVISIONS' && await prisma.projectUpload.count({ where: { id: failedUpload.id } }) === 1, 'A12 版本上限继续阻止覆盖', '行为')
  const denied = await call('POST', `/api/projects/${project.id}/project-uploads/${failedUpload.id}/promote`, '', { target })
  report(denied.status === 401 || denied.status === 403, 'A13 未登录无法覆盖', '行为')

  const targets = getOverwriteTargets([
    rootVideo, episode, { ...episode, id: 'episode-v2', version: 2 }, upper,
    { ...upper, id: 'lower', name: 'trailer', folderId: extraFolder.id },
  ], [folder, extraFolder], [{ name: episode.name, deletedVersions: [5], rolledBackVersions: [6] }])
  report(targets.find(item => item.name === episode.name)?.nextVersion === 7, 'B0 候选下一版考虑回收站及回退占用的历史编号', '行为')
  report(targets.length === 4 && targets.find(item => item.name === episode.name)?.videoId === 'episode-v2', 'B1 每组只列一次，候选含根目录和全部文件夹', '行为')
  const plan = buildOverwritePlan([
    ready('same', '第 02 集.mp4'),
    ready('root', '宣传片.MOV'),
    ready('ambiguous', 'TRAILER.mp4'),
    ready('no-match', '未匹配.mp4'),
    { ...ready('processing', '第 02 集.mp4'), transcodeStatus: 'PROCESSING' },
    { ...ready('image', '宣传片.jpg'), fileType: 'image/jpeg' },
  ], targets)
  report(plan.matches.length === 2 && plan.matches[0].target.folderName === '正片' && plan.matches[1].target.folderId === null, 'B2 唯一同名显示准确目录，去扩展名', '行为')
  report(plan.skipped.map(file => file.reason).join() === 'ambiguous,noMatch,processing,notVideo', 'B3 每条跳过项都有原因', '行为')
  report(findMatchingVideoTargets('trailer.MOV', targets).length === 2, 'B4 匹配大小写不敏感，同名时由用户手动选择', '行为')

  // ── C 界面接线（结构；动手前该红）────────────────────────────────────
  const ui = readSource('components/ProjectUploadsBlock.tsx') || ''
  report(/bulkOverwrite|handleBulkOverwrite/.test(ui), 'C1 批量条里有「覆盖到同名视频」入口', '结构')
  report(/overwriteConfirmTitle/.test(ui), 'C2 动手前有确认弹窗', '结构')
  report(/buildOverwritePlan/.test(ui), 'C3 弹窗与执行都吃同一份计划（不是界面里另写一遍匹配）', '结构')
  report(/overwriteInto/.test(ui), 'C4 弹窗逐行列出「文件 → 目标素材」', '结构')
  report(/overwriteSkipped/.test(ui), 'C5 跳过的数量要报出来', '结构')
  report(/overwriteNothingMatched/.test(ui), 'C6 一份都没匹配上时要有话，不许静默成功', '结构')
  report(/overwriteProgress/.test(ui), 'C7 逐条进度（第 N / 共 M）', '结构')
  report(/overwritePartial|overwriteFailed/.test(ui), 'C8 失败单独说，不许吞', '结构')
  report(/matchesCollectionSearch/.test(ui) && /setPromotionTarget\(null\)/.test(ui), 'C9 行内选择独立搜索，切换收录文件后重选目标', '结构')
  report(/project-uploads\/\$\{[^}]*\}\/promote/.test(ui), 'C10 走的是现成的单条 promote 路由', '结构')
  const batchRoute = existsSync(join(HERE, '..', 'src/app/api/projects/[id]/project-uploads/batch-promote'))
  report(!batchRoute, 'C11 没有另造批量端点（限流口径原样保留）', '结构')
  const singleRoute = readSource('app/api/projects/[id]/project-uploads/[uploadId]/promote/route.ts') || ''
  report(/maxRequests:\s*50/.test(singleRoute) && /60 \* 60 \* 1000/.test(singleRoute), 'C12 单条 promote 的 50 次/小时闸门一字未改', '结构')

  for (const locale of LOCALES) {
    const messages = JSON.parse(readSource(`locales/${locale}.json`) || '{}')
    const missing = UPLOAD_KEYS.filter((key) => typeof messages.projects?.[key] !== 'string' || !messages.projects[key].trim())
    report(missing.length === 0, `D1 ${locale} 补齐 ${UPLOAD_KEYS.length} 个新 key`, '文案', missing.length ? `缺 ${missing.join(', ')}` : '')
  }
  const zhText = readSource('locales/zh.json') || ''
  report(/overwriteConfirmDescription["']?\s*:\s*"[^"]*\{count\}/.test(zhText), 'D2 确认句报得出条数', '文案')
  report(/overwriteProgress["']?\s*:\s*"[^"]*\{done\}[^"]*\{total\}/.test(zhText), 'D3 进度句有当前与总数', '文案')
  report(/overwriteSkipped["']?\s*:\s*"[^"]*\{count\}/.test(zhText), 'D4 跳过句报得出个数', '文案')
} finally {
  const teamRow = await prisma.team.findFirst({ where: { slug: teamSlug }, select: { id: true } })
  // promote 把收录原片搬进 teams/<teamId>/projects/<projectId>/videos/，行删了文件还在，
  // 所以清场必须连这支团队自己的存储目录一起删。
  const teamStorageDir = teamRow ? join(STORAGE_ROOT, 'teams', teamRow.id) : ''
  if (teamStorageDir) rmSync(teamStorageDir, { recursive: true, force: true })
  if (teamRow) {
    const projectIds = (await prisma.project.findMany({ where: { teamId: teamRow.id }, select: { id: true } })).map((p) => p.id)
    for (const pid of projectIds) {
      await prisma.projectUpload.deleteMany({ where: { projectId: pid } })
      await prisma.recycleBinItem.deleteMany({ where: { projectId: pid } })
      await prisma.video.deleteMany({ where: { projectId: pid } })
      await prisma.securityEvent.deleteMany({ where: { projectId: pid } })
    }
    await prisma.project.deleteMany({ where: { teamId: teamRow.id } })
    await prisma.teamMember.deleteMany({ where: { teamId: teamRow.id } })
    await prisma.team.deleteMany({ where: { id: teamRow.id } })
  }
  await prisma.user.deleteMany({ where: { email: ownerEmail } })
  rmSync(join(STORAGE_ROOT, 'tests', String(stamp)), { recursive: true, force: true })
  const left = {
    uploads: await prisma.projectUpload.count({ where: { project: { team: { slug: teamSlug } } } }),
    videos: await prisma.video.count({ where: { project: { team: { slug: teamSlug } } } }),
    projects: await prisma.project.count({ where: { team: { slug: teamSlug } } }),
    teams: await prisma.team.count({ where: { slug: teamSlug } }),
    users: await prisma.user.count({ where: { email: ownerEmail } }),
    files: existsSync(join(STORAGE_ROOT, 'tests', String(stamp))) || (teamStorageDir !== '' && existsSync(teamStorageDir)),
  }
  if (left.uploads + left.videos + left.projects + left.teams + left.users > 0 || left.files) {
    console.error(`LEAK 清场后仍有残留：${JSON.stringify(left)} stamp=${stamp}`)
    failures.push('清场后仍有残留')
  }
  console.log(`CLEANUP ${JSON.stringify(left)}`)
}

console.log(`\n${failures.length === 0 ? 'ALL PASS' : `${failures.length} FAILED`}`)
for (const f of failures) console.log(`  · ${f}`)
await prisma.$disconnect()
process.exit(failures.length === 0 ? 0 : 1)
