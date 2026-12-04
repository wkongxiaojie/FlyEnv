import { computed, reactive, watch } from 'vue'
import type { AllAppModule, AppModuleEnum } from '@/core/type'
import type { CallbackFn, SoftInstalled } from '@shared/app'
import { AppStore } from '@/store/app'
import IPC from '@/util/IPC'
import { ModuleInstalledItem } from '@/core/Module/ModuleInstalledItem'
import { ModuleHomebrewItem } from '@/core/Module/ModuleHomebrewItem'
import { ModuleMacportsItem } from '@/core/Module/ModuleMacportsItem'
import { ModuleStaticItem } from '@/core/Module/ModuleStaticItem'
import { ModuleSdkmanItem } from '@/core/Module/ModuleSdkmanItem'
import { brewInfo, fetchVerion, portInfo, sdkmanInfo } from '@/util/Brew'
import { installedVersionNote, syncInstalledVersionNotes } from '@/util/InstalledVersionNote'
import { syncStaticInstalledFlags } from './syncStaticInstalledFlags'
import { ensureDataDirectoryReady } from '@/core/DataDirectoryStartup'

type ExtParamFn = (item: ModuleInstalledItem) => Promise<any>

const FETCH_INSTALLED_TIMEOUT_MS = 60_000
const STARTUP_VERSION_CHECK_TIMEOUT_MS = 1_500

export class Module {
  typeFlag: AllAppModule = 'dns'
  isService: boolean = true
  isOnlyRunOne: boolean = true

  installedFetched: boolean = false

  /** Exclusive service modules may start only one version at a time. */
  starting: boolean = false
  fetchInstalleding: boolean = false
  fetchEnving: boolean = false

  startExtParam?: ExtParamFn
  stopExtParam?: ExtParamFn

  installed: ModuleInstalledItem[] = []

  brew: ModuleHomebrewItem[] = []
  port: ModuleMacportsItem[] = []
  static: ModuleStaticItem[] = []
  sdkman: ModuleSdkmanItem[] = []

  staticDowing: ModuleStaticItem[] = []

  brewFetching: boolean = false
  portFetching: boolean = false
  staticFetching: boolean = false
  sdkmanFetching: boolean = false
  private startFlight?: Promise<string | boolean>

  startSingleFlight(start: () => Promise<string | boolean>): Promise<string | boolean> {
    if (!this.isOnlyRunOne) {
      return start()
    }
    if (this.startFlight) {
      return this.startFlight
    }
    this.starting = true
    const flight = start().finally(() => {
      if (this.startFlight === flight) {
        this.startFlight = undefined
        this.starting = false
      }
    })
    this.startFlight = flight
    return flight
  }

  onItemStart(item: ModuleInstalledItem): Promise<Module> {
    return new Promise((resolve) => {
      if (!this.isOnlyRunOne) {
        console.log('onItemStart exit: ', this.typeFlag)
        resolve(this)
        return
      }
      const appStore = AppStore()
      const current = appStore.serverCurrent(this.typeFlag)
      if (
        current?.current?.version !== item.version ||
        current?.current?.path !== item.path ||
        current?.current?.bin !== item.bin
      ) {
        appStore.UPDATE_SERVER_CURRENT({
          flag: this.typeFlag,
          data: JSON.parse(JSON.stringify(item))
        })
        appStore.saveConfig().catch()
      }
      Promise.all(this.installed.map((a) => a.stop()))
        .then(() => {
          resolve(this)
        })
        .catch(() => {
          resolve(this)
        })
    })
  }

  private _fetchInstalledResolves: CallbackFn[] = []
  private _fetchInstalledTimer?: ReturnType<typeof setTimeout>
  private startupVersionChecked = false
  private startupVersion?: ModuleInstalledItem
  private stopWatchingUnlistedVersion?: () => void

  get verifiedStartupVersion() {
    return this.startupVersion
  }

  private createInstalledItem(item: SoftInstalled): ModuleInstalledItem {
    const installedItem = reactive(new ModuleInstalledItem(item)) as unknown as ModuleInstalledItem
    installedItem.typeFlag = this.typeFlag
    installedItem.start = installedItem.start.bind(installedItem)
    installedItem.stop = installedItem.stop.bind(installedItem)
    installedItem.setEnv = installedItem.setEnv.bind(installedItem)
    installedItem._onStart = this.onItemStart
    return installedItem
  }

