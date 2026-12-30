// Exercise the real check and GET handler in a temporary copy with two
// synthetic objects. Never use the caller's store or publish an object.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { digest } from '../src/lib/playback-identity'
import { BLOCK_BYTES } from '../src/lib/playback-index'

const gate = 'scripts/check-tutorial-release.mts'
const workflow = readFileSync('.github/workflows/xiaobaic-ci-deploy.yml', 'utf8')
const check = workflow.indexOf(gate)
assert.ok(workflow.indexOf('sudo docker load') >= 0 && check > workflow.indexOf('sudo docker load'))
for (const token of ['docker tag "$live_tag"', 'cp .env "$env_backup"', 'docker compose up']) {
  assert.ok(check < workflow.indexOf(token), 'Expected a blocking verification before ' + token)
}
assert.ok(readFileSync('Dockerfile', 'utf8').includes('/app/' + gate + ' ./' + gate))
const lab = realpathSync(mkdtempSync(join(tmpdir(), 'tutorial-gate-')))
try {
  for (const file of ['tsconfig.json', 'package.json', gate, 'src/app/api/help/tutorial/[media]/route.ts',
    'src/lib/approved-mp4.json', 'src/lib/mp4-proofs.ts',
    ...['playback-identity', 'playback-index', 'playback-block-stream', 'playback-rendition',
      'verified-playback', 'storage', 'storage-keys', 's3-storage', 'transfer-tuning',
      'logging', 'download-names', 'media-cdn', 'media-redirect', 'progressive-range'].map(name => 'src/lib/' + name + '.ts')]) {
    mkdirSync(dirname(join(lab, file)), {recursive: true})
    copyFileSync(file, join(lab, file))
  }
  symlinkSync(resolve('node_modules'), join(lab, 'node_modules'), 'junction')
  const raw = Buffer.from('synthetic-input')
  const copy = Buffer.alloc(BLOCK_BYTES + 17, 41)
  const original = 'fixture/original.mp4'
  const revision = digest(copy)
  const blocks = {revision, size: copy.length, blockBytes: BLOCK_BYTES,
    hashes: [digest(copy.subarray(0, BLOCK_BYTES)), digest(copy.subarray(BLOCK_BYTES))]}
  writeFileSync(join(lab, 'src/lib/onboarding-tutorial-manifest.ts'), 'export const onboardingTutorial = ' +
    JSON.stringify({videoStoragePath: original, fileSize: raw.length, sha256: digest(raw)}))
  writeFileSync(join(lab, 'src/lib/playback-renditions.json'), JSON.stringify([{
    original, bytes: raw.length, sha256: digest(raw), playbackBytes: copy.length, playbackSha256: revision, blocks,
  }]))
  const root = join(lab, 'objects')
  const target = join(root, 'fixture/playback', revision + '.mp4')
  mkdirSync(dirname(target), {recursive: true})
  const run = (name: string, status: number, phase?: string) => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', gate], {cwd: lab, encoding: 'utf8', timeout: 20_000,
      env: { PATH: process.env.PATH, NODE_ENV: 'production', STORAGE_PROVIDER: 'local',
        STORAGE_ROOT: root, TSX_DISABLE_CACHE: '1' }})
    assert.equal(result.status, status, name + ': ' + result.stderr)
    const report = JSON.parse((status ? result.stderr : result.stdout).trim().split('\n').pop()!)
    assert.equal(report.blocked, status !== 0)
    if (phase) assert.equal(report.phase, phase)
    else {
      assert.equal(report.status, 206)
      assert.equal(report.revision, revision)
    }
    console.log('PASS', name, status, report.reason ?? report.status)
  }
  writeFileSync(join(root, original), raw)
  run('missing copy', 2, 'copy')
  writeFileSync(target, copy.subarray(0, 4))
  run('short copy', 2, 'copy')
  const wrong = Buffer.from(copy)
  wrong[wrong.length - 1] ^= 1
  writeFileSync(target, wrong)
  run('changed final block', 2, 'copy-readback')
  assert.deepEqual(readFileSync(target), wrong)
  writeFileSync(target, copy)
  writeFileSync(join(root, original), Buffer.alloc(raw.length))
  run('wrong original', 2, 'original')
  writeFileSync(join(root, original), raw)
  run('verified release', 0)
  assert.deepEqual(readFileSync(target), copy)
} finally {
  rmSync(lab, {recursive: true, force: true})
}
