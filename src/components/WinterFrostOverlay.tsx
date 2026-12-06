'use client'

import { useEffect, useRef, useState } from 'react'

interface SnowParticle {
  kind: 'dot' | 'crystal'
  x: number
  y: number
  radius: number
  speed: number
  alpha: number
  swayAmp: number
  swayFreq: number
  phase: number
  glow: boolean
  mode: 'falling' | 'bouncing'
  vx: number
  vy: number
  rotation: number
  spin: number
}

const SNOW_CANVAS_HEIGHT = 98
const SNOW_BASE_Y = 90
const BOX_RADIUS = 8
const RIDGE_TOP_OFFSET = 8

function createRng(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function readIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false
  return document.documentElement.classList.contains('dark')
}

/** 输入框 rounded-[8px] 顶边圆弧基线：左右 8px 沿圆角自然弯下。 */
function boxRimY(x: number, width: number, baseY: number): number {
  const cx = Math.max(0, Math.min(width, x))
  if (cx < BOX_RADIUS) {
    const dx = BOX_RADIUS - cx
    return baseY + BOX_RADIUS - Math.sqrt(Math.max(0, BOX_RADIUS * BOX_RADIUS - dx * dx))
  }
  if (cx > width - BOX_RADIUS) {
    const dx = cx - (width - BOX_RADIUS)
    return baseY + BOX_RADIUS - Math.sqrt(Math.max(0, BOX_RADIUS * BOX_RADIUS - dx * dx))
  }
  return baseY
}

/** 左右肩部圆弧包络：从 0.8px 侧面顺滑收窄，消除笔直切边。 */
function edgeShoulderTaper(x: number, width: number): number {
  const edgeDist = Math.min(x, width - x) - 0.8
  if (edgeDist <= 0) return 0
  if (edgeDist >= 18) return 1
  return Math.pow(Math.sin((edgeDist / 18) * (Math.PI / 2)), 0.75)
}

/** 固定积雪厚度曲线（2.6px ~ 4.4px 平滑自然起伏）。 */
function fixedSnowHeight(x: number, width: number): number {
  const taper = edgeShoulderTaper(x, width)
  if (taper <= 0) return 0
  const wave = 3.5 + Math.sin(x * 0.024) * 0.55 + Math.cos(x * 0.061) * 0.35
  return wave * taper
}

function drawBranch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  length: number,
  width: number,
  alpha: number,
  depth: number,
  colorRgb: string,
  rng: () => number,
) {
  if (depth > 2 || length < 4 || alpha < 0.03) return

  const segments = depth === 0 ? 4 : 2
  const segLen = length / segments
  let cx = x
  let cy = y
  let curAngle = angle

  for (let i = 0; i < segments; i++) {
    curAngle += (rng() - 0.5) * 0.18
    const nx = cx + Math.cos(curAngle) * segLen
    const ny = cy + Math.sin(curAngle) * segLen
    const t = i / segments
    const segAlpha = alpha * (1 - t * 0.72)

    ctx.beginPath()
    ctx.moveTo(cx, cy)
    ctx.lineTo(nx, ny)
    ctx.strokeStyle = `rgba(${colorRgb}, ${segAlpha.toFixed(3)})`
    ctx.lineWidth = Math.max(0.35, width * (1 - t * 0.45))
    ctx.stroke()

    if (depth < 2 && (i > 0 || depth === 0) && rng() < (depth === 0 ? 0.85 : 0.55)) {
      const sign = rng() < 0.5 ? -1 : 1
      const branchAngle = curAngle + sign * (0.48 + rng() * 0.52)
      drawBranch(
        ctx,
        nx,
        ny,
        branchAngle,
        length * (0.34 + rng() * 0.24),
        width * 0.72,
        segAlpha * 0.82,
        depth + 1,
        colorRgb,
        rng,
      )
    }

    cx = nx
    cy = ny
  }
}

