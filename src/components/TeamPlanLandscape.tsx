import { useId } from 'react'

// Four small film stills, drawn locally. No media, image requests or fonts.
const colours = [
  ['#7595bf', '#edddd3', '#a8b4c5', '#647fa1', '#30506d', '#182f47', '#ffedd1'],
  ['#b4514c', '#ffcb85', '#e87e50', '#be533f', '#7d3030', '#381f30', '#ffe19b'],
  ['#1e8687', '#ffedb6', '#85b6a1', '#3a8b7a', '#12565c', '#052f3a', '#fff8db'],
  ['#322960', '#f3a9ad', '#8265a2', '#574682', '#272957', '#141935', '#feeac7'],
] as const
function noise(i: number) {
  const v = Math.sin(i * 789.12) * 23900
  return v - Math.floor(v)
}

export default function TeamPlanLandscape({ scene }: { scene: number }) {
  const id = 'p' + useId().replace(/[^a-zA-Z0-9]/g, '')
  const [top, light, far, mid, close, ink, sun] = colours[scene]
  const [sx, sy, sr] = [
    [113, 66, 17],
    [193, 69, 34],
    [162, 64, 18],
    [241, 42, 13],
  ][scene]
  const ridge = (height: (x: number) => number, seed: number, rough: number) =>
    'M-1 150 ' +
    Array.from(
      { length: 161 },
      (_, i) => 'L' + i * 2 + ' ' + (height(i * 2) + rough * noise(i + seed)).toFixed(1),
    ).join(' ') +
    'V150Z'
  return (
    <svg
      viewBox="0 0 320 140"
      className="block h-full w-full"
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <linearGradient id={id + 'sky'} x2="0%" y2="100%">
          <stop stopColor={top} />
          <stop offset=".73" stopColor={light} />
          <stop offset="1" stopColor={mid} />
        </linearGradient>
        <radialGradient id={id + 'glow'}>
          <stop stopColor={sun} stopOpacity=".75" />
          <stop offset="1" stopColor={sun} stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + 'sea'} x2="0%" y2="100%">
          <stop stopColor={light} />
          <stop offset="1" stopColor={scene === 2 ? '#298987' : mid} />
        </linearGradient>
        <filter id={id + 'grain'}>
          <feTurbulence type="fractalNoise" baseFrequency=".7" numOctaves="3" stitchTiles="stitch" />
        </filter>
      </defs>
      <rect width="320" height="140" fill={'url(#' + id + 'sky)'} />
      <circle cx={sx} cy={sy} r="96" fill={'url(#' + id + 'glow)'} />
      <circle cx={sx} cy={sy} r={sr} fill={sun} />
      {scene === 3 &&
        Array.from({ length: 65 }, (_, i) => (
          <circle
            key={i}
            cx={320 * noise(i + 8)}
            cy={60 * noise(i + 42)}
            r={noise(i + 761) * 0.8}
            fill="white"
            opacity=".75"
          />
        ))}
      {scene !== 3 &&
        Array.from({ length: 20 }, (_, i) => (
          <ellipse
            key={i}
            cx={320 * noise(i + 12)}
            cy={27 + 53 * noise(i + 74)}
            rx={45 * noise(i + 62)}
            ry={noise(i + 8) * 1.5}
            fill={sun}
            opacity=".12"
          />
        ))}
      <path
        d={ridge(
          (x) => 80 + Math.sin(x / 40 + scene) * 8 + Math.sin(x / 13) * 4 + Math.cos(x / 7) * 2,
          70,
          4,
        )}
        fill={far}
      />
      {scene === 0 && (
        <>
          <path
            d={ridge(
              (x) =>
                Math.min(
                  79 + 6 * Math.sin(x / 14),
                  34 + Math.abs(x - 208) * 0.59,
                  47 + Math.abs(x - 246) * 0.75,
                  53 + Math.abs(x - 54) * 0.75,
                ),
              40,
              5,
            )}
            fill={mid}
          />
          <path
            fill="#fff1df"
            d="M148 74l60-38-7 12 9-6-7 13-4-2-14 15 4-11-25 14 7-9zM221 69l25-21-10 16 1-6zM34 70l20-16-4 9-3-1z"
          />
          <path
            d={ridge((x) => 94 + 7 * Math.sin(x / 25) - Math.abs(x - 139) * 0.13, 120, 4)}
            fill={close}
            opacity=".82"
          />
          <path d={ridge((x) => 119 - 32 * Math.cos((x - 310) / 67), 11, 6)} fill={ink} />
          {Array.from({ length: 85 }, (_, i) => {
            const x = noise(i + 8) * 320,
              h = 4 + noise(i + 123) * 19
            return (
              <path
                key={i}
                transform={
                  'translate(' + x + ' ' + (121 - 32 * Math.cos((x - 310) / 67)) + ') scale(' + h / 20 + ')'
                }
                fill={ink}
                d="M0 -20l-3 10h1.8L-5 0H5l-3.8-10H3Z"
              />
            )
          })}
        </>
      )}
      {scene === 1 && (
        <>
          <path fill={mid} d="M0 62Q58 66 102 89T240 83L320 64V140H0Z" />
          <path fill="#f59054" d="M0 123Q79 118 191 93T320 76V140H0Z" />
          <path fill={close} d="M0 50C62 61 100 104 241 125L320 128V140H0Z" />
          <path fill={ink} d="M0 109Q97 130 171 121T320 80V140H0Z" />
          <g fill={ink} transform="translate(222 112)">
            <circle cy="-12" r="1.35" />
            <path d="M-1-10h2l1 6-1 1 1 4h-1l-1-4-1 5h-1l.5-6-1-4z" />
            <path d="M0 0l-26 6 1 .6 31-7Z" />
          </g>
        </>
      )}
      {scene === 2 && (
        <>
          <path
            fill={mid}
            d={ridge(
              (x) =>
                Math.min(
                  99,
                  39 + x * 0.33 + 9 * Math.cos(x / 18),
                  42 + (320 - x) * 0.36 + Math.cos(x / 16) * 8,
                ),
              810,
              4,
            )}
          />
          <rect y="95" height="45" width="320" fill={'url(#' + id + 'sea)'} />
          <path fill={close} d="M0 50Q39 59 51 78T127 97L0 104ZM320 32Q275 49 251 78T205 95L320 100Z" />
          <path fill={ink} d="M0 78Q28 85 34 96L93 105L0 114ZM320 69Q292 80 276 94L232 102L320 109Z" />
          {Array.from({ length: 95 }, (_, i) => (
            <rect
              key={i}
              x={320 * noise(i + 77)}
              y={96 + 44 * noise(i + 8)}
              width={noise(i + 70) * 34}
              height={noise(i + 50) * 0.9}
              fill={i % 3 ? sun : ink}
              opacity=".38"
            />
          ))}
          <path d="M151 112l14-32-1 31Z" fill={ink} />
          <path d="M167 86l8 24-8 1Z" fill="#fff9e8" />
          <path d="M148 113h31l-6 4h-20Z" fill={ink} />
          <path d="M154 120l10 20 5-20Z" fill={ink} opacity=".25" />
        </>
      )}
      {scene === 3 &&
        [mid, close, ink].map((fill, k) => (
          <g key={k} fill={fill}>
            {Array.from({ length: 25 }, (_, i) => {
              const h = Math.round(noise(i + 82 * k) * 35) + 14 + (2 - k) * 9 + (i === 10 && k === 1 ? 38 : 0)
              const x = i * 14 - k * 7,
                y = 140 - h
              return (
                <g key={i}>
                  <rect x={x} y={y} width="15" height={h} />
                  <rect x={x + 3} y={y - 3} width="6" height="4" />
                  {i % 4 === 2 && <rect x={x + 5} y={y - 16} width=".85" height="18" />}
                  {k > 0 &&
                    Array.from({ length: Math.floor(h / 6) }, (_, j) => (
                      <rect
                        key={j}
                        x={x + 2 + Math.floor(noise(i + j + 1) * 3) * 4}
                        y={y + 4 + j * 6}
                        width={i % 3 === 0 ? 4 : 2}
                        height="1.2"
                        opacity={noise(i * j + 19)}
                        fill={sun}
                      />
                    ))}
                </g>
              )
            })}
          </g>
        ))}
      {scene !== 3 &&
        [0, 1, 2].map((i) => (
          <path
            key={i}
            d="M-6-2Q-1-2 0 1Q1-2 6-3"
            transform={
              'translate(' +
              (scene === 1 ? 79 + i * 12 : 82 + i * 13) +
              ' ' +
              [46, 39, 43][i] +
              ') scale(' +
              [0.9, 0.58, 0.45][i] +
              ')'
            }
            fill="none"
            stroke={ink}
            strokeWidth="1.3"
          />
        ))}
      <rect
        width="320"
        height="140"
        filter={'url(#' + id + 'grain)'}
        opacity=".13"
        style={{ mixBlendMode: 'soft-light' }}
      />
    </svg>
  )
}
