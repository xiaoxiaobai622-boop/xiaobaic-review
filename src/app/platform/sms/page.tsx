'use client'

import { useEffect, useState } from 'react'
import { RefreshCw, ShieldCheck, Upload } from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { appConfirm } from '@/components/AppDialogProvider'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { SharedHover } from '@/components/ui/SharedHover'
import { useSlidingIndicator } from '@/hooks/useSlidingIndicator'
import type { Policy } from '@/lib/sms-security/policy'

const sections = ['数据概览','数据趋势','风险记录','安全策略','验证素材','服务状态']
const periods = ['每分钟','每小时','北京时间每日']
const windows = ['minute','hour','day'] as const
const groups = { phone:'手机号', ip:'来源 IP', device:'设备', account:'账号', site:'全站' }
const kinds: Record<string,string> = {
  request:'题目请求', passed:'人机通过', submit:'短信提交', blocked:'异常拦截', verified:'短信验证',
  accepted:'供应商受理', rejected:'供应商拒绝', unknown:'结果待确认', suspended:'供应商停机',
  unconfigured:'服务配置缺失', risk:'风险预警', audit:'操作审计',
}
const reasons: Record<string,string> = {
  source:'缺少可信来源', invalid:'请求格式错误', purpose:'业务用途不匹配', mode:'验证方式不可用',
  stale:'题目已刷新或切换', context:'号码或会话不匹配', 'bypass-burst':'无题发码请求激增',
  traffic:'请求频率超限', incorrect:'答案错误', missing:'缺少验证', disabled:'发送开关关闭',
  duplicate:'号码冷却中', expired:'题目过期', identity:'身份授权过期', changed:'策略已更新',
  'many-targets':'单一来源关联多个号码', 'failure-rate':'人机验证失败率高', burst:'请求量激增',
  'provider-errors':'供应商连续异常', 'no-verification':'上小时发送后无人验证', 'email-failed':'预警邮件发送失败',
  policy:'更新策略', upload:'上传素材', enable:'启用素材', disable:'禁用素材', delete:'删除素材', restore:'恢复默认素材',
}
const purposes: Record<string,string> = {login:'登录',bind:'首次绑定','send-old':'原号验证','send-new':'换绑',platform:'平台',site:'全站',issue:'申请题目',submit:'发码',account:'账号发码'}
type Row = {id:string; time:number; purpose:string; phone:string; source:string; kind:string; reason:string; actor:string}
type Counts = Record<string,number>
type Dashboard = {
  counts:number[]; policy:Policy; revision:string; totals:Counts; trend:Record<string,Counts>
  events:Row[]; total:number; status:Record<string,Row>; assets:{id:string; custom:boolean; enabled:boolean}[]
}
const endpoint = '/api/platform/sms'
const panel = 'rounded-2xl border border-border bg-card p-5'
const field = 'h-11 rounded-xl border bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary'
const date = (time:number) => new Date(time+28800000).toISOString().slice(0,10)
const timestamp = (time:number) => new Date(time+28800000).toISOString().slice(0,19).replace('T',' ')
function percent(n:number,d:number) { return d ? (100*n/d).toFixed(1)+'%' : '暂无数据' }
function reasonText(reason:string) {
  const [scope,period] = reason.split(':')
  if (scope in groups) return groups[scope as keyof typeof groups] + periods[Number(period)-1] + '超限'
  const [window,level] = reason.split('-')
  if (windows.includes(window as typeof windows[number])) return periods[windows.indexOf(window as typeof windows[number])]+'额度达到 '+level+'%'
  return reasons[reason] || '—'
}

function RiskSummary({trend,kind}: {trend:Dashboard['trend'];kind:string}) {
  const totals: Counts = {}
  for (const row of Object.values(trend)) {
    for (const [key,value] of Object.entries(row)) {
      if (!key.startsWith('blocked:') && !key.startsWith('risk:')) continue
      if (kind && !key.startsWith(kind+':')) continue
      totals[key] = (totals[key] || 0) + value
    }
  }
  const entries = Object.entries(totals).sort((a,b)=>b[1]-a[1])
  if (!entries.length) return null
  return <section className={panel+' space-y-3'}>
    <h2 className="font-medium">区间汇总</h2>
    <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
      {entries.map(([key,value])=><span key={key}>{reasonText(key.slice(key.indexOf(':')+1))} · {value}</span>)}
    </div>
  </section>
}