  private async restoreStartupVersion() {
    if (
      this.startupVersionChecked ||
      !this.isService ||
      !this.isOnlyRunOne ||
      this.installed.length
    ) {
      return
    }
    this.startupVersionChecked = true
    const appStore = AppStore()
    const current = appStore.config.server?.[this.typeFlag]?.current
    const { version, path, bin, num } = current ?? {}
    if (!version || !path || !bin || typeof num !== 'number' || current?.enable === false) return

    const fileExists = await new Promise<boolean>((resolve) => {
      const request = IPC.send('App-Node-FN', 'fs', 'stat', bin)
      const finish = (exists: boolean) => {
        clearTimeout(timer)
        IPC.off(request.key)
        resolve(exists)
      }
      const timer = setTimeout(() => finish(false), STARTUP_VERSION_CHECK_TIMEOUT_MS)
      request.then((_key: string, stat: { isFile: boolean } | null) => {
        finish(stat?.isFile === true)
      })
    })
    const selected = appStore.config.server?.[this.typeFlag]?.current
    if (
      !fileExists ||
      this.installedFetched ||
      this.installed.length ||
      selected?.version !== version ||
      selected.path !== path ||
      selected.bin !== bin ||
      selected.enable === false ||
      appStore.config.setup.excludeLocalVersion?.includes(`${this.typeFlag}-${version}`)
    ) {
      return
    }

    const startupVersion = this.createInstalledItem({
      ...selected,
      typeFlag: this.typeFlag,
      version,
      path,
      bin,
      num,
      enable: true,
      run: false,
      running: false,
      pid: undefined
    })
    this.startupVersion = startupVersion
    this.installed.push(startupVersion)
  }

  private reconcileStartupVersion(items: ModuleInstalledItem[]) {
    this.stopWatchingUnlistedVersion?.()
    this.stopWatchingUnlistedVersion = undefined
    const startupVersion = this.startupVersion
    if (!startupVersion) return
    if (items.includes(startupVersion) || (!startupVersion.run && !startupVersion.running)) {
      this.startupVersion = undefined
      return
    }

    // Keep the original item reachable until the service can be stopped.
    items.push(startupVersion)
    this.stopWatchingUnlistedVersion = watch(
      () => startupVersion.run || startupVersion.running,
      (active) => {
        if (active) return
        this.stopWatchingUnlistedVersion?.()
        this.stopWatchingUnlistedVersion = undefined
        this.startupVersion = undefined
        this.installed = this.installed.filter((item) => item !== startupVersion)
        syncStaticInstalledFlags(this.static, this.installed)
        this.resetCurrentVersion(true)
      }
    )
  }

  private _settleFetchInstalled(resolve: CallbackFn, fetched: boolean = true) {
    if (this._fetchInstalledTimer) {
      clearTimeout(this._fetchInstalledTimer)
      this._fetchInstalledTimer = undefined
    }
    this.installedFetched = fetched
    this.fetchInstalleding = false
    this._fetchInstalledResolves.forEach((f) => f(true))
    this._fetchInstalledResolves.splice(0)
    resolve(true)
  }

  resetCurrentVersion(autoSave: boolean = false) {
    if (this.typeFlag !== 'php' && this.installed.length > 0) {
      const appStore = AppStore()
      const server = appStore.serverCurrent(this.typeFlag)
      const currentVersion = server?.current?.version
      const currentPath = server?.current?.path
      const findCurrent =
        currentVersion &&
        currentPath &&
        this.installed.find(
          (d) => d.version && d.enable && d.version === currentVersion && d.path === currentPath
        )
      if (!findCurrent) {
        const find = this.installed.find((d) => d.version && d.enable)
        if (find) {
          appStore.UPDATE_SERVER_CURRENT({
            flag: this.typeFlag,
            data: JSON.parse(JSON.stringify(find))
          })
          if (autoSave) {
            appStore.saveConfig().catch()
          }
          return true
        }
      }
    }

    return false
  }

  async applyInstalledVersions(installed: SoftInstalled[]) {
    const appStore = AppStore()
    const setup = JSON.parse(JSON.stringify(appStore.config.setup))
    const excludeLocalVersion = setup?.excludeLocalVersion ?? []
    const installItems: ModuleInstalledItem[] = installed
      .filter((v) => {
        return (
          !v?.isLocal7Z ||
          (v?.isLocal7Z && !excludeLocalVersion.includes(`${this.typeFlag}-${v.version}`))
        )
      })
      .map((item) => {
        const find = this.installed.find((o) => o.path === item.path && o.version === item.version)
        if (find) {
          const copy: any = { ...item }
          delete copy?.run
          delete copy?.running
          if (find.run || find.running) {
            delete copy.pid
            delete copy.bin
          }
          Object.assign(find, copy)
          return find
        }

        return this.createInstalledItem(item)
      })

    this.reconcileStartupVersion(installItems)
    this.installed.splice(0)
    this.installed.push(...installItems)
    syncStaticInstalledFlags(this.static, this.installed)

    const needSaveConfig = this.resetCurrentVersion(false)
    try {
      await syncInstalledVersionNotes(this.typeFlag, this.installed)
      this.installed.forEach((item) => {
        item.note = installedVersionNote(item, this.typeFlag)
      })
    } catch (e) {
      console.error('syncInstalledVersionNotes error: ', e)
    }

    if (needSaveConfig) {
      appStore.saveConfig().catch()
    }
    this.installedFetched = true
    this.fetchInstalleding = false
  }