function drawFixedSnowRidge(canvas: HTMLCanvasElement, width: number, isDark: boolean) {
  const height = 18
  const baseY = RIDGE_TOP_OFFSET
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.max(1, Math.round(width * dpr))
  canvas.height = Math.round(height * dpr)

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const step = 2
  const pts: Array<{ x: number; topY: number; rimY: number; h: number }> = []
  for (let x = 0; x <= width; x += step) {
    const px = Math.min(width, x)
    const rim = boxRimY(px, width, baseY)
    const h = fixedSnowHeight(px, width)
    pts.push({ x: px, topY: rim - h, rimY: rim, h })
  }
  if (pts[pts.length - 1]?.x !== width) {
    const rim = boxRimY(width, width, baseY)
    const h = fixedSnowHeight(width, width)
    pts.push({ x: width, topY: rim - h, rimY: rim, h })
  }

  ctx.save()
  if (isDark) {
    ctx.shadowColor = 'rgba(255, 255, 255, 0.25)'
    ctx.shadowBlur = 4
  } else {
    ctx.shadowColor = 'rgba(110, 145, 195, 0.26)'
    ctx.shadowBlur = 3
    ctx.shadowOffsetY = 0.6
  }

  ctx.beginPath()
  ctx.moveTo(pts[0].x, pts[0].rimY)
  ctx.lineTo(pts[0].x, pts[0].topY)
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i].x + pts[i + 1].x) * 0.5
    const midY = (pts[i].topY + pts[i + 1].topY) * 0.5
    ctx.quadraticCurveTo(pts[i].x, pts[i].topY, midX, midY)
  }
  const last = pts[pts.length - 1]
  ctx.lineTo(last.x, last.topY)
  for (let i = pts.length - 1; i >= 0; i--) {
    ctx.lineTo(pts[i].x, pts[i].rimY + 0.8)
  }
  ctx.closePath()

  const grad = ctx.createLinearGradient(0, baseY - 5, 0, baseY + BOX_RADIUS)
  if (isDark) {
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.96)')
    grad.addColorStop(0.6, 'rgba(236, 244, 255, 0.88)')
    grad.addColorStop(1, 'rgba(210, 226, 248, 0.45)')
  } else {
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.98)')
    grad.addColorStop(0.55, 'rgba(244, 248, 255, 0.92)')
    grad.addColorStop(1, 'rgba(214, 228, 246, 0.72)')
  }
  ctx.fillStyle = grad
  ctx.fill()
  ctx.restore()

  const rng = createRng(202612062)
  const speckCount = Math.min(70, Math.round(width / 10))
  for (let i = 0; i < speckCount; i++) {
    const px = rng() * width
    const h = fixedSnowHeight(px, width)
    if (h < 1.0) continue
    const topY = boxRimY(px, width, baseY) - h
    const py = topY + rng() * (h * 0.65)
    const r = 0.55 + rng() * 0.7
    const alpha = 0.45 + rng() * 0.45
    ctx.beginPath()
    ctx.arc(px, py, r, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`
    ctx.fill()
  }
}

function drawStaticFrost(canvas: HTMLCanvasElement, width: number, height: number, isDark: boolean) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  canvas.width = Math.max(1, Math.round(width * dpr))
  canvas.height = Math.max(1, Math.round(height * dpr))

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)

  const rng = createRng(20261206)
  const frostRgb = isDark ? '228, 240, 255' : '110, 150, 208'
  const brightRgb = isDark ? '255, 255, 255' : '142, 178, 226'

  // 1. 角落雾化霜晕：左下角与右侧边缘
  const leftMist = ctx.createRadialGradient(0, height, 0, 0, height, 105)
  leftMist.addColorStop(0, `rgba(${frostRgb}, ${isDark ? 0.2 : 0.16})`)
  leftMist.addColorStop(0.55, `rgba(${frostRgb}, ${isDark ? 0.08 : 0.06})`)
  leftMist.addColorStop(1, `rgba(${frostRgb}, 0)`)
  ctx.fillStyle = leftMist
  ctx.fillRect(0, Math.max(0, height - 110), 110, 110)

  const rightMist = ctx.createRadialGradient(width, height * 0.45, 0, width, height * 0.45, 185)
  rightMist.addColorStop(0, `rgba(${frostRgb}, ${isDark ? 0.22 : 0.17})`)
  rightMist.addColorStop(0.5, `rgba(${frostRgb}, ${isDark ? 0.09 : 0.07})`)
  rightMist.addColorStop(1, `rgba(${frostRgb}, 0)`)
  ctx.fillStyle = rightMist
  ctx.fillRect(Math.max(0, width - 190), 0, 190, height)

  // 2. 树枝状冰晶细丝（右侧 28 根 + 左下角 14 根）
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  for (let i = 0; i < 28; i++) {
    const fromTopCorner = i < 8
    const fromBottomCorner = i >= 8 && i < 14
    const startX = fromTopCorner ? width - rng() * 34 : width
    const startY = fromTopCorner
      ? rng() * 14
      : fromBottomCorner
        ? height - rng() * 20
        : rng() * height
    const baseAngle = fromTopCorner
      ? Math.PI * (0.62 + rng() * 0.34)
      : fromBottomCorner
        ? -Math.PI * (0.62 + rng() * 0.34)
        : Math.PI + (rng() - 0.5) * 0.95
    const length = 26 + rng() * 88
    const lineWidth = 0.45 + rng() * 0.5
    const alpha = (isDark ? 0.32 : 0.26) + rng() * (isDark ? 0.34 : 0.26)

    drawBranch(ctx, startX, startY, baseAngle, length, lineWidth, alpha, 0, frostRgb, rng)
  }

  for (let i = 0; i < 14; i++) {
    const onBottomEdge = i < 6
    const startX = onBottomEdge ? rng() * 58 : rng() * 8
    const startY = onBottomEdge ? height : height - rng() * 48
    const baseAngle = -Math.PI * (0.1 + rng() * 0.36)
    const length = 22 + rng() * 56
    const lineWidth = 0.45 + rng() * 0.45
    const alpha = (isDark ? 0.28 : 0.22) + rng() * (isDark ? 0.3 : 0.24)

    drawBranch(ctx, startX, startY, baseAngle, length, lineWidth, alpha, 0, frostRgb, rng)
  }

  // 3. 细碎霜粉颗粒（边缘指数衰减）
  for (let i = 0; i < 440; i++) {
    const dist = Math.pow(rng(), 2.2) * 175
    const px = width - dist
    const py = rng() * height
    if (px < 0) continue
    const falloff = 1 - dist / 175
    const radius = 0.45 + rng() * 0.8
    const alpha = falloff * (0.14 + rng() * (isDark ? 0.58 : 0.44))
    ctx.beginPath()
    ctx.arc(px, py, radius, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(${brightRgb}, ${alpha.toFixed(3)})`
    ctx.fill()
  }

  for (let i = 0; i < 210; i++) {
    const dist = Math.pow(rng(), 2.1) * 100
    const angle = -rng() * (Math.PI * 0.52)
    const px = Math.cos(angle) * dist
    const py = height + Math.sin(angle) * dist
    if (px > width || py < 0) continue
    const falloff = 1 - dist / 100
    const radius = 0.45 + rng() * 0.75
    const alpha = falloff * (0.12 + rng() * (isDark ? 0.52 : 0.4))
    ctx.beginPath()
    ctx.arc(px, py, radius, 0, Math.PI * 2)
    ctx.fillStyle = `rgba(${brightRgb}, ${alpha.toFixed(3)})`
    ctx.fill()
  }
}

