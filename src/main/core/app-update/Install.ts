import { execFile, spawn } from 'node:child_process'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { encodePowerShellCommand } from '@shared/PowerShellCommand'
import EnvSync from '@shared/EnvSync'

const execFileAsync = promisify(execFile)
const pollIntervalMs = 100
const readyAttempts = 150

export function installerCommand(platform: NodeJS.Platform, parentPid: number, path: string) {
  if (platform === 'win32') {
    const script = [
      '$ErrorActionPreference = "Stop"',
      '$installer = $env:FLYENV_UPDATE_INSTALLER',
      '$directory = Split-Path -LiteralPath $installer',
      '$handoff = $env:FLYENV_UPDATE_HANDOFF',
      '$confirmed = Join-Path $handoff "confirmed"',
      '$ready = $false',
      'try {',
      '  if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) { throw "Installer file not found" }',
      '  $flyenv = Get-Process -Id ([int]$env:FLYENV_UPDATE_PARENT_PID)',
      '  [void]$flyenv.Handle',
      '  [IO.File]::WriteAllText((Join-Path $handoff "ready"), "")',
      `  for ($attempt = 0; $attempt -lt ${readyAttempts}; $attempt++) {`,
      '    if (Test-Path -LiteralPath $confirmed) { $ready = $true; break }',
      '    if (-not (Test-Path -LiteralPath $handoff)) { exit 1 }',
      `    Start-Sleep -Milliseconds ${pollIntervalMs}`,
      '  }',
      '  if (-not $ready) { exit 1 }',
      '  if (-not $flyenv.WaitForExit(300000)) { throw "FlyEnv did not exit within five minutes" }',
      '  Start-Process -FilePath $installer -WorkingDirectory $directory',
      '} catch {',
      '  $_.ToString() | Set-Content -LiteralPath (Join-Path $directory "install-launch-error.txt") -ErrorAction SilentlyContinue',
      '  if ($ready) {',
      '    Start-Process -FilePath (Join-Path $env:SystemRoot "explorer.exe") -ArgumentList (\'/select,"\' + $installer + \'"\') -ErrorAction SilentlyContinue',
      '  } elseif (Test-Path -LiteralPath $handoff) {',
      '    [IO.File]::WriteAllText((Join-Path $handoff "failed"), "")',
      '  }',
      '  exit 1',
      '} finally {',
      '  if ($ready) {',
      '    Remove-Item -LiteralPath $confirmed, (Join-Path $handoff "ready") -ErrorAction SilentlyContinue',
      '    [IO.Directory]::Delete($handoff)',
      '  }',
      '}'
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

async function startWindowsInstallerAfterExit(path: string) {
  const handoff = await mkdtemp(join(dirname(path), '.handoff-'))
  const { command, args, env } = installerCommand('win32', process.pid, path)
  const script = [
    '$ErrorActionPreference = "Stop"',
    // Start a hidden PowerShell outside Node's child-process lifetime.
    `Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList "${args.join(' ')}" -WindowStyle Hidden`
  ].join('\n')
  try {
    await execFileAsync(
      command,
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(script)],
      {
        windowsHide: true,
        timeout: readyAttempts * pollIntervalMs,
        env: { ...process.env, ...env, FLYENV_UPDATE_HANDOFF: handoff }
      }
    )
    for (let attempt = 0; attempt < readyAttempts; attempt += 1) {
      if (
        await access(join(handoff, 'failed')).then(
          () => true,
          () => false
        )
      ) {
        throw new Error('The Windows update launcher could not prepare the installer')
      }
      if (
        await access(join(handoff, 'ready')).then(
          () => true,
          () => false
        )
      ) {
        await writeFile(join(handoff, 'confirmed'), '')
        return
      }
      await delay(pollIntervalMs)
    }
    throw new Error('The Windows update launcher did not respond')
  } catch (error) {
    await rm(handoff, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

export function startInstallerAfterExit(path: string) {
  if (process.platform === 'win32') return startWindowsInstallerAfterExit(path)
  const { command, args } = installerCommand(process.platform, process.pid, path)
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore' })
    child.once('error', reject)
    child.once('spawn', () => {
      child.unref()
      resolve()
    })
  })
}
