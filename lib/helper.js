// Build and run the native pet window host (PetHost.exe).
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const BINARIES = ['Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll', 'WebView2Loader.dll']

const exists = async file => {
  try { await stat(file); return true } catch { return false }
}

function decode(buffer) {
  const text = buffer.toString('utf8')
  if (!text.includes('\uFFFD')) return text
  try { return new TextDecoder('gbk').decode(buffer) } catch { return text }
}

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    const err = []
    child.stdout.on('data', chunk => out.push(chunk))
    child.stderr.on('data', chunk => err.push(chunk))
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout: decode(Buffer.concat(out)).trim(), stderr: decode(Buffer.concat(err)).trim() }))
  })
}

/** Where the plugin keeps its runtime data. The folder keeps the historical name `desktop-pet`
 * so an upgrade from the old package does not lose settings, the window position or the user's
 * downloaded Live2D model. */
export function resolveDataDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'desktop-pet')
}

/**
 * Compile the bundled C# host on first use (or after its sources change) and
 * return the executable path. The build is content-addressed, so a host that
 * is already current costs one stat call.
 */
export async function ensureHelper(packageDir, dataDir) {
  if (process.platform !== 'win32') {
    throw new Error('The pet window needs Windows: it hosts the page in the Edge WebView2 runtime.')
  }
  const helperDir = path.join(packageDir, 'helper')
  const hash = createHash('sha256')
  for (const name of ['PetHost.cs', 'app.manifest', ...BINARIES]) hash.update(await readFile(path.join(helperDir, name)))
  const id = hash.digest('hex').slice(0, 16)
  const target = path.join(dataDir, 'helper', id)
  const executable = path.join(target, 'PetHost.exe')
  if (await exists(executable)) return executable

  const framework = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const csc = path.join(framework, 'csc.exe')
  if (!(await exists(csc))) {
    throw new Error(`C# compiler not found at ${csc}; the .NET Framework 4.x developer pack is required to build the pet window host.`)
  }

  const staging = path.join(dataDir, 'helper', `build-${process.pid}-${id}`)
  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })
  try {
    for (const name of BINARIES) await copyFile(path.join(helperDir, name), path.join(staging, name))
    const references = [
      path.join(framework, 'WPF', 'PresentationFramework.dll'),
      path.join(framework, 'WPF', 'PresentationCore.dll'),
      path.join(framework, 'WPF', 'WindowsBase.dll'),
      path.join(framework, 'System.Xaml.dll'),
      path.join(framework, 'System.Drawing.dll'),
      path.join(framework, 'System.Windows.Forms.dll'),
      path.join(framework, 'WPF', 'System.Speech.dll'),
      path.join(framework, 'System.Web.Extensions.dll'),
      path.join(framework, 'System.IO.Compression.dll'),
      path.join(framework, 'System.IO.Compression.FileSystem.dll'),
      ...BINARIES.slice(0, 2).map(name => path.join(staging, name)),
    ]
    const result = await run(csc, [
      '/nologo', '/target:winexe', '/platform:x64',
      `/win32manifest:${path.join(helperDir, 'app.manifest')}`,
      `/out:${path.join(staging, 'PetHost.exe')}`,
      ...references.map(reference => `/r:${reference}`),
      path.join(helperDir, 'PetHost.cs'),
    ], staging)
    if (result.code !== 0 || !(await exists(path.join(staging, 'PetHost.exe')))) {
      throw new Error(`Building the pet window host failed (exit ${result.code}): ${result.stdout || result.stderr || 'no output'}`)
    }
    try {
      await rename(staging, target)
    } catch (error) {
      // Another process finished the same build first; its output is identical.
      if (!(await exists(executable))) throw error
    }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
  return executable
}

/** Start the host process and speak its line protocol. */
export function startHelper({ executable, args, cwd, onEvent, onExit }) {
  const child = spawn(executable, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    buffer += chunk
    let index
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      const marker = line.indexOf('@pet ')
      if (marker < 0) continue
      try { onEvent(JSON.parse(line.slice(marker + 5))) } catch { /* not a protocol line */ }
    }
  })
  child.stderr.on('data', chunk => onEvent({ t: 'log', level: 'warn', m: String(chunk).trim() }))
  child.stdin.on('error', () => {})
  child.on('error', error => onEvent({ t: 'fatal', m: String(error && error.message || error) }))
  let killTimer
  const exited = new Promise(resolve => {
    child.once('close', (code, signal) => {
      clearTimeout(killTimer)
      resolve()
      onExit(code, signal)
    })
  })

  let stopped = false
  return {
    send(message) {
      if (stopped || !child.stdin.writable) return
      child.stdin.write(`${JSON.stringify(message)}\n`)
    },
    stop() {
      if (stopped) return exited
      stopped = true
      if (child.exitCode === null && child.signalCode === null) {
        try { child.stdin.write(`${JSON.stringify({ t: 'quit' })}\n`) } catch { /* already gone */ }
        killTimer = setTimeout(() => { try { child.kill() } catch { /* already gone */ } }, 2000)
        killTimer.unref?.()
      }
      return exited
    },
  }
}

/** Extract a zip archive with the host executable's utility mode. */
export async function runUnzip(executable, source, destination) {
  if (!executable) throw new Error('The pet window host is not built yet.')
  const result = await run(executable, ['--unzip', source, destination], path.dirname(executable))
  if (result.code !== 0) throw new Error(`Extracting the archive failed (exit ${result.code}): ${result.stderr || 'no output'}`)
}
