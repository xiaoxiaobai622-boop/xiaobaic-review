// Original procedural landscapes, deterministic for reproducible releases.
import sharp from 'sharp'
import { mkdir } from 'node:fs/promises'

const folder = 'public/sms-landscapes'
await mkdir(folder, { recursive: true })
const palettes = [
  ['#193755','#f3ae74','#364b65','#283650','#121e35'],
  ['#8fcdd8','#fcecc1','#667e8a','#397374','#163c45'],
  ['#40375d','#f6b4ac','#896783','#59436d','#252341'],
  ['#526d88','#ffddac','#97887e','#6d6262','#333848'],
  ['#103957','#9ed4db','#547790','#365570','#172f4c'],
  ['#946260','#ffca90','#c77d5c','#8a4e55','#452f40'],
]
for (let index = 0; index < 30; index++) {
  let seed = index + 1
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const [sky, horizon, ...colors] = palettes[index % palettes.length]
  const sun = Math.round(70 + rand() * 500)
  const lake = index % 3 === 0
  const city = index % 5 === 1
  let art = `<svg width="640" height="360" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="sky" x2="0" y2="1"><stop stop-color="${sky}"/><stop offset="0.68" stop-color="${horizon}"/><stop offset="1" stop-color="${sky}"/></linearGradient></defs>
  <rect width="640" height="360" fill="url(#sky)"/>
  <circle cx="${sun}" cy="${65+rand()*100}" r="${24+rand()*24}" fill="#fff7da"/>`
  for (let i=0; i<24; i++) {
    art += `<ellipse cx="${rand()*640}" cy="${rand()*160}" rx="${rand()*110}" ry="${rand()*5}" fill="white" opacity=".13"/>`
  }
  for (const [layer, color] of colors.entries()) {
    const base = 175 + layer * 47
    let path = 'M0 360'
    for (let x=0; x<=650; x+=10) {
      const y = base + 31*Math.sin(x/81+index+layer) + 26*Math.cos(x/42+layer) + rand()*16
      path += ` L${x} ${y}`
    }
    art += `<path d="${path} L650 360Z" fill="${color}"/>`
    if (city) {
      for (let x=0; x<640; x+=32) {
        const top = base - rand()*95
        art += `<rect x="${x}" y="${top}" width="29" height="230" fill="${color}"/>`
        for (let row=top+7; row<base+24; row+=10) {
          for (let col=4; col<27; col+=8) if (rand()>.5) art += `<rect x="${x+col}" y="${row}" width="3" height="4" fill="${horizon}" opacity=".7"/>`
        }
      }
    }
  }
  if (lake) {
    art += `<rect y="256" width="640" height="104" fill="${colors[1]}"/>`
    for (let i=0; i<170; i++) {
      const y = 256+rand()*104
      art += `<rect x="${sun+(rand()-.5)*y*.5}" y="${y}" width="${rand()*42}" height="2" fill="${horizon}" opacity=".55"/>`
    }
  }
  for (let i=0; i<55; i++) {
    const x=rand()*640, y=340+rand()*30, h=20+rand()*75
    art += `<path d="M${x} ${y-h} l-13 ${h} h26Z" fill="${colors[2]}"/>`
  }
  await sharp(Buffer.from(art+'</svg>')).webp({quality:84}).toFile(`${folder}/${index}.webp`)
}