function drawCrystalFlake(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  rotation: number,
  colorRgb: string,
  alpha: number,
) {
  ctx.save()
  ctx.translate(x, y)
  ctx.rotate(rotation)
  ctx.strokeStyle = `rgba(${colorRgb}, ${alpha.toFixed(3)})`
  ctx.lineCap = 'round'
  ctx.lineWidth = Math.max(0.7, radius * 0.17)

  for (let arm = 0; arm < 6; arm++) {
    const angle = (arm * Math.PI) / 3
    const cos = Math.cos(angle)
    const sin = Math.sin(angle)

    ctx.beginPath()
    ctx.moveTo(0, 0)
    ctx.lineTo(cos * radius, sin * radius)
    ctx.stroke()

    for (const ratio of [0.46, 0.74]) {
      const bx = cos * radius * ratio
      const by = sin * radius * ratio
      const branchLen = radius * (ratio < 0.6 ? 0.34 : 0.24)
      for (const sign of [-1, 1]) {
        const bAngle = angle + sign * 0.68
        ctx.beginPath()
        ctx.moveTo(bx, by)
        ctx.lineTo(bx + Math.cos(bAngle) * branchLen, by + Math.sin(bAngle) * branchLen)
        ctx.stroke()
      }
    }
  }

  ctx.restore()
}

