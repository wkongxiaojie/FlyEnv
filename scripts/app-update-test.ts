import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import {
  downloadPackage,
  selectUpdatePackage,
  updateTarget,
  verifyPackage
} from '../src/main/core/app-update/Package'
import { installerCommand, startInstallerAfterExit } from '../src/main/core/app-update/Install'
import type { AppUpdateProgress } from '../src/shared/AppUpdateProtocol'

if (process.argv[2] === '--test-update-handoff') {
  await startInstallerAfterExit(process.argv[3]!)
  process.send?.('launcher-ready')
  await once(process, 'message')
  process.exit(0)
}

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

  const windows = installerCommand('win32', 123, "C:\\Users\\D'Angelo\\FlyEnv Setup.exe")
  const script = Buffer.from(windows.args.at(-1)!, 'base64').toString('utf16le')
  assert.match(script, /if \(-not \$flyenv\.WaitForExit\(300000\)\) \{ throw/)
  assert.ok(script.indexOf('$flyenv.Handle') < script.indexOf('"ready"'))
  assert.ok(script.indexOf('"ready"') < script.indexOf('WaitForExit'))
  assert.ok(script.indexOf('WaitForExit') < script.indexOf('Start-Process -FilePath $installer'))
  assert.match(script, /install-launch-error\.txt/)
  assert.match(script, /explorer\.exe/)
  assert.equal(windows.env?.FLYENV_UPDATE_PARENT_PID, '123')
  assert.equal(windows.env?.FLYENV_UPDATE_INSTALLER, "C:\\Users\\D'Angelo\\FlyEnv Setup.exe")
  assert.equal(installerCommand('darwin', 123, '/tmp/FlyEnv.dmg').args.at(-2), '/usr/bin/open')
  assert.equal(installerCommand('linux', 123, '/tmp/FlyEnv.deb').args.at(-2), 'xdg-open')

  if (process.platform === 'win32') {
    await assert.rejects(
      startInstallerAfterExit(join(directory, 'missing.exe')),
      /launcher could not prepare the installer/
    )
    assert.match(
      await readFile(join(directory, 'install-launch-error.txt'), 'utf8'),
      /Installer file not found/
    )
    const marker = join(directory, 'installed.txt')
    const fixture = join(directory, "FlyEnv test's installer.cmd")
    await writeFile(fixture, '@echo off\r\n> "%~dp0installed.txt" echo installed\r\n')
    const parent = spawn(process.execPath, [process.argv[1]!, '--test-update-handoff', fixture], {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      windowsHide: true
    })
    const parentExit = once(parent, 'exit')
    try {
      const result = await Promise.race([once(parent, 'message'), parentExit])
      assert.equal(result[0], 'launcher-ready')
      await assert.rejects(readFile(marker), { code: 'ENOENT' })
      parent.send('quit')
      assert.deepEqual(await parentExit, [0, null])
      let installed = ''
      for (let retry = 0; retry < 30 && !installed; retry += 1) {
        installed = await readFile(marker, 'utf8').catch(() => '')
        if (!installed) await delay(100)
      }
      assert.equal(installed.trim(), 'installed')
    } finally {
      parent.kill()
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 3 })
}

console.log('application update tests passed')
