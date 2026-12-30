/**
 * One launch campaign. Preview is read-only. No subscription, feature, quota,
 * account, content or per-member data is rewritten by this tool.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { PrismaClient, type Prisma } from '@prisma/client'
import { BETA_GIFT_ID, betaGiftEnd } from '../src/lib/beta-gift'
import { roster, settings, type Manifest } from './beta-gift-roster'

const db = new PrismaClient()
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex')
const say = (data: object) => console.log(JSON.stringify(data))
const argumentsMap = new Map<string,string>()
function required(name: string) {
  const value = argumentsMap.get(name)?.trim()
  if (!value || value.length > 1000) throw new Error('请核对 --' + name)
  return value
}
function parse() {
  let mode: 'preview' | 'apply' | 'rollback' | undefined
  for (const arg of process.argv.slice(2)) {
    if (!arg.startsWith('--')) throw new Error('参数格式有误')
    const key = arg.slice(2)
    if (key === 'preview' || key === 'apply' || key === 'rollback') {
      if (mode) throw new Error('每次只能执行一种操作')
      mode = key
      continue
    }
    const sep = key.indexOf('=')
    if (sep < 1 || argumentsMap.has(key.slice(0,sep))) throw new Error('参数缺失或重复')
    argumentsMap.set(key.slice(0,sep),key.slice(sep + 1))
  }
  if (!mode) throw new Error('显式选择 --preview、--apply 或 --rollback')
  const allowed = mode === 'preview' ? ['file','batch-id','cutoff','start','evidence'] : ['file','sha256','actor','reason']
  if ([...argumentsMap.keys()].some(key => !allowed.includes(key))) throw new Error('不支持的参数组合')
  return mode
}

function absoluteFile(name: string) {
  const f = required(name)
  if (!path.isAbsolute(f)) throw new Error('文件必须使用绝对路径')
  const dir = fs.realpathSync(path.dirname(f))
  const rel = path.relative(fs.realpathSync(process.cwd()),dir)
  if (!(rel === '..' || rel.startsWith('..' + path.sep))) throw new Error('快照和证据请放在项目目录外')
  return path.join(dir,path.basename(f))
}
function read(file: string) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK)
  try {
    const info = fs.fstatSync(fd)
    if (!info.isFile() || info.size === 0) throw new Error('需要有效的普通文件')
    return fs.readFileSync(fd)
  } finally { fs.closeSync(fd) }
}
function save(file: string, data: Buffer) {
  // Never overwrite an approved roster. A new file is only linked into place after fsync.
  if (fs.existsSync(file)) {
    if (!read(file).equals(data)) throw new Error('已存在不同内容的快照，请另选文件名重新审批')
    return
  }
  const dir = fs.mkdtempSync(path.join(path.dirname(file),'.gift-'))
  const temp = path.join(dir,'manifest')
  try {
    const fd = fs.openSync(temp,'wx',0o600)
    try { fs.writeFileSync(fd,data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.linkSync(temp,file)
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp)
    fs.rmdirSync(dir)
  }
}

function totals(snapshot: Manifest) {
  const count = (value: string) => snapshot.rows.filter(t => t.decision === value).length
  return { eligible:count('ELIGIBLE'), excluded:count('EXCLUDED'), review:count('REVIEW') }
}
const txOpts = { isolationLevel:'ReadCommitted' as const, maxWait: 15000, timeout:120000 }
async function clock(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw<{now: Date}[]>`SELECT clock_timestamp() AS now`
  return rows[0].now
}

async function preview(file: string) {
  const evidence = argumentsMap.has('evidence') ? JSON.parse(read(absoluteFile('evidence')).toString()) : []
  const config = settings(required('batch-id'),required('cutoff'),required('start'),evidence)
  const { result, campaign } = await db.$transaction(async tx => {
    const current = await clock(tx)
    if (new Date(config.cutoffAt)>current) throw new Error('名单截止时刻尚未到达')
    const campaign = await tx.betaGiftCampaign.findUnique({where:{id:BETA_GIFT_ID}})
    if (campaign && (campaign.batchId!==config.batchId || campaign.cutoffAt.toISOString()!==config.cutoffAt ||
        campaign.startsAt.toISOString()!==config.startsAt)) throw new Error('已锁定活动批次、名单截止及生效时间')
    if (!campaign && new Date(config.startsAt)<=current) throw new Error('新活动须在赠期生效前完成审批和发放')
    if (campaign) return {result:null, campaign}
    const result = await roster(tx,config)
    return { result, campaign }
  }, { ...txOpts, isolationLevel:'RepeatableRead' })
  if (campaign || !result) {
    if (!campaign) throw new Error('无法生成审核名单')
    say({status:campaign.rolledBackAt?'ROLLED_BACK':'ALREADY_APPLIED', batchId:campaign.batchId,
      sha256:campaign.manifestSha256, issued:campaign.issuedCount, toIssue:0})
    return
  }
  const bytes=Buffer.from(JSON.stringify(result,null,2)+'\n')
  save(file,bytes)
  const counts = totals(result)
  say({status:'PREVIEW', ...counts, toIssue:counts.review?0:counts.eligible, batchId:result.batchId,
    cutoffAt:result.cutoffAt, startsAt:result.startsAt, expiresAt:result.expiresAt, sha256:sha256(bytes)})
}

function load(file: string) {
  const data = read(file)
  const digest = required('sha256')
  if (!/^[a-f0-9]{64}$/.test(digest) || digest !== sha256(data)) throw new Error('审批摘要不一致')
  const plan: Manifest = JSON.parse(data.toString())
  const config = settings(plan.batchId,plan.cutoffAt,plan.startsAt,plan.evidence)
  if (plan.version!==1 || plan.campaign!==BETA_GIFT_ID || !Array.isArray(plan.rows) ||
      plan.expiresAt!==betaGiftEnd(new Date(config.startsAt)).toISOString() ||
      plan.cutoffAt!==config.cutoffAt || plan.startsAt!==config.startsAt ||
      JSON.stringify(plan.evidence)!==JSON.stringify(config.evidence)) throw new Error('快照结构或时间异常')
  if (totals(plan).review) throw new Error('仍有待核团队，请补齐内测依据后重新预览')
  return { plan, config, digest }
}
const where = { id:BETA_GIFT_ID }
async function change(mode:'apply'|'rollback',file:string) {
  const {plan,config,digest} = load(file)
  const actor = required('actor')
  const reason = required('reason')
  if (actor.length>120 || reason.length>500) throw new Error('请提供操作人及 1–500 字理由')
  const result = await db.$transaction(async tx => {
    // Same lock as the previous legacy issuer. Serialize the empty-set case, too.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(20261227, 60000)`
    const existing = await tx.betaGiftCampaign.findUnique({where})
    if (existing && (existing.manifestSha256 !== digest || existing.batchId !== config.batchId ||
        existing.cutoffAt.toISOString()!==config.cutoffAt || existing.startsAt.toISOString()!==config.startsAt ||
        existing.expiresAt.toISOString()!==plan.expiresAt)) throw new Error('已锁定其他名单、批次或时间，不允许覆盖')
    if (existing?.rolledBackAt) return {status:'ALREADY_ROLLED_BACK',changed:0}
    const info = {batchId:config.batchId,actor,reason,sha256:digest,startsAt:config.startsAt,expiresAt:plan.expiresAt}
    if (mode==='rollback') {
      if (!existing) throw new Error('无对应批次，不能回滚')
      const active = await tx.$queryRaw<{teamId:string}[]>`
        SELECT g."teamId" FROM "TeamBetaGift" g
        WHERE g."campaignId"=${BETA_GIFT_ID} AND g."revokedAt" IS NULL
        ORDER BY g."teamId" FOR UPDATE`
      const approved = new Set(plan.rows.filter(r=>r.decision==='ELIGIBLE').map(t=>t.teamId))
      if (active.some(t=>!approved.has(t.teamId))) throw new Error('当前名单偏离审批范围，需人工复核')
      await tx.betaGiftCampaign.update({where,data:{rolledBackAt:await clock(tx),rollbackActor:actor,rollbackReason:reason}})
      for (let i=0;i<active.length;i+=250) {
        await tx.teamAuditEvent.createMany({data:active.slice(i,i+250).map(t=>({
          teamId:t.teamId,action:'BETA_GIFT_ROLLBACK',metadata:{...info,operation:'ROLLBACK_BETA_GIFT'},
        }))})
      }
      return {status:'ROLLED_BACK',changed:active.length,alreadyRevokedOrRemoved:existing.issuedCount-active.length}
    }
    if (existing) return {status:'ALREADY_APPLIED',changed:0,issued:existing.issuedCount}
    if ((await clock(tx)).toISOString() < config.cutoffAt) throw new Error('名单截止时刻尚未到达')
    // Freeze identity, status and payment facts only for the short commit transaction.
    // Reads continue. Concurrent writes complete either before this validation or afterwards.
    await tx.$executeRaw`SET LOCAL lock_timeout = '5s'`
    await tx.$executeRaw`LOCK TABLE "Team", "Order", "TeamFeatureGrant" IN SHARE MODE`
    const fresh = await roster(tx,config)
    const scope = (m:Manifest) => JSON.stringify({...m,rows:m.rows.filter(t=>t.createdAt<=config.cutoffAt)})
    if (scope(plan)!==scope(fresh) || plan.rows.some(t=>t.createdAt>config.cutoffAt && t.decision!=='EXCLUDED')) {
      throw new Error('审批名单或团队状态已变化，请重新预览')
    }
    const selected = fresh.rows.filter(t=>t.decision==='ELIGIBLE')
    const startsAt = new Date(config.startsAt)
    if (startsAt<=await clock(tx)) throw new Error('未在生效前完成发放，须重新确认生效时刻')
    await tx.betaGiftCampaign.create({data:{
      ...where, batchId:config.batchId,cutoffAt:new Date(config.cutoffAt),startsAt,
      expiresAt:new Date(fresh.expiresAt),manifestSha256:digest,issuedCount:selected.length,actor,reason,
    }})
    for (let i=0;i<selected.length;i+=250) {
      const part=selected.slice(i,i+250)
      await tx.teamBetaGift.createMany({data:part.map(t=>({
        teamId:t.teamId,teamCreatedAt:new Date(t.createdAt),campaignId:BETA_GIFT_ID,basis:t.basis,
      }))})
      await tx.teamAuditEvent.createMany({data:part.map(t=>({
        teamId:t.teamId,action:'BETA_GIFT_GRANTED',
        metadata:{...info,operation:'GRANT_BETA_GIFT',basis:t.basis,originalPlan:t.plan,legacySource:t.legacySource,
          originalGrantId:t.legacyMarker?.id ?? null,originalGrantUpdatedAt:t.legacyMarker?.updatedAt ?? null},
      }))})
    }
    if (startsAt<=await clock(tx)) throw new Error('发放过程中跨过生效时刻，整批撤销')
    return {status:'APPLIED',changed:selected.length}
  },txOpts)
  say({...result,batchId:config.batchId,sha256:digest})
}
try {
  const mode = parse()
  const file = absoluteFile('file')
  if (mode==='preview') await preview(file)
  else await change(mode,file)
} catch (err) {
  const message = err instanceof Error && err.name==='Error' ? err.message : '操作未完成，请核对参数、结构和事务，使用原审批快照复核后重试'
  console.error(JSON.stringify({status:'REFUSED',message}))
  process.exitCode=1
} finally {
  await db.$disconnect()
}
