import { spawnSync } from 'node:child_process'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// Pass only over stdin. Never include the API key in process arguments.
function dpapi(bytes, protect) {
  const operation = protect ? 'Protect' : 'Unprotect'
  const code =
    'Add-Type -AssemblyName System.Security; $ErrorActionPreference="Stop"; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $out=[Security.Cryptography.ProtectedData]::' +
    operation +
    '($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($out))'
  const r = spawnSync(
    join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', code],
    { input: bytes.toString('base64'), windowsHide: true, timeout: 8000 }
  )
  if (r.status !== 0 || !r.stdout.length) throw Error('DPAPI unavailable')
  return Buffer.from(r.stdout.toString().trim(), 'base64')
}
function fileKey(dir, create) {
  const path = process.env.SHELLF_MASTER_FILE || join(dir, '.shellf-master')
  if (create && !process.env.SHELLF_MASTER_FILE) {
    try {
      writeFileSync(path, randomBytes(32), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
    }
  }
  const key = readFileSync(path)
  if (key.length !== 32) throw Error('Invalid master key')
  return key
}
export function protectKey(value, dir) {
  if (process.platform === 'win32') return dpapi(Buffer.from(value), true)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', fileKey(dir, true), iv)
  const enc = Buffer.concat([cipher.update(value), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), enc])
}
export function restoreKey(blob, dir) {
  const bytes = Buffer.from(blob)
  if (process.platform === 'win32') return dpapi(bytes, false).toString()
  const cipher = createDecipheriv('aes-256-gcm', fileKey(dir, false), bytes.subarray(0, 12))
  cipher.setAuthTag(bytes.subarray(12, 28))
  return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString()
}