function Overview({data}: {data:Dashboard}) {
  const {totals:m,policy:p,counts,status} = data
  const cards = [
    ['题目请求',m.request || 0], ['拼图验证',m.puzzle || 0], ['图形验证',m.text || 0],
    ['人机通过率',percent(m.passed||0,(m.puzzle||0)+(m.text||0))],
    ['短信提交',m.submit || 0], ['供应商受理',m.accepted || 0], ['异常拦截',m.blocked || 0],
    ['短信验证完成率',percent(m.verified||0,m.accepted||0)],
    ['成功回执','暂无数据'], ['失败回执','暂无数据'], ['短信验证完成',m.verified||0],
    ['今日剩余额度',Math.max(0,p.site.day-counts[2])],
  ]
  const service = status.latest ? kinds[status.latest.kind] : '暂无数据'
  return <div className="space-y-5">
    <div className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 font-medium"><ShieldCheck size={20}/>{p.enabled?'保护已启用':'短信发送已关闭'}</h2>
        <span className="text-sm text-muted-foreground">最近供应商状态 · {service}</span>
      </div>
      <div className="mt-5 grid gap-6 md:grid-cols-3">
        {windows.map((key,i) => {
          const used = counts[i], limit = p.site[key], rate = used*100/limit
          const level = rate >= 100 ? '已停止发码' : rate >= p.thresholds[2] ? '高级风险' :
            rate >= p.thresholds[1] ? '风险预警' : rate >= p.thresholds[0] ? '额度提醒' : '正常'
          return <div key={key}>
            <div className="flex justify-between text-sm"><span>{periods[i]}</span><strong>{used} / {limit}</strong></div>
            <div className="my-2 h-2 rounded-full bg-muted" role="progressbar" aria-label={periods[i]} aria-valuenow={Math.min(100,rate)}>
              <div className={'h-full rounded-full '+(rate>=p.thresholds[1]?'bg-destructive':'bg-primary')} style={{width:Math.min(100,rate)+'%'}}/>
            </div>
            <p className={'text-sm '+(rate>=p.thresholds[1]?'text-destructive':'text-muted-foreground')}>{level} · {i===2?'零点重置':'滚动窗口到期释放'}</p>
          </div>
        })}
      </div>
    </div>
    <h2 className="font-medium">今日数据</h2>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-4">
      {cards.map(([label,value]) => <div className={panel} key={label}>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="mt-2 text-2xl font-medium tabular-nums">{value}</p>
      </div>)}
    </div>
    <p className="text-sm text-muted-foreground">按北京时间统计。验证完成率按当日验码次数与受理量计算，跨日验码会影响比值。</p>
  </div>
}

function Trend({data}: {data:Dashboard}) {
  const [metric,setMetric] = useState('request')
  const rows = Object.entries(data.trend)
  const peak = Math.max(1,...rows.map(([,row]) => row[metric]||0))
  return <div className={panel}>
    <select className={field} value={metric} onChange={e=>setMetric(e.target.value)} aria-label="趋势指标">
      {['request','passed','submit','blocked','verified'].map(key=><option key={key} value={key}>{kinds[key]}</option>)}
    </select>
    <div className="mt-5 space-y-2">
      {rows.map(([time,row])=><div key={time} className="flex items-center gap-3 text-xs tabular-nums">
        <span className="w-24">{timestamp(Number(time)).slice(5,16)}</span>
        <div className="flex-1 rounded-full bg-muted"><div className="h-3 rounded-full bg-primary" style={{width:(row[metric]||0)*100/peak+'%'}}/></div>
        <span className="w-10 text-right">{row[metric]||0}</span>
      </div>)}
    </div>
  </div>
}

