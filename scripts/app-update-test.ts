import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import {
  downloadPackage,
  selectUpdatePackage,
  updateTarget,
  verifyPackage
} from '../src/main/core/app-update/Package'
import type { AppUpdateProgress } from '../src/shared/AppUpdateProtocol'

const target = updateTarget('win32', 'x64', false)
const version = '4.18.6'
const body = Buffer.from('installer')
const hash = createHash('sha512').update(body).digest('base64')
const manifest = {
  version,
  files: [{ url: target.name(version), size: body.length, sha512: hash }]
}
const pkg = selectUpdatePackage(manifest, '4.18.5', target)
assert.ok(pkg)
assert.equal(
  pkg.url,
  'https://github.com/wkongxiaojie/FlyEnv/releases/download/v4.18.6/FlyEnv-Setup-4.18.6.exe'
)
assert.equal(selectUpdatePackage(manifest, version, target), undefined)
assert.equal(selectUpdatePackage(manifest, '4.19.0', target), undefined)
assert.throws(() => selectUpdatePackage({ ...manifest, files: [] }, '4.18.5', target), /checksum/)
assert.throws(
  () => selectUpdatePackage({ ...manifest, version: '../outside' }, '4.18.5', target),
  /version/
)
assert.equal(updateTarget('darwin', 'arm64', false).name(version), 'FlyEnv-4.18.6-arm64.dmg')
assert.equal(updateTarget('linux', 'x64', true).name(version), 'FlyEnv-4.18.6-x64.deb')
assert.equal(updateTarget('linux', 'arm64', false).name(version), 'FlyEnv-4.18.6-arm64.rpm')

const directory = await mkdtemp(join(import.meta.dirname, '.app-update-test-'))
try {
  const path = join(directory, 'installer.exe')
  const progress: AppUpdateProgress[] = []
  await downloadPackage(
    Readable.from([body.subarray(0, 3), body.subarray(3)]),
    path,
    pkg,
    (value) => progress.push(value)
  )
  assert.deepEqual(progress, [
    { stage: 'downloading', percent: 33 },
    { stage: 'downloading', percent: 100 },
    { stage: 'verifying' }
  ])
  assert.deepEqual(await readFile(path), body)
  await verifyPackage(path, pkg)
  await writeFile(path, Buffer.from('xnstaller'))
  await assert.rejects(verifyPackage(path, pkg), /SHA-512/)
  await assert.rejects(
    downloadPackage(Readable.from([body.subarray(1)]), join(directory, 'partial'), pkg, () => {}),
    /SHA-512/
  )
  await assert.rejects(
    downloadPackage(
      Readable.from([Buffer.concat([body, body])]),
      join(directory, 'large'),
      pkg,
      () => {}
    ),
    /larger/
  )
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}

console.log('application update tests passed')