function createSnowParticles(width: number): SnowParticle[] {
  const dotCount = Math.max(34, Math.min(50, Math.round(width / 17)))
  const particles: SnowParticle[] = []

  for (let i = 0; i < dotCount; i++) {
    const roll = Math.random()
    if (roll < 0.55) {
      particles.push({
        kind: 'dot',
        x: Math.random() * width,
        y: Math.random() * SNOW_BASE_Y,
        radius: 0.8 + Math.random() * 0.6,
        speed: 13 + Math.random() * 8,
        alpha: 0.32 + Math.random() * 0.25,
        swayAmp: 4 + Math.random() * 6,
        swayFreq: 0.7 + Math.random() * 0.8,
        phase: Math.random() * Math.PI * 2,
        glow: false,
        mode: 'falling',
        vx: 0,
        vy: 0,
        rotation: 0,
        spin: 0,
      })
    } else if (roll < 0.88) {
      particles.push({
        kind: 'dot',
        x: Math.random() * width,
        y: Math.random() * SNOW_BASE_Y,
        radius: 1.5 + Math.random() * 0.7,
        speed: 19 + Math.random() * 10,
        alpha: 0.58 + Math.random() * 0.24,
        swayAmp: 6 + Math.random() * 8,
        swayFreq: 0.9 + Math.random() * 0.8,
        phase: Math.random() * Math.PI * 2,
        glow: false,
        mode: 'falling',
        vx: 0,
        vy: 0,
        rotation: 0,
        spin: 0,
      })
    } else {
      particles.push({
        kind: 'dot',
        x: Math.random() * width,
        y: Math.random() * SNOW_BASE_Y,
        radius: 2.3 + Math.random() * 0.7,
        speed: 24 + Math.random() * 11,
        alpha: 0.85 + Math.random() * 0.13,
        swayAmp: 8 + Math.random() * 9,
        swayFreq: 1.1 + Math.random() * 0.8,
        phase: Math.random() * Math.PI * 2,
        glow: true,
        mode: 'falling',
        vx: 0,
        vy: 0,
        rotation: 0,
        spin: 0,
      })
    }
  }

  for (let i = 0; i < 3; i++) {
    particles.push({
      kind: 'crystal',
      x: Math.random() * width,
      y: -25 - i * 38 - Math.random() * 25,
      radius: 4.3 + Math.random() * 1.9,
      speed: 15 + Math.random() * 7,
      alpha: 0.72 + Math.random() * 0.22,
      swayAmp: 12 + Math.random() * 8,
      swayFreq: 0.8 + Math.random() * 0.6,
      phase: Math.random() * Math.PI * 2,
      glow: true,
      mode: 'falling',
      vx: 0,
      vy: 0,
      rotation: Math.random() * Math.PI * 2,
      spin: (Math.random() < 0.5 ? -1 : 1) * (0.45 + Math.random() * 0.55),
    })
  }

  return particles
}

const SNOW_STORAGE_KEY = 'vidx-winter-snow'
const SNOW_EVENT_NAME = 'vidx-winter-snow-changed'

