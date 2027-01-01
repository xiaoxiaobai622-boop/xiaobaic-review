import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import type { Prisma } from '@prisma/client'
import { prisma } from '../src/lib/db'
import { measureLegacyRecycleStorage } from '../src/lib/recycle-storage'

const { values } = parseArgs({ options: {
  preview: { type: 'boolean' }, apply: { type: 'boolean' },
  file: { type: 'string' }, sha256: { type: 'string' },
} })
const digest = (data: string) => createHash('sha256').update(data).digest('hex')

async function inventory(tx: Prisma.TransactionClient) {
  const rows = await measureLegacyRecycleStorage(tx, null)
  const objects = new Map(rows.map(row => [row.path, row.bytes]))
  const items = new Set(rows.map(row => row.itemId))
  const summary = {
    items: items.size, paths: objects.size, unresolved: [...objects.values()].filter(bytes => bytes === null).length,
  }
  return { summary, rows }
}

async function main() {
  const { file, preview, apply, sha256 } = values
  if (!file || Boolean(preview) === Boolean(apply)) throw new Error('请指定文件及唯一操作')
  const options = { isolationLevel: 'RepeatableRead' as const, timeout: 120000 }
  if (preview) {
    const data = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`
      return inventory(tx)
    }, options)
    const raw = JSON.stringify(data)
    writeFileSync(file, raw, { flag: 'wx', mode: 0o600 })
    console.log({ ...data.summary, sha256: digest(raw) })
    return
  }
  const raw = readFileSync(file, 'utf8')
  if (digest(raw) !== sha256) throw new Error('清单摘要不符')
  const updated = await prisma.$transaction(async tx => {
    const fresh = await inventory(tx)
    if (JSON.stringify(fresh) !== raw) throw new Error('文件或条目有变化，请重新盘点')
    const grouped = new Map<string, Map<string, string | null>>()
    for (const row of fresh.rows) {
      const objects = grouped.get(row.itemId) ?? new Map()
      objects.set(row.path, row.bytes)
      grouped.set(row.itemId, objects)
    }
    let count = 0
    for (const [itemId, objects] of grouped) {
      if ([...objects.values()].some(bytes => bytes === null)) continue
      const storageObjects = [...objects].map(([path, bytes]) => ({ path, bytes }))
      const changed = await tx.$executeRaw`
        UPDATE "RecycleBinItem"
        SET metadata = (CASE WHEN jsonb_typeof(metadata) = 'object' THEN metadata ELSE '{}'::jsonb END)
          || jsonb_build_object('storageObjects', ${JSON.stringify(storageObjects)}::jsonb)
        WHERE id = ${itemId} AND jsonb_typeof(metadata->'storageObjects') IS DISTINCT FROM 'array'
          AND (metadata IS NULL OR jsonb_typeof(metadata) = 'object')
      `
      if (changed !== 1) throw new Error('条目已变化，整批回滚')
      count++
    }
    return { updated: count, skipped: grouped.size - count }
  }, options)
  console.log(updated)
}

main().catch(error => {
  console.error(error instanceof Error && !('clientVersion' in error) ? error.message : '数据库操作失败')
  process.exitCode = 1
}).finally(() => prisma.$disconnect())
