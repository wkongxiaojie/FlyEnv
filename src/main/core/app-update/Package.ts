import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { Transform, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { compareVersions } from '@shared/compare-versions'
import type { AppUpdateProgress } from '@shared/AppUpdateProtocol'

export const UPDATE_REPOSITORY = 'wkongxiaojie/FlyEnv'

export interface UpdatePackage {
  version: string
  name: string
  url: string
  size: number
  sha512: string
}

export function updateTarget(platform: NodeJS.Platform, architecture: string, debian: boolean) {
  const arm = architecture === 'arm64'
  if (platform === 'darwin') {
    return {
      manifest: arm ? 'latest-mac-arm64.yml' : 'latest-mac.yml',
      name: (version: string) => `FlyEnv-${version}${arm ? '-arm64' : ''}.dmg`
    }
  }
  if (platform === 'linux') {
    const arch = arm ? 'arm64' : 'x64'
    return {
      manifest: arm ? 'latest-linux-arm64.yml' : 'latest-linux.yml',
      name: (version: string) => `FlyEnv-${version}-${arch}.${debian ? 'deb' : 'rpm'}`
    }
  }
  return { manifest: 'latest.yml', name: (version: string) => `FlyEnv-Setup-${version}.exe` }
}

export function selectUpdatePackage(
  manifest: unknown,
  currentVersion: string,
  target: ReturnType<typeof updateTarget>
): UpdatePackage | undefined {
  const { version, files } = (manifest ?? {}) as {
    version?: unknown
    files?: Array<{ url?: unknown; size?: unknown; sha512?: unknown }>
  }
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('Invalid update version')
  }
  if (compareVersions(version, currentVersion) <= 0) return undefined

  const name = target.name(version)
  const file = Array.isArray(files) && files.find((entry) => entry?.url === name)
  if (
    !file ||
    typeof file.size !== 'number' ||
    !Number.isSafeInteger(file.size) ||
    file.size <= 0 ||
    typeof file.sha512 !== 'string' ||
    !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)
  ) {
    throw new Error('The release manifest has no valid checksum and size for this installer')
  }
  return {
    version,
    name,
    url: `https://github.com/${UPDATE_REPOSITORY}/releases/download/v${version}/${name}`,
    size: file.size,
    sha512: file.sha512
  }
}

function checkIntegrity(pkg: UpdatePackage, size: number, digest: string) {
  if (size !== pkg.size || digest !== pkg.sha512) {
    throw new Error('The installer does not match the size or SHA-512 in the release manifest')
  }
}

export async function downloadPackage(
  input: Readable,
  path: string,
  pkg: UpdatePackage,
  report: (progress: AppUpdateProgress) => void
) {
  let received = 0
  let lastReported = 0
  const hash = createHash('sha512')
  const monitor = new Transform({
    transform(chunk: Buffer, _, callback) {
      received += chunk.length
      if (received > pkg.size) {
        callback(new Error('The download is larger than the installer declared in the release'))
        return
      }
      hash.update(chunk)
      const percent = Math.floor((received / pkg.size) * 100)
      if (percent > lastReported) {
        lastReported = percent
        report({ stage: 'downloading', percent })
      }
      callback(null, chunk)
    }
  })
  await pipeline(input, monitor, createWriteStream(path, { flags: 'wx', mode: 0o600 }))
  report({ stage: 'verifying' })
  checkIntegrity(pkg, received, hash.digest('base64'))
}

export async function verifyPackage(path: string, pkg: UpdatePackage) {
  let size = 0
  const hash = createHash('sha512')
  for await (const chunk of createReadStream(path)) {
    size += chunk.length
    hash.update(chunk)
  }
  checkIntegrity(pkg, size, hash.digest('base64'))
}