function Strategy({data,save}: {data:Dashboard; save:(body:object,label:string)=>void}) {
  const [p,setPolicy] = useState(data.policy)
  const number = (label:string,value:number,change:(n:number)=>void,max=10000,min=1) =>
    <label className="grid gap-2 text-sm">{label}<input type="number" required className={field+' w-full'} value={value||''}
      min={min} max={max} onChange={e=>change(Number(e.target.value))}/></label>
  return <form className="space-y-5" onSubmit={event=>{
    event.preventDefault()
    save({action:'policy',policy:p,revision:data.revision},'确认保存短信安全策略？配置变更会使旧题失效。')
  }}>
    <div className={panel+' grid gap-4 sm:grid-cols-2'}>
      <label className="flex items-center gap-3"><input type="checkbox" checked={p.enabled} onChange={e=>setPolicy({...p,enabled:e.target.checked})}/>允许短信发送</label>
      <label className="flex items-center gap-3"><input type="checkbox" checked={p.fallback} onChange={e=>setPolicy({...p,fallback:e.target.checked})}/>允许切换验证方式</label>
      <label className="grid gap-2 text-sm">默认验证方式<select className={field} value={p.mode} onChange={e=>setPolicy({...p,mode:e.target.value as Policy['mode']})}>
        <option value="puzzle">拼图滑块</option><option value="text">图形字符</option>
      </select></label>
      {number('题目有效期（秒）',p.ttl,ttl=>setPolicy({...p,ttl}),300,30)}
    </div>
    <div className={panel+' space-y-4'}>
      <h2 className="font-medium">发送额度</h2>
      {Object.entries(groups).map(([key,label])=>{
        const group = key as keyof typeof groups
        return <div key={group} className="grid grid-cols-3 gap-3 sm:grid-cols-4">
          <div className="col-span-3 self-center text-sm font-medium sm:col-span-1">{label}</div>
          {windows.map((window,i)=> window in p[group]
            ? <div key={window}>{number(periods[i],(p[group] as Policy['site'])[window],n=>setPolicy({...p,[group]:{...p[group],[window]:n}}))}</div>
            : <div key={window}/>)}
        </div>
      })}
    </div>
    <div className={panel+' grid grid-cols-3 gap-4'}>
      {['提醒','预警','高级风险'].map((label,i)=><div key={label}>{number(label+'（%）',p.thresholds[i],n=>{
        const thresholds = [...p.thresholds] as Policy['thresholds']
        thresholds[i]=n
        setPolicy({...p,thresholds})
      },99)}</div>)}
      <label className="col-span-3 grid gap-2 text-sm">告警邮箱<input type="email" className={field} value={p.contact}
        onChange={e=>setPolicy({...p,contact:e.target.value})}/></label>
    </div>
    <Button type="submit" className="rounded-full">保存策略</Button>
  </form>
}