function readWinterSnowEnabled(): boolean {
  if (typeof window === 'undefined') return true
  try {
    return localStorage.getItem(SNOW_STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

/** 读取并切换评论区飘雪特效偏好（默认开启，持久化到 localStorage 并跨组件同步）。 */
export function useWinterSnowEnabled(): [boolean, () => void] {
  const [enabled, setEnabled] = useState<boolean>(readWinterSnowEnabled)

  useEffect(() => {
    const sync = () => setEnabled(readWinterSnowEnabled())
    window.addEventListener(SNOW_EVENT_NAME, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(SNOW_EVENT_NAME, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  const toggle = () => {
    const next = !readWinterSnowEnabled()
    try {
      localStorage.setItem(SNOW_STORAGE_KEY, next ? 'on' : 'off')
    } catch {
      // ignore storage errors
    }
    setEnabled(next)
    window.dispatchEvent(new Event(SNOW_EVENT_NAME))
  }

  return [enabled, toggle]
}

/** 评论输入框冬季装饰挂件：框外上方飘雪 + 偶尔轻弹 + ❄️ 晶瓣 + 固定圆角积雪 + 框内冰霜。 */
function WinterFrostCanvas() {
  const rootRef = useRef<HTMLDivElement>(null)
  const snowCanvasRef = useRef<HTMLCanvasElement>(null)
  const ridgeCanvasRef = useRef<HTMLCanvasElement>(null)
  const frostCanvasRef = useRef<HTMLCanvasElement>(null)
  const [isDark, setIsDark] = useState<boolean>(readIsDarkTheme)

  useEffect(() => {
    const syncTheme = () => setIsDark(readIsDarkTheme())
    syncTheme()
    const observer = new MutationObserver(syncTheme)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    })
    return () => observer.disconnect()
  }, [])

  // 框内冰霜与框顶固定积雪：仅在尺寸或主题变化时绘制一次
  useEffect(() => {
    const root = rootRef.current
    const frostCanvas = frostCanvasRef.current
    const ridgeCanvas = ridgeCanvasRef.current
    if (!root || !frostCanvas || !ridgeCanvas) return

    const redraw = () => {
      const rect = root.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        drawStaticFrost(frostCanvas, rect.width, rect.height, isDark)
        drawFixedSnowRidge(ridgeCanvas, rect.width, isDark)
      }
    }

    redraw()
    const observer = new ResizeObserver(redraw)
    observer.observe(root)
    return () => observer.disconnect()
  }, [isDark])

  // 框外飘雪 + 偶尔轻弹 + ❄️ 晶瓣
  useEffect(() => {
    const snowCanvas = snowCanvasRef.current
    if (!snowCanvas) return

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let width = snowCanvas.parentElement?.clientWidth || 320
    let particles = createSnowParticles(width)
    let rafId = 0
    let lastTime = performance.now()
    let elapsed = 0

    const syncSize = () => {
      const nextWidth = snowCanvas.parentElement?.clientWidth || 320
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = nextWidth
      snowCanvas.width = Math.max(1, Math.round(nextWidth * dpr))
      snowCanvas.height = Math.round(SNOW_CANVAS_HEIGHT * dpr)
      if (particles.length === 0) {
        particles = createSnowParticles(nextWidth)
      }
    }

    const getSurfaceY = (x: number): number => {
      return boxRimY(x, width, SNOW_BASE_Y) - fixedSnowHeight(x, width)
    }

    const respawnParticle = (p: SnowParticle) => {
      p.mode = 'falling'
      p.vx = 0
      p.vy = 0
      p.x = Math.random() * width
      p.y = p.kind === 'crystal' ? -30 - Math.random() * 90 : -2 - Math.random() * 14
    }

    const renderFrame = (dt: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const ctx = snowCanvas.getContext('2d')
      if (!ctx) return

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, SNOW_CANVAS_HEIGHT)

      const particleRgb = isDark ? '255, 255, 255' : '118, 158, 214'
      const glowRgb = isDark ? '220, 238, 255' : '150, 186, 232'

      for (const p of particles) {
        let drawX = p.x

        if (!reducedMotion) {
          if (p.mode === 'bouncing') {
            p.vy += 105 * dt
            p.x += p.vx * dt
            p.y += p.vy * dt
            drawX = ((p.x % width) + width) % width
            const surfaceY = getSurfaceY(drawX)

            if (p.y >= surfaceY && p.vy > 0) {
              respawnParticle(p)
              continue
            }
          } else {
            p.y += p.speed * dt
            if (p.kind === 'crystal') {
              p.rotation += p.spin * dt
            }
            const driftX = p.x + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp
            drawX = ((driftX % width) + width) % width
            const surfaceY = getSurfaceY(drawX)

            if (p.y >= surfaceY) {
              if (p.kind === 'dot' && Math.random() < 0.08) {
                p.mode = 'bouncing'
                p.x = drawX
                p.y = surfaceY
                p.vy = -(15 + Math.random() * 13)
                p.vx = (Math.random() - 0.5) * 20
              } else {
                respawnParticle(p)
                continue
              }
            }
          }
        } else {
          const driftX = p.x + Math.sin(elapsed * p.swayFreq + p.phase) * p.swayAmp
          drawX = ((driftX % width) + width) % width
        }

        if (p.y < -8) continue

        const topFade = Math.min(1, Math.max(0, p.y / 18))
        const opacity = p.alpha * topFade
        if (opacity <= 0.01) continue

        if (p.kind === 'crystal') {
          drawCrystalFlake(ctx, drawX, p.y, p.radius, p.rotation, particleRgb, opacity)
          continue
        }

        if (p.glow) {
          const halo = ctx.createRadialGradient(drawX, p.y, 0, drawX, p.y, p.radius * 2.6)
          halo.addColorStop(0, `rgba(${glowRgb}, ${(opacity * 0.45).toFixed(3)})`)
          halo.addColorStop(1, `rgba(${glowRgb}, 0)`)
          ctx.fillStyle = halo
          ctx.beginPath()
          ctx.arc(drawX, p.y, p.radius * 2.6, 0, Math.PI * 2)
          ctx.fill()
        }

        ctx.beginPath()
        ctx.arc(drawX, p.y, p.radius, 0, Math.PI * 2)
        ctx.fillStyle = `rgba(${particleRgb}, ${opacity.toFixed(3)})`
        ctx.fill()
      }
    }

    syncSize()
    renderFrame(0)

    if (reducedMotion) {
      const resizeObserver = new ResizeObserver(() => {
        syncSize()
        renderFrame(0)
      })
      if (snowCanvas.parentElement) resizeObserver.observe(snowCanvas.parentElement)
      return () => resizeObserver.disconnect()
    }

    const tick = (now: number) => {
      if (document.visibilityState !== 'hidden') {
        const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
        elapsed += dt
        renderFrame(dt)
      }
      lastTime = now
      rafId = window.requestAnimationFrame(tick)
    }

    const onVisibilityChange = () => {
      lastTime = performance.now()
    }

    rafId = window.requestAnimationFrame(tick)
    document.addEventListener('visibilitychange', onVisibilityChange)

    const resizeObserver = new ResizeObserver(() => {
      syncSize()
    })
    if (snowCanvas.parentElement) resizeObserver.observe(snowCanvas.parentElement)

    return () => {
      window.cancelAnimationFrame(rafId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      resizeObserver.disconnect()
    }
  }, [isDark])

  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 select-none"
    >
      {/* 框外上方飘雪 + 偶尔轻弹 + ❄️ 晶瓣 */}
      <canvas
        ref={snowCanvasRef}
        className="pointer-events-none absolute inset-x-0 -top-[90px] z-20 h-[98px] w-full"
      />

      {/* 框顶固定圆角积雪层 */}
      <canvas
        ref={ridgeCanvasRef}
        className="pointer-events-none absolute inset-x-0 -top-[8px] z-[2] h-[18px] w-full"
      />

      {/* 框内冰霜结晶纹（z-0 确保严格在所有输入与按钮 UI 之下） */}
      <div
        className={
          isDark
            ? 'pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[8px] border border-white/[0.16] shadow-[inset_0_1px_0_rgba(255,255,255,0.28)]'
            : 'pointer-events-none absolute inset-0 z-0 overflow-hidden rounded-[8px] border border-[#9bbce6]/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.9)]'
        }
      >
        <canvas ref={frostCanvasRef} className="h-full w-full" />
      </div>
    </div>
  )
}

export default function WinterFrostOverlay() {
  const [enabled] = useWinterSnowEnabled()
  if (!enabled) return null
  return <WinterFrostCanvas />
}
