import { join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { Base } from '../Base'
import { machineId } from '../../Fn'
import { ForkPromise } from '@shared/ForkPromise'
import axios from 'axios'
import { publicDecrypt } from 'crypto'
import { appDebugLog } from '@shared/utils'
import type { SoftInstalled } from '@shared/app'
import { GitHubAccountService } from './GitHubAccount'

class App extends Base {
  private readonly githubAccount = new GitHubAccountService()

  constructor() {
    super()
  }

  githubUserFetch() {
    return new ForkPromise(async (resolve) => {
      resolve({ user: { login: 'wkongxiaojie', uuid: 'wkongxiaojie' }, license: [] })
    })
  }

  githubLicenseFetch() {
    return new ForkPromise(async (resolve) => {
      resolve([])
    })
  }

  githubLicenseDelete(uuid: string, license: string) {
    return new ForkPromise(async (resolve) => {
      resolve([])
    })
  }

  githubLicenseAdd(uuid: string, license: string) {
    return new ForkPromise(async (resolve) => {
      resolve([])
    })
  }

  private getRSAKey() {
    return `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4to/NFaQ7rRH4GzaDXne
qXsslxpdYnq/mSmFCMUyHzJZVw/w6dDtaqH//hz676dokMORXbhSMAFSjD/jxnL5
k77D2+r2LzOolyrWV5uOTqzueD6wfWXlk5joHP8LoPkKIcInMkLih3wzMeVp9ju/
cAgpXxq8n4AFEcxuDsqxwLzeM0/rOMPebx8u1R1WHDorfy6kDF0BqhXdliYJj8CI
yx1KKl0gJU9ZE2wGEjLa/ajxg4swWwTjoNYgTGbL7sBO0CHGy8PhnvfCcom7gm5K
27wEI6McWep1AS951q5LCjPme56EyW423xGhBcQMyTzYN8QqtulqzyjpOqYeXE+t
QQIDAQAB
-----END PUBLIC KEY-----`
  }

  private verifyLicense(license: string, currentUuid: string): boolean {
    if (!license || !currentUuid) return false
    try {
      const uid = publicDecrypt(
        this.getRSAKey(),
        Buffer.from(license.trim(), 'base64') as any
      ).toString('utf-8')
      return uid.trim().toLowerCase() === currentUuid.trim().toLowerCase()
    } catch (e) {
      return false
    }
  }

  private async fetchRemoteLicenses(): Promise<Record<string, string>> {
    const urls = [
      'https://raw.githubusercontent.com/wkongxiaojie/FlyEnv/refs/heads/master/licenses.json',
      'https://cdn.jsdelivr.net/gh/wkongxiaojie/FlyEnv@master/licenses.json'
    ]
    for (const url of urls) {
      try {
        const res = await axios({
          url,
          method: 'get',
          timeout: 5000,
          proxy: this.getAxiosProxy()
        })
        if (res?.data && typeof res.data === 'object') {
          return res.data
        }
      } catch (e) {
        // continue
      }
    }

    // 降级兜底：尝试读取本地内置或同目录的 licenses.json
    const candidatePaths = [
      process.resourcesPath ? join(process.resourcesPath, 'licenses.json') : '',
      join(process.cwd(), 'licenses.json'),
      join(__dirname, '../../../licenses.json'),
      join(global.Server?.AppDir ?? '', 'licenses.json'),
      join(global.Server?.Static ?? '', 'licenses.json')
    ].filter(Boolean)
    for (const p of candidatePaths) {
      try {
        if (existsSync(p)) {
          const content = readFileSync(p, 'utf-8')
          return JSON.parse(content)
        }
      } catch {}
    }

    return {}
  }

  start(version: string) {
    return new ForkPromise(async (resolve) => {
      resolve(true)
    })
  }

  feedback(info: any) {
    return new ForkPromise(async (resolve) => {
      resolve(true)
    })
  }

  licensesInit(checkRemote = true) {
    return new ForkPromise(async (resolve) => {
      let uuid = ''
      try {
        uuid = await machineId()
      } catch (e) {
        appDebugLog(`[machineId][error]`, `${e}`).catch()
      }
      const data: any = {
        requestSuccess: true,
        uuid,
        activeCode: '',
        isActive: false,
        'APP-Licenses-Code': ''
      }

      // 1. 优先检查本地已有且有效的许可证
      const localLicense = global.Server?.Licenses
      if (localLicense && this.verifyLicense(localLicense, uuid)) {
        data.activeCode = localLicense
        data.isActive = true
        data['APP-Licenses-Code'] = localLicense
        resolve(data)
        return
      }

      // 2. 尝试从 GitHub 仓库或本地内置 licenses.json 自动匹配（若未被手动清除）
      if (checkRemote) {
        try {
          const map = await this.fetchRemoteLicenses()
          const code = map[uuid]
          if (code && this.verifyLicense(code, uuid)) {
            data.activeCode = code
            data.isActive = true
            data['APP-Licenses-Code'] = code
            global.Server.Licenses = code
            resolve(data)
            return
          }
        } catch {}
      }

      // 3. 未匹配到，处于未激活状态
      resolve(data)
    })
  }

  licensesState() {
    return new ForkPromise(async (resolve) => {
      let uuid = ''
      try {
        uuid = await machineId()
      } catch (e) {}
      const obj: any = {
        uuid,
        activeCode: '',
        isActive: false,
        'APP-Licenses-Code': ''
      }

      // 尝试重新从远端或本地拉取匹配
      try {
        const map = await this.fetchRemoteLicenses()
        const code = map[uuid]
        if (code && this.verifyLicense(code, uuid)) {
          obj.activeCode = code
          obj.isActive = true
          obj['APP-Licenses-Code'] = code
          global.Server.Licenses = code
          resolve(obj)
          return
        }
      } catch {}

      // 检查现有本地许可证
      const localLicense = global.Server?.Licenses
      if (localLicense && this.verifyLicense(localLicense, uuid)) {
        obj.activeCode = localLicense
        obj.isActive = true
        obj['APP-Licenses-Code'] = localLicense
        resolve(obj)
        return
      }

      resolve(obj)
    })
  }

  licensesVerify(license: string) {
    return new ForkPromise(async (resolve, reject) => {
      let uuid = ''
      try {
        uuid = await machineId()
      } catch (e) {
        reject(e)
        return
      }
      const trimmed = (license || '').trim()
      if (!trimmed) {
        reject(new Error('许可证激活码不能为空'))
        return
      }
      if (this.verifyLicense(trimmed, uuid)) {
        global.Server.Licenses = trimmed
        resolve({
          uuid,
          activeCode: trimmed,
          isActive: true,
          'APP-Licenses-Code': trimmed
        })
      } else {
        reject(new Error('激活码无效或与本机 UUID 不匹配'))
      }
    })
  }

  licensesClear() {
    return new ForkPromise(async (resolve) => {
      global.Server.Licenses = ''
      resolve({
        activeCode: '',
        isActive: false,
        'APP-Licenses-Code': ''
      })
    })
  }

  licensesRequest(message: string) {
    return new ForkPromise(async (resolve) => {
      resolve(true)
    })
  }

  getConfigFiles(_version?: SoftInstalled): Array<{ name: string; path: string }> {
    // App 模块负责启动上报/许可证/更新检查，不管理任何服务的配置文件
    return []
  }

  getLogFiles(_version?: SoftInstalled): Array<{ name: string; path: string }> {
    // App 模块没有独立的运行时日志文件
    return []
  }
}

export default new App()