function Assets({data,save}: {data:Dashboard;save:(body:object,label:string)=>void}) {
  const [preview,setPreview] = useState<{image:string;piece?:string;y?:number}>()
  const [error,setError] = useState('')
  async function show(mode:string,id?:string) {
    const response = await apiFetch(endpoint+'?preview='+mode+(id?'&id='+id:''))
    if (response.ok) setPreview(await response.json())
    else setError('预览失败，请刷新后重试')
  }
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2">
      <label className="flex h-11 cursor-pointer items-center gap-2 rounded-full bg-primary px-4 text-sm text-primary-foreground">
        <Upload size={16}/>上传图片<input type="file" className="sr-only" accept="image/jpeg,image/png,image/webp" onChange={async e=>{
          const file=e.target.files?.[0]
          e.target.value=''
          if (!file) return
          if (file.size>2000000) {setError('图片须小于 2 MB');return}
          const reader=new FileReader()
          reader.onload=()=>save({action:'upload',image:String(reader.result).split(',')[1]},'确认上传该图片？')
          reader.readAsDataURL(file)
        }}/>
      </label>
      <Button variant="outline" onClick={()=>show('text')}>预览图形验证码</Button>
      <Button variant="outline" onClick={()=>save({action:'restore'},'重新启用全部默认素材？')}>恢复默认素材</Button>
    </div>
    <p className="text-sm text-muted-foreground">横向 JPEG、PNG 或 WebP，至少 640 × 360，最大 2 MB。点击图片预览拼图。</p>
    {error && <p role="alert">{error}</p>}
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
      {data.assets.map(asset=><div className="overflow-hidden rounded-2xl border bg-card" key={asset.id}>
        <button type="button" className="block w-full" onClick={()=>show('puzzle',asset.id)}>
          <img loading="lazy" alt="预览拼图" src={asset.custom ? undefined : '/sms-landscapes/'+asset.id+'.webp'}
            ref={element=>{
              if (!element || !asset.custom || element.src) return
              void apiFetch(endpoint+'?id='+asset.id).then(r=>r.blob()).then(blob=>{
                const url=URL.createObjectURL(blob)
                element.onload=()=>URL.revokeObjectURL(url)
                element.src=url
              })
            }} className={'aspect-video w-full object-cover '+(asset.enabled?'':'opacity-50')}/>
        </button>
        <div className="flex flex-wrap items-center justify-between px-2 py-1 text-xs">
          <span>{asset.custom?'自定义':'默认'} · {asset.enabled?'启用':'停用'}</span>
          <Button size="sm" variant="ghost" onClick={()=>save({action:asset.enabled?'disable':'enable',id:asset.id},'确认更改素材状态？')}>{asset.enabled?'停用':'启用'}</Button>
          {asset.custom && <Button size="sm" variant="ghost" onClick={()=>save({action:'delete',id:asset.id},'永久删除此自定义素材？')}>删除</Button>}
        </div>
      </div>)}
    </div>
    <Dialog open={!!preview} onOpenChange={open=>{if(!open)setPreview(undefined)}}>
      <DialogContent className="rounded-3xl"><DialogTitle>验证码预览</DialogTitle>
        <div className="relative"><img className="w-full rounded-xl" src={preview?.image} alt="验证码"/>
          {preview?.piece && <img className="absolute left-0 w-[17.5%]" src={preview.piece} alt="拼图" style={{top:(preview.y||0)/3.6+'%'}}/>}
        </div>
      </DialogContent>
    </Dialog>
  </div>
}

