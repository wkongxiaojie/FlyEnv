export const AppUpdateCommands = {
  check: 'app-update:check',
  download: 'app-update:download',
  install: 'app-update:install'
} as const

export type AppUpdateCommand = (typeof AppUpdateCommands)[keyof typeof AppUpdateCommands]

export type AppUpdateProgress = { stage: 'downloading'; percent: number } | { stage: 'verifying' }

export type AppUpdateResult = { version?: string; ready?: boolean; cancelled?: boolean }

export type AppUpdateReply =
  | { code: 200; data: AppUpdateProgress }
  | { code: 0; data: AppUpdateResult }
  | { code: 1; msg: string }
