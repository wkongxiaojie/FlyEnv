import { spawn } from 'node:child_process'
import { encodePowerShellCommand } from '@shared/PowerShellCommand'
import EnvSync from '@shared/EnvSync'

export function installerCommand(platform: NodeJS.Platform, parentPid: number, path: string) {
  if (platform === 'win32') {
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$flyenv = Get-Process -Id ([int]$env:FLYENV_UPDATE_PARENT_PID) -ErrorAction SilentlyContinue',
      'if ($flyenv -and -not $flyenv.WaitForExit(300000)) { exit 1 }',
      'Start-Process -FilePath $env:FLYENV_UPDATE_INSTALLER'
    ].join('\n')
    return {
      command: EnvSync.PowerShellPath || 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(script)],
      env: {
        FLYENV_UPDATE_PARENT_PID: String(parentPid),
        FLYENV_UPDATE_INSTALLER: path
      }
    }
  }

  return {
    command: '/bin/sh',
    args: [
      '-c',
      [
        'attempts=300',
        'while kill -0 "$1" 2>/dev/null; do',
        '  [ "$attempts" -gt 0 ] || exit 1',
        '  attempts=$((attempts-1))',
        '  sleep 1',
        'done',
        'exec "$2" "$3"'
      ].join('\n'),
      'flyenv-update',
      String(parentPid),
      platform === 'darwin' ? '/usr/bin/open' : 'xdg-open',
      path
    ]
  }
}

export function startInstallerAfterExit(path: string) {
  const { command, args, env } = installerCommand(process.platform, process.pid, path)
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ...env }
    })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