export default function SmsCenter() {
  const [data,setData] = useState<Dashboard>()
  const [tab,setTab] = useState(0)
  const [range,setRange] = useState('24')
  const [from,setFrom] = useState(()=>date(Date.now()-6*86400000))
  const [to,setTo] = useState(()=>date(Date.now()))
  const [kind,setKind] = useState('')
  const [search,setSearch] = useState('')
  const [page,setPage] = useState(1)
  const [reload,setReload] = useState(0)
  const [error,setError] = useState('')
  const {containerRef,rect} = useSlidingIndicator(tab)
  useEffect(()=>{
    const controller = new AbortController()
    const params = new URLSearchParams({range,from,to,kind,search,page:String(page)})
    void apiFetch(endpoint+'?'+params,{signal:controller.signal}).then(async response=>{
      if (!response.ok) throw new Error()
      setData(await response.json())
      setError('')
    }).catch(()=>{if(!controller.signal.aborted)setError('无法读取数据，请检查日期和平台权限后刷新。')})
    return ()=>controller.abort()
  },[range,from,to,kind,search,page,reload])
  async function save(body:object,label:string) {
    if (!await appConfirm(label)) return
    try {
      const response=await apiFetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...body,confirm:true})})
      if (!response.ok) throw new Error()
      setReload(v=>v+1)
    } catch {setError('操作未完成，请检查参数、素材数量或最新配置。')}
  }
  return <div className="mx-auto max-w-6xl space-y-5">
    <header className="flex items-center justify-between">
      <h1 className="text-2xl font-semibold">短信安全中心</h1>
      <Button variant="ghost" onClick={()=>setReload(v=>v+1)}><RefreshCw size={16}/>刷新</Button>
    </header>
    <div className="overflow-x-auto">
      <div ref={containerRef} className="relative flex w-max rounded-full bg-muted p-1">
        {rect && <div className="absolute inset-y-1 rounded-full bg-card shadow-sm transition-all duration-200 motion-reduce:transition-none" style={rect}/>}
        <SharedHover className="flex">
          {sections.map((title,i)=><button key={title} type="button" data-segment="" data-hover-item="" aria-pressed={tab===i}
            className="relative h-[48px] rounded-full px-4 text-sm aria-pressed:font-semibold aria-pressed:text-primary"
            onClick={()=>setTab(i)}>{title}</button>)}
        </SharedHover>
      </div>
    </div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {(tab===1||tab===2) && <div className="flex flex-wrap gap-3">
      <select aria-label="时间范围" className={field} value={range} onChange={e=>{setRange(e.target.value);setPage(1)}}>
        <option value="24">最近24小时</option><option value="7">最近7天</option><option value="30">最近30天</option><option value="custom">自定义日期</option>
      </select>
      {range==='custom' && <><input aria-label="开始日期" className={field} type="date" value={from} onChange={e=>{setFrom(e.target.value);setPage(1)}}/>
        <input aria-label="结束日期" className={field} type="date" value={to} onChange={e=>{setTo(e.target.value);setPage(1)}}/></>}
      {tab===2 && <><select aria-label="事件类型" className={field} value={kind} onChange={e=>{setKind(e.target.value);setPage(1)}}>
        <option value="">全部事件</option>{Object.entries(kinds).map(([key,label])=><option key={key} value={key}>{label}</option>)}
      </select>
      <input className={field} placeholder="号码、来源或场景" value={search} onChange={e=>{setSearch(e.target.value);setPage(1)}}/></>}
    </div>}
    {!data && !error && <p role="status">正在读取短信安全数据…</p>}
    {data && tab===0 && <Overview data={data}/>}
    {data && tab===1 && <Trend data={data}/>}
    {data && tab===2 && !search && <RiskSummary trend={data.trend} kind={kind}/>}
    {data && tab===2 && <div className={panel+' overflow-x-auto'}>
      <table className="w-full whitespace-nowrap text-left text-sm">
        <thead><tr>{['北京时间','场景','手机号','来源摘要','事件','原因','结果'].map(title=><th className="p-3 font-medium" key={title}>{title}</th>)}</tr></thead>
        <tbody>{data.events.map(row=><tr key={row.id} className="border-t">
          {[timestamp(row.time),purposes[row.purpose],row.phone,row.source,kinds[row.kind],reasonText(row.reason),row.kind==='blocked'?'已拦截':row.kind==='audit'?'已记录':kinds[row.kind]].map((item,i)=><td key={i} className="p-3">{item||'—'}</td>)}
        </tr>)}</tbody>
      </table>
      <div className="mt-4 flex items-center gap-3 text-sm">
        <Button variant="outline" disabled={page===1} onClick={()=>setPage(page-1)}>上一页</Button>
        <span>第 {page} 页 · 共 {data.total} 条明细</span>
        <Button variant="outline" disabled={page*20>=data.total} onClick={()=>setPage(page+1)}>下一页</Button>
      </div>
    </div>}
    {data && tab===3 && <Strategy key={data.revision} data={data} save={save}/>}
    {data && tab===4 && <Assets data={data} save={save}/>}
    {data && tab===5 && <dl className={panel+' grid gap-4 text-sm'}>
      {Object.entries({
        发送开关:data.policy.enabled?'已开启':'已关闭',最近供应商响应:kinds[data.status.latest?.kind],
        最近受理时间:data.status.success && timestamp(data.status.success.time),
        最近异常:data.status.failure && timestamp(data.status.failure.time)+' · '+kinds[data.status.failure.kind],
        今日提交:data.totals.submit||0,今日受理:data.totals.accepted||0,成功回执:null,失败回执:null,套餐余量:null,实际费用:null,
      }).map(([label,value])=><div className="flex justify-between gap-2 border-b pb-3" key={label}><dt>{label}</dt><dd>{value??'暂无数据'}</dd></div>)}
    </dl>}
  </div>
}
