import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BETA_GIFT_ID, betaGiftEnd, giftBeijingTime, legacyMarkerSource, type BetaGiftRecord } from '../src/lib/beta-gift'
import { resolveTeamEntitlements, toPublicEntitlementSummary, toTeamEntitlementSummary } from '../src/lib/team-entitlements'
import { exactTime, settings } from './beta-gift-roster'

const startsAt = new Date('2026-12-31T23:59:59.999+08:00')
const expiresAt = betaGiftEnd(startsAt)
const createdAt = new Date('2026-09-01T00:00:00+08:00')
const cutoffAt = new Date('2026-12-25T00:00:00+08:00')
const betaGift: BetaGiftRecord = {
  teamCreatedAt: createdAt, revokedAt:null,
  campaign:{ id:BETA_GIFT_ID, cutoffAt, startsAt, expiresAt, rolledBackAt:null },
}
const base = {id:'unit',subscriptionPlan:'BETA',subscriptionExpiresAt:null,status:'ACTIVE',createdAt,betaGift}
const before = new Date(startsAt.getTime()-1)
const last = new Date(expiresAt.getTime()-1)
const blocked = {featureKey:'legacy_beta_entitlement',enabled:false}
const hd = {featureKey:'video_1080p',enabled:false}
for (const [source,end] of [
  ['2026-12-31T23:59:59.999+08:00','2027-02-28T23:59:59.999+08:00'],
  ['2027-12-31T00:00:00.001+08:00','2028-02-29T00:00:00.001+08:00'],
  ['2027-12-30T16:01:02.003Z','2028-02-28T16:01:02.003Z'],
  ['2026-01-31T00:00:00.000+08:00','2026-03-31T00:00:00.000+08:00'],
  ['2028-02-29T13:04:05+08:00','2028-04-29T13:04:05+08:00'],
  ['2026-07-31T03:01:02+08:00','2026-09-30T03:01:02+08:00'],
]) test('北京自然月 '+source,()=>{
  assert.equal(betaGiftEnd(new Date(source)).getTime(),Date.parse(end))
})