  fetchInstalled(retryDataDirectory = false): Promise<boolean> {
    if (!window.Server.DataDirectoryReady) {
      if (!retryDataDirectory) {
        return Promise.resolve(false)
      }
      return ensureDataDirectoryReady().then((ready) => {
        return ready ? this.fetchInstalled(retryDataDirectory) : false
      })
    }
    return new Promise((resolve) => {
      if (this.installedFetched) {
        this._fetchInstalledResolves.forEach((f) => f(true))
        this._fetchInstalledResolves.splice(0)
        resolve(true)
        return
      }
      if (this.fetchInstalleding) {
        this._fetchInstalledResolves.push(resolve)
        return
      }
      console.trace('fetchInstalled run: ', this.typeFlag)
      this.fetchInstalleding = true
      this.restoreStartupVersion()
        .catch((error) => console.error('Startup version check failed:', this.typeFlag, error))
        .then(() => this.scanInstalled(resolve))
        .catch((error) => {
          console.error('Installed version scan failed:', this.typeFlag, error)
          this._settleFetchInstalled(resolve, false)
        })
    })
  }

  private scanInstalled(resolve: CallbackFn) {
    const appStore = AppStore()
    const setup = JSON.parse(JSON.stringify(appStore.config.setup))
    const request = IPC.send('app-fork:version', 'allInstalledVersions', [this.typeFlag], setup)
    let settled = false
    this._fetchInstalledTimer = setTimeout(() => {
      if (settled) return
      settled = true
      IPC.off(request.key)
      console.error(
        `fetchInstalled timed out after ${FETCH_INSTALLED_TIMEOUT_MS}ms:`,
        this.typeFlag
      )
      this._settleFetchInstalled(resolve, false)
    }, FETCH_INSTALLED_TIMEOUT_MS)
    request.then(async (key: string, res: any) => {
      if (settled || res?.code === 200) return
      IPC.off(key)
      let fetched = false
      try {
        const versions: { [key in AppModuleEnum]: Array<SoftInstalled> } = res?.data ?? {}
        if (Object.prototype.hasOwnProperty.call(versions, this.typeFlag)) {
          await this.applyInstalledVersions(versions[this.typeFlag] ?? [])
          fetched = true
        }
      } catch (error) {
        console.error('fetchInstalled response error: ', error)
      } finally {
        if (!settled) {
          settled = true
          this._settleFetchInstalled(resolve, fetched)
        }
      }
    })
  }

  fetchBrew() {
    if (this.brewFetching) {
      return
    }
    this.brewFetching = true
    brewInfo(this.typeFlag)
      .then((res: any) => {
        const newItems: any[] = []
        for (const item of res) {
          const find = this.brew.find((d) => d.name === item.name && d.version === item.version)
          if (!find) {
            const obj = reactive(new ModuleHomebrewItem(item))
            obj.typeFlag = this.typeFlag
            obj.fetchCommand = obj.fetchCommand.bind(obj)
            obj.copyCommand = obj.copyCommand.bind(obj)
            obj.runCommand = obj.runCommand.bind(obj)
            newItems.push(obj)
          } else {
            Object.assign(find, item)
          }
        }
        if (newItems.length > 0) {
          this.brew.push(...newItems)
        }
        this.brewFetching = false
      })
      .catch(() => {
        this.brewFetching = false
      })
  }

  fetchPort() {
    if (this.portFetching) {
      return
    }
    this.portFetching = true
    portInfo(this.typeFlag)
      .then((res: any) => {
        const newItems: any[] = []
        for (const item of res) {
          const find = this.port.find((d) => d.name === item.name && d.version === item.version)
          if (!find) {
            const obj = reactive(new ModuleMacportsItem(item))
            obj.typeFlag = this.typeFlag
            obj.fetchCommand = obj.fetchCommand.bind(obj)
            obj.copyCommand = obj.copyCommand.bind(obj)
            obj.runCommand = obj.runCommand.bind(obj)
            newItems.push(obj)
          } else {
            Object.assign(find, item)
          }
        }
        if (newItems.length > 0) {
          this.port.push(...newItems)
        }
        this.portFetching = false
      })
      .catch(() => {
        this.portFetching = false
      })
  }

