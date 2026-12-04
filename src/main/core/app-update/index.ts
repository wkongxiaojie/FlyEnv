import { app, dialog, shell, type BrowserWindow } from 'electron'
import axios from 'axios'
import YAML from 'yamljs'
import { existsSync } from 'node:fs'
import { mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Readable } from 'node:stream'
import { I18nT } from '@lang/runtime'
import {
  AppUpdateCommands,
  type AppUpdateCommand,
  type AppUpdateProgress,
  type AppUpdateResult
} from '@shared/AppUpdateProtocol'
import { getAxiosProxy } from '../../../fork/util/Axios'
import {
  UPDATE_REPOSITORY,
  downloadPackage,
  selectUpdatePackage,
  updateTarget,
  verifyPackage,
  type UpdatePackage
} from './Package'
import { startInstallerAfterExit } from './Install'

class AppUpdate {
  private candidate?: UpdatePackage
  private downloaded?: { path: string; directory: string }
  private busy = false
  private installationScheduled = false

  async run(
    command: AppUpdateCommand,
    window: BrowserWindow,
    report: (progress: AppUpdateProgress) => void
  ): Promise<AppUpdateResult> {
    if (this.busy || this.installationScheduled) throw new Error('An update is already in progress')
    this.busy = true
    try {
      if (command === AppUpdateCommands.check) return await this.check()
      if (command === AppUpdateCommands.download) return await this.download(report)
      return await this.install(window)
    } finally {
      this.busy = false
    }
  }

  private async check(): Promise<AppUpdateResult> {
    if (this.downloaded) return { version: this.candidate?.version, ready: true }
    this.candidate = undefined
    const platform = process.platform
    const debian = platform === 'linux' && existsSync('/usr/bin/dpkg')
    const target = updateTarget(platform, process.arch, debian)
    const response = await axios.get<string>(
      `https://raw.githubusercontent.com/${UPDATE_REPOSITORY}/refs/heads/master/${target.manifest}`,
      {
        responseType: 'text',
        timeout: 15_000,
        maxContentLength: 256 * 1024,
        proxy: getAxiosProxy()
      }
    )
    this.candidate = selectUpdatePackage(YAML.parse(response.data), app.getVersion(), target)
    return { version: this.candidate?.version }
  }

  private async download(report: (progress: AppUpdateProgress) => void): Promise<AppUpdateResult> {
    const candidate = this.candidate
    if (!candidate) throw new Error('Check for a new update before downloading')
    if (this.downloaded) return { version: candidate.version, ready: true }
    const directory = await mkdtemp(join(app.getPath('temp'), 'flyenv-update-'))
    const partial = join(directory, 'installer.part')
    const path = join(directory, candidate.name)
    try {
      const response = await axios.get<Readable>(candidate.url, {
        responseType: 'stream',
        timeout: 30_000,
        maxRedirects: 5,
        beforeRedirect: (options) => {
          if (options.protocol !== 'https:') throw new Error('The update download must use HTTPS')
        },
        proxy: getAxiosProxy()
      })
      await downloadPackage(response.data, partial, candidate, report)
      await rename(partial, path)
      this.downloaded = { directory, path }
      return { version: candidate.version, ready: true }
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {})
      await rm(path, { force: true }).catch(() => {})
      await rmdir(directory).catch(() => {})
      throw error
    }
  }

  private async install(window: BrowserWindow): Promise<AppUpdateResult> {
    const candidate = this.candidate
    const downloaded = this.downloaded
    if (!candidate || !downloaded)
      throw new Error('Download and verify the update before installing')

    // This command is handled by the running FlyEnv instance.
    const { response } = await dialog.showMessageBox(window, {
      type: 'warning',
      title: I18nT('update.installUpdate'),
      message: I18nT('update.closeToInstall'),
      buttons: [I18nT('base.cancel'), I18nT('update.closeAndInstall')],
      defaultId: 1,
      cancelId: 0
    })
    if (response !== 1) return { cancelled: true }

    try {
      await verifyPackage(downloaded.path, candidate)
    } catch (error) {
      this.downloaded = undefined
      await rm(downloaded.path, { force: true }).catch(() => {})
      await rmdir(downloaded.directory).catch(() => {})
      throw error
    }

    try {
      await startInstallerAfterExit(downloaded.path)
    } catch (error) {
      shell.showItemInFolder(downloaded.path)
      throw error
    }
    this.installationScheduled = true
    setImmediate(() => app.quit())
    return {}
  }
}

export default new AppUpdate()
