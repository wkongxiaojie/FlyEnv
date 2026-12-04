#!/usr/bin/env node

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { transformSync } from 'esbuild'
import { computed, nextTick, reactive, watch } from 'vue'
import type { Module } from '../src/render/core/Module/Module'

const moduleSource = readFileSync(
  new URL('../src/render/core/Module/Module.ts', import.meta.url),
  'utf8'
)
const installedItemSource = readFileSync(
  new URL('../src/render/core/Module/ModuleInstalledItem.ts', import.meta.url),
  'utf8'
)
const serviceManagerSource = readFileSync(
  new URL('../src/render/components/ServiceManager/index.vue', import.meta.url),
  'utf8'
)
const serviceManagerSetupSource = readFileSync(
  new URL('../src/render/components/ServiceManager/setup.ts', import.meta.url),
  'utf8'
)
const mysqlManageSource = readFileSync(
  new URL('../src/render/components/Mysql/Manage/index.vue', import.meta.url),
  'utf8'
)
const customerModuleSource = readFileSync(
  new URL('../src/render/core/ModuleCustomer.ts', import.meta.url),
  'utf8'
)
const customerModuleListSource = readFileSync(
  new URL('../src/render/components/CustomerModule/List.vue', import.meta.url),
  'utf8'
)

assert.match(
  moduleSource,
  /starting: boolean = false/,
  'an exclusive module must expose one shared start-in-progress state'
)
assert.match(
  moduleSource,
  /private startFlight\?: Promise<string \| boolean>/,
  'an exclusive module must retain its active start promise'
)
assert.match(
  moduleSource,
  /startSingleFlight\(start: \(\) => Promise<string \| boolean>\)/,
  'an exclusive module must coalesce concurrent start requests'
)
assert.match(
  moduleSource,
  /Promise\.all\(this\.installed\.map\(\(a\) => a\.stop\(\)\)\)/,
  'version switching must continue to wait for every version stop before starting the target'
)
assert.match(
  installedItemSource,
  /module\.startSingleFlight\(\(\) => this\.startInternal\(\)\)/,
  'version starts must enter the module-level single-flight gate'
)
assert.match(
  serviceManagerSource,
  /:disabled="versionRunning"/,
  'service action buttons must be natively disabled while another version is operating'
)
assert.match(
  serviceManagerSetupSource,
  /if \(versionRunning\.value\) \{\s*return\s*\}/,
  'the service action handler must reject clicks that bypass native disabled state'
)
assert.match(
  mysqlManageSource,
  /return module\.starting \|\| module\.installed\.some\(\(item\) => item\.running\)/,
  'the MySQL manager must include an exclusive start flight in its operation state'
)
assert.equal(
  (mysqlManageSource.match(/:disabled="versionRunning"/g) ?? []).length,
  5,
  'every MySQL lifecycle and database action must be natively disabled during a lifecycle operation'
)
assert.match(
  customerModuleSource,
  /startSingleFlight\(start: \(\) => Promise<boolean \| string>\)/,
  'exclusive custom modules must coalesce concurrent version starts'
)
assert.match(
  customerModuleSource,
  /return this\.module\?\.startSingleFlight\(\(\) => this\._startInternal\(\)\)/,
  'custom version starts must enter their module-level single-flight gate'
)
assert.match(
  customerModuleListSource,
  /:disabled="versionRunning"/,
  'custom service lifecycle buttons must be natively disabled during another version operation'
)
assert.match(
  customerModuleListSource,
  /if \(!module\?\.isOnlyRunOne \|\| !module\.isService\) \{\s*return false\s*\}/,
  'custom modules that allow concurrent versions must keep their concurrent lifecycle controls enabled'
)
assert.match(
  customerModuleListSource,
  /if \(versionRunning\.value\) \{\s*return\s*\}/,
  'the custom service action handler must reject clicks that bypass native disabled state'
)
assert.equal(
  (customerModuleListSource.match(/<yb-icon\b[^>]*@click\.stop="serviceDo/g) ?? []).length,
  0,
  'custom service lifecycle clicks must be handled by the disabled button, not its child icon'
)

const selected = { bin: 'C:/nginx/nginx.exe', path: 'C:/nginx', version: '1.28.0', num: 128 }
const server = reactive({ nginx: { current: { ...selected } } })
const store = {
  config: { server, setup: {} },
  serverCurrent: () => server.nginx,
  UPDATE_SERVER_CURRENT: ({ data }: { data: typeof selected }) => {
    server.nginx.current = data
  },
  saveConfig: async () => {}
}
const requests = new Map<number, (key: number, response: unknown) => void>()
const commands: string[] = []
const dependencies: Record<string, unknown> = {
  vue: { computed, reactive, watch },
  '@/store/app': { AppStore: () => store },
  '@/util/IPC': {
    send: (_channel: string, method: string) => {
      const key = commands.push(method)
      return {
        key,
        then: (callback: (key: number, response: unknown) => void) => requests.set(key, callback)
      }
    },
    off: (key: number) => requests.delete(key)
  },
  '@/core/Module/ModuleInstalledItem': {
    ModuleInstalledItem: class {
      constructor(item: object) {
        Object.assign(this, item)
      }
      async start() {}
      async stop() {}
      async setEnv() {}
    }
  },
  '@/util/InstalledVersionNote': {
    syncInstalledVersionNotes: async () => {},
    installedVersionNote: () => ''
  },
  './syncStaticInstalledFlags': { syncStaticInstalledFlags: () => {} }
}
const loaded = { exports: {} as { Module: typeof Module } }
const load = new Function(
  'module',
  'require',
  'window',
  transformSync(moduleSource, { loader: 'ts', format: 'cjs' }).code
)
load(loaded, (name: string) => dependencies[name] ?? {}, { Server: { DataDirectoryReady: true } })
const createModule = () => {
  const service = reactive(new loaded.exports.Module()) as unknown as Module
  service.typeFlag = 'nginx'
  return service
}
const reply = async (key: number, response: unknown) => {
  assert.ok(requests.has(key))
  requests.get(key)!(key, response)
  await new Promise<void>((resolve) => setImmediate(resolve))
}

const module = createModule()
let starts = 0
let completeStart: ((result: string | boolean) => void) | undefined
const first = module.startSingleFlight(
  () =>
    new Promise<string | boolean>((resolve) => {
      starts += 1
      completeStart = resolve
    })
)
const duplicate = module.startSingleFlight(async () => {
  starts += 1
  return true
})
assert.equal(starts, 1, 'an exclusive module must start only the first requested version')
assert.equal(
  module.starting,
  true,
  'the shared start state must remain set until the terminal result'
)
completeStart!(true)
assert.equal(await first, true)
assert.equal(await duplicate, true)
assert.equal(module.starting, false, 'the shared start state must clear after the terminal result')

assert.equal(await module.startSingleFlight(async () => true), true)
assert.equal(starts, 1, 'a completed start must release the single-flight gate for a later request')

const initialScan = module.fetchInstalled()
const duplicateScan = module.fetchInstalled()
assert.deepEqual(commands, ['fs'])
assert.equal(module.verifiedStartupVersion, undefined)
await reply(1, { isFile: true })
assert.deepEqual(commands, ['fs', 'allInstalledVersions'])
const startupVersion = module.verifiedStartupVersion!
assert.equal(startupVersion.bin, selected.bin)
assert.equal(module.installed[0], startupVersion)
assert.equal(module.installedFetched, false)
startupVersion.run = true
startupVersion.pid = '123'
await reply(2, { code: 200 })
assert.equal(module.fetchInstalleding, true)
await reply(2, { code: 0, data: { nginx: [{ ...selected, enable: true, run: false, pid: '' }] } })
assert.equal(await initialScan, true)
assert.equal(await duplicateScan, true)
assert.equal(module.installed[0], startupVersion)
assert.equal(module.installed[0].run, true)
assert.equal(module.installed[0].pid, '123')

const missing = createModule()
const fallbackScan = missing.fetchInstalled()
await reply(3, null)
assert.equal(missing.verifiedStartupVersion, undefined)
assert.equal(commands.at(-1), 'allInstalledVersions')
await reply(4, { code: 0, data: { nginx: [{ ...selected, enable: true }] } })
assert.equal(await fallbackScan, true)
assert.equal(missing.installedFetched, true)
assert.equal(missing.installed[0].bin, selected.bin)

const unlisted = createModule()
const backgroundScan = unlisted.fetchInstalled()
await reply(5, { isFile: true })
const running = unlisted.verifiedStartupVersion!
running.running = true
await reply(6, { code: 0, data: { nginx: [] } })
assert.equal(await backgroundScan, true)
assert.equal(unlisted.installed[0], running)
running.run = true
running.running = false
await nextTick()
assert.equal(unlisted.installed[0], running)
running.run = false
await nextTick()
assert.equal(unlisted.installed.length, 0)

const timedOut = createModule()
const timedOutScan = timedOut.fetchInstalled()
const checkKey = commands.length
await delay(1_550)
assert.equal(requests.has(checkKey), false)
assert.equal(timedOut.verifiedStartupVersion, undefined)
assert.equal(commands.at(-1), 'allInstalledVersions')
await reply(commands.length, { code: 1 })
await timedOutScan
assert.equal(timedOut.installedFetched, false)
const retry = timedOut.fetchInstalled()
await new Promise<void>((resolve) => setImmediate(resolve))
assert.equal(commands.at(-1), 'allInstalledVersions')
await reply(commands.length, { code: 0, data: { nginx: [{ ...selected, enable: true }] } })
assert.equal(await retry, true)
assert.equal(timedOut.installedFetched, true)
assert.equal(requests.size, 0)

console.log('module lifecycle single-flight contract test passed')
