import IPC from '@/util/IPC'
import { reactiveBind } from '@/util/Index'
import {
  AppUpdateCommands,
  type AppUpdateCommand,
  type AppUpdateProgress,
  type AppUpdateReply,
  type AppUpdateResult
} from '@shared/AppUpdateProtocol'

type Phase =
  | 'idle'
  | 'checking'
  | 'current'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'confirming'
  | 'closing'

class AppUpdateController {
  visible = false
  phase: Phase = 'idle'
  version = ''
  percent = 0
  error = ''

  private request(command: AppUpdateCommand, progress?: (value: AppUpdateProgress) => void) {
    return new Promise<AppUpdateResult>((resolve, reject) => {
      IPC.send(command).then((key: string, response: AppUpdateReply) => {
        if (response.code === 200) {
          progress?.(response.data)
          return
        }
        IPC.off(key)
        if (response.code === 0) resolve(response.data)
        else reject(new Error(response.msg))
      })
    })
  }

  async check(automatic = false) {
    if (!automatic) this.visible = true
    if (this.phase !== 'idle' && this.phase !== 'current') return
    this.phase = 'checking'
    this.error = ''
    try {
      const result = await this.request(AppUpdateCommands.check)
      this.version = result.version ?? ''
      this.phase = result.ready ? 'ready' : this.version ? 'available' : 'current'
      if (automatic && this.version) this.visible = true
    } catch (error) {
      this.phase = 'idle'
      this.error = (error as Error).message
    }
  }

  async download() {
    if (this.phase !== 'available') return
    this.phase = 'downloading'
    this.error = ''
    this.percent = 0
    try {
      await this.request(AppUpdateCommands.download, (progress) => {
        this.phase = progress.stage
        if (progress.stage === 'downloading') this.percent = progress.percent
      })
      this.phase = 'ready'
    } catch (error) {
      this.phase = 'available'
      this.error = (error as Error).message
    }
  }

  async install() {
    if (this.phase !== 'ready') return
    this.phase = 'confirming'
    this.error = ''
    try {
      const result = await this.request(AppUpdateCommands.install)
      this.phase = result.cancelled ? 'ready' : 'closing'
    } catch (error) {
      this.phase = 'available'
      this.error = (error as Error).message
    }
  }
}

export const AppUpdate = reactiveBind(new AppUpdateController())
