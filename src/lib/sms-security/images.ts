import { randomInt } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { getRedis } from '@/lib/redis'
import type { Mode } from './policy'

export const builtins = Array.from({length: 30}, (_, i) => String(i))
export const assetsKey = 'sms:v1:assets'
export const disabledKey = 'sms:v1:disabled'
export async function library() {
  const [custom, disabled] = await getRedis().multi().hkeys(assetsKey).smembers(disabledKey).exec() ?? []
  if (!custom || !disabled || custom[0] || disabled[0]) throw new Error('library')
  const off = new Set(disabled[1] as string[])
  return [...builtins, ...custom[1] as string[]].map(id => ({ id, enabled: !off.has(id), custom: !builtins.includes(id) }))
}

export async function background(id: string) {
  if (builtins.includes(id)) return readFile(`public/sms-landscapes/${id}.webp`)
  const value = await getRedis().hget(assetsKey, id)
  if (!value) throw new Error('asset')
  return Buffer.from(value, 'base64')
}

const image = (buffer: Buffer) => 'data:image/webp;base64,' + buffer.toString('base64')
const svg = (w: number, h: number, body: string) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`
)

async function characters() {
  const alphabet = 'ACDEFGHJKMNPRTWXY34679'
  const answer = Array.from({length: 5}, () => alphabet[randomInt(alphabet.length)]).join('')
  let art = '<rect width="480" height="160" fill="#f4f3ee"/>'
  for (let i=0; i<420; i++) {
    art += `<circle cx="${randomInt(480)}" cy="${randomInt(160)}" r="${randomInt(1,4)}" fill="#aaa9af" opacity=".42"/>`
  }
  for (const [i, letter] of [...answer].entries()) {
    const x = 55 + i*92 + randomInt(-5,6)
    const y = randomInt(99,120)
    const color = ['#203456','#394772','#234743','#653553'][randomInt(4)]
    art += `<text x="${x}" y="${y}" transform="rotate(${randomInt(-17,18)} ${x} ${y-26})" text-anchor="middle" font-family="DejaVu Sans, sans-serif" font-size="${randomInt(74,87)}" font-weight="bold" fill="${color}">${letter}</text>`
  }
  for (let i=0; i<3; i++) {
    art += `<path d="M0 ${randomInt(160)} Q240 ${randomInt(160)} 480 ${randomInt(160)}" stroke="#476884" stroke-width="3" fill="none" opacity=".46"/>`
  }
  return { answer, view: { image: image(await sharp(svg(480,160,art)).webp({quality:86}).toBuffer()) } }
}

async function puzzle(id?: string) {
  if (!id) {
    const available = (await library()).filter(item => item.enabled)
    id = available[randomInt(available.length)].id
  }
  const source = await background(id)
  const x = randomInt(210, 512)
  const y = randomInt(24, 225)
  const rotation = randomInt(4)*90
  const shape = `<path transform="rotate(${rotation} 56 56)" d="M16 16H42C30 -5 82 -5 70 16H96V42C117 30 117 82 96 70V96H70C82 75 30 75 42 96H16V70C37 82 37 30 16 42Z"`
  const mask = svg(112,112,shape+' fill="white"/>')
  const outline = ' stroke="white" stroke-width="3" stroke-linejoin="round"/>'
  const hole = svg(112,112,shape+' fill="#101523" fill-opacity=".72"'+outline)
  const [board, piece] = await Promise.all([
    sharp(source).composite([{input:hole,left:x,top:y}]).webp({quality:84}).toBuffer(),
    sharp(source).extract({left:x,top:y,width:112,height:112}).ensureAlpha()
      .composite([{input:mask,blend:'dest-in'},{input:svg(112,112,shape+' fill="none"'+outline)}])
      .webp({quality:90}).toBuffer(),
  ])
  return { answer: String(x), view: { image: image(board), piece: image(piece), y } }
}

export async function render(mode: Mode, id?: string) {
  return mode === 'puzzle' ? puzzle(id) : characters()
}