test('生效包含起点，不含到期时刻；原人工停用及高清例外各自保留',()=>{
  const at=(now:Date)=>resolveTeamEntitlements(base,[blocked,hd],now)
  assert.equal(at(before).isEnterprise,false)
  assert.equal(at(before).betaGift?.status,'SCHEDULED')
  for(const now of [startsAt,last]){
    const result=at(now)
    assert.equal(result.isEnterprise,true)
    assert.equal(result.betaGift?.evaluatedAt,now.toISOString())
    assert.equal(result.hasDirectEnterprise,false)
    assert.equal(result.canPlay1080p,false)
    assert.equal(result.canDownloadAssets,true)
    assert.equal(result.canUseInternalComments,true)
    assert.equal(result.afterGift?.canDownloadAssets,false)
    assert.equal(toTeamEntitlementSummary(result).betaGift?.status,'ACTIVE')
    assert(!('betaGift' in toPublicEntitlementSummary(result)))
  }
  assert.equal(giftBeijingTime(expiresAt.toISOString()),'2027-02-28 23:59:59')
  assert.equal(at(expiresAt).betaGift?.status,'EXPIRED')
  assert.equal(at(expiresAt).entitlementTier,'FREE')
  assert.equal(at(expiresAt).canDownloadAssets,false)
  assert.equal(at(expiresAt).canUseInternalComments,false)
  assert.equal(at(expiresAt).canUsePublicComments,true)
})
test('原有独立授权与正式订阅不被赠期覆盖',()=>{
  const kept=resolveTeamEntitlements(base,[{...blocked,enabled:true}],expiresAt)
  assert.equal(kept.isEnterprise,false)
  assert.equal(kept.hasLegacyEntitlement,true)
  assert.equal(kept.canDownloadAssets,true)
  const direct={...base,subscriptionPlan:'ENTERPRISE',subscriptionExpiresAt:new Date(+expiresAt+1)}
  const result=resolveTeamEntitlements(direct,[],startsAt)
  assert(result.hasDirectEnterprise&&result.afterGift?.isEnterprise)
  assert(resolveTeamEntitlements(direct,[],expiresAt).isEnterprise)
  assert(!resolveTeamEntitlements(direct,[],direct.subscriptionExpiresAt).isEnterprise)
  assert(resolveTeamEntitlements({...direct,subscriptionExpiresAt:startsAt},[],last).isEnterprise)
})
for (const plan of ['BETA','TRIAL','LEGACY']) test(plan+' 赠前、赠中、到期、单撤和活动回滚',()=>{
  const row={...base,subscriptionPlan:plan}
  const at=(date:Date,gift:BetaGiftRecord|null=betaGift)=>resolveTeamEntitlements({...row,betaGift:gift},[],date)
  assert.equal(at(before).entitlementTier,'LEGACY_PRESERVED')
  assert.equal(at(before).afterGift?.canDownloadAssets,false)
  assert.equal(at(startsAt).entitlementTier,'ENTERPRISE')
  const revoked={...betaGift,revokedAt:startsAt}
  for(const t of [at(startsAt,revoked),at(expiresAt),at(before,revoked)]) {
    assert.equal(t.entitlementTier,'FREE')
    assert(!t.canDownloadAssets && !t.canUseInternalComments && !t.canPlay1080p && !t.canPlaySourceQuality)
    assert(t.canUsePublicComments)
  }
  assert.equal(at(expiresAt,null).entitlementTier,'LEGACY_PRESERVED')
  const undo=at(expiresAt,{...revoked,campaign:{...revoked.campaign,rolledBackAt:last}})
  assert.equal(undo.betaGift?.status,'ROLLED_BACK')
  assert.equal(undo.entitlementTier,'LEGACY_PRESERVED')
})
test('自动旧标记、显式变更和有效期互不冒充',()=>{
  const marker={...blocked,id:'auto',enabled:true,createdAt,updatedAt:createdAt}
  const run=(action:string,metadata:unknown,grant=marker)=>resolveTeamEntitlements({
    ...base,betaGift:{...betaGift,team:{auditEvents:[{action,metadata,createdAt}]}},
  },[grant],expiresAt)
  const migrated='LEGACY_ENTITLEMENT_MIGRATED'
  const meta={grantId:marker.id,grantUpdatedAt:createdAt.toISOString()}
  assert.equal(run(migrated,meta).canDownloadAssets,false)
  assert.equal(run(migrated,{grantId:marker.id}).canDownloadAssets,false)
  assert.equal(run(migrated,meta,{...marker,updatedAt:last}).canDownloadAssets,true)
  assert.equal(run(migrated,meta,{...marker,id:'new'}).canDownloadAssets,true)
  assert.equal(run('TEAM_PLAN_CHANGE',{operation:'ENABLE_ENTERPRISE',hadLegacyEntitlement:true}).canDownloadAssets,false)
  const previous = {id:'event',action:'TEAM_PLAN_CHANGE',metadata:{operation:'ENABLE_ENTERPRISE',hadLegacyEntitlement:true,enabledAt:new Date(+createdAt-2).toISOString()},createdAt:new Date(+createdAt+3)}
  assert.equal(legacyMarkerSource(marker,[previous]),'CHECK_SOURCE')
  assert.equal(legacyMarkerSource(marker,[previous],new Set(['event'])),'PLAN_COMPATIBILITY')
  assert.equal(legacyMarkerSource({...marker,updatedAt:last},[previous]),'EXPLICIT')
  assert.equal(resolveTeamEntitlements(base,[{...marker,expiresAt}],expiresAt).canDownloadAssets,false)
  assert.equal(resolveTeamEntitlements(base,[{...marker,expiresAt:new Date(+expiresAt+1)}],expiresAt).canDownloadAssets,true)
  assert.equal(resolveTeamEntitlements({...base,subscriptionPlan:'MONTHLY',subscriptionExpiresAt:new Date(+expiresAt+1)},[],expiresAt).canDownloadAssets,true)
})
test('停用、撤销、回滚、身份变化及异常截止不生效',()=>{
  for(const team of [
    {...base,status:'DISABLED'},
    {...base,betaGift:null},
    {...base,betaGift:{...betaGift,revokedAt:startsAt}},
    {...base,createdAt:new Date(+createdAt-1)},
    ...[{rolledBackAt:startsAt},{id:'other'},{expiresAt:new Date(+expiresAt+1)},{cutoffAt:beforeDate()}]
      .map(change=>({...base,betaGift:{...betaGift,campaign:{...betaGift.campaign,...change}}})),
  ])assert.equal(resolveTeamEntitlements(team,[],startsAt).isEnterprise,false)
  function beforeDate(){return new Date(+createdAt-1)}
})
test('拒绝无时区、非法月份、重复凭证、错误批次和反序时间',()=>{
  for(const bad of ['2027-02-29T00:00:00Z','2027-02-01','2027-02-01T00:00:00','2027-02-01T24:00:00Z'])assert.throws(()=>exactTime(bad))
  const a=cutoffAt.toISOString(),b=startsAt.toISOString()
  const evidence={teamId:'456789',createdAt:a,decision:'CONFIRM_BETA',reference:'QA-1'}
  assert.throws(()=>settings('demo',a,b,[evidence,evidence]))
  assert.throws(()=>settings('demo',a,b,[{...evidence,reference:''}]))
  assert.throws(()=>settings('../bad',a,b,[]))
  assert.throws(()=>settings('demo',b,a,[]))
})