  fetchStatic() {
    if (this.staticFetching) {
      return
    }
    this.staticFetching = true
    fetchVerion(this.typeFlag)
      .then((res: any) => {
        console.log('fetchVerion res: ', res)
        const newItems: any[] = []
        for (const item of res) {
          const find = this.static.find(
            (d) => d.url === item.url && d.version === item.version && d.bin === item.bin
          )
          if (!find) {
            const findDowing = this.staticDowing.find(
              (d) => d.url === item.url && d.version === item.version && d.bin === item.bin
            )
            if (findDowing) {
              newItems.push(findDowing)
            } else {
              const obj = reactive(new ModuleStaticItem(item))
              obj.typeFlag = this.typeFlag
              obj.fetchCommand = obj.fetchCommand.bind(obj)
              obj.copyCommand = obj.copyCommand.bind(obj)
              obj.runCommand = obj.runCommand.bind(obj)
              newItems.push(obj)
            }
          } else {
            console.log('find: ', find, item)
            const downing = find?.downing ?? false
            Object.assign(find, item)
            find.downing = downing
          }
        }
        if (newItems.length > 0) {
          this.static.push(...newItems)
        }
        this.staticFetching = false
      })
      .catch(() => {
        this.staticFetching = false
      })
  }

  fetchSdkman() {
    if (this.sdkmanFetching) {
      return
    }
    this.sdkmanFetching = true
    sdkmanInfo(this.typeFlag)
      .then((res: any) => {
        const newItems: any[] = []
        for (const item of res) {
          const find = this.sdkman.find((d) => d.name === item.name && d.version === item.version)
          if (!find) {
            const obj = reactive(new ModuleSdkmanItem(item))
            obj.typeFlag = this.typeFlag
            newItems.push(obj)
          } else {
            Object.assign(find, item)
          }
        }
        if (newItems.length > 0) {
          this.sdkman.push(...newItems)
        }
        this.sdkmanFetching = false
      })
      .catch(() => {
        this.sdkmanFetching = false
      })
  }

  start(): Promise<string | boolean> {
    return new Promise((resolve) => {
      if (this.installed.length === 0) {
        resolve(true)
        return
      }
      console.log('start: ', this, this.typeFlag, this.isOnlyRunOne)
      if (!this.isOnlyRunOne) {
        Promise.all(this.installed.map((a) => a.start()))
          .then((arrs) => {
            const err = arrs.filter((a) => typeof a === 'string')
            if (err.length) {
              resolve(err.join('\n'))
            } else {
              resolve(true)
            }
          })
          .catch((e) => {
            resolve(e.toString())
          })
        return
      }
      const appStore = AppStore()
      const server = appStore.serverCurrent(this.typeFlag)
      let find = this.installed.find(
        (f) =>
          f.version === server?.current?.version &&
          f.path === server?.current?.path &&
          f.bin === server?.current?.bin
      )
      if (!find) {
        find = this.installed.find((d) => d.version && d.enable)
        if (find) {
          appStore.UPDATE_SERVER_CURRENT({
            flag: this.typeFlag,
            data: JSON.parse(JSON.stringify(find))
          })
          appStore.saveConfig().catch()
        }
      }
      find!
        .start()
        .then((res) => {
          resolve(res)
        })
        .catch((e) => {
          resolve(e.toString())
        })
    })
  }

  stop(): Promise<string | boolean> {
    return new Promise((resolve) => {
      if (!this.installed.length) {
        resolve(true)
        return
      }
      Promise.all(this.installed.map((a) => a.stop()))
        .then(() => {
          resolve(true)
        })
        .catch(() => {
          resolve(true)
        })
    })
  }

  watchShowHide() {
    const appStore = AppStore()
    const phpFpmShow = computed(() => {
      return appStore.config.setup.common.showItem?.['php-fpm'] !== false
    })
    const show = computed(() => {
      if (this.typeFlag === 'php') {
        return appStore.config.setup.common.showItem?.php !== false || phpFpmShow.value
      }
      return appStore.config.setup.common.showItem?.[this.typeFlag] !== false
    })

    watch(
      show,
      (v) => {
        console.log('watchShowHide show: ', v, this.typeFlag)
        if (v) {
          this.fetchInstalled().catch()
        } else {
          if (this.installed.length > 0) {
            this.stop().catch()
          }
        }
      },
      {
        immediate: true
      }
    )

    if (this.typeFlag === 'php') {
      watch(
        phpFpmShow,
        (v) => {
          if (!v && this.installed.length > 0) {
            this.stop().catch()
          }
        },
        {
          immediate: true
        }
      )
    }
  }
}
