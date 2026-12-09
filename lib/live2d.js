// Live2D resources. Nothing from Live2D is shipped with the plugin: the Cubism
// Core runtime and the models are either picked from the user's disk or
// downloaded by the user from Live2D's official site after accepting the terms.
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Official Cubism Core for Web (Live2D's CDN). */
export const CORE_URL = 'https://cubism.live2d.com/sdk-web/core/05/live2dcubismcore.min.js'

/** Official sample models that Live2D lists as original characters (moc3). */
export const SAMPLES = [
  { key: 'wanko', label: 'Wanko', url: 'https://cubism.live2d.com/sample-data/bin/wanko/wanko_ja.zip' },
  { key: 'hiyori', label: 'Hiyori', url: 'https://cubism.live2d.com/sample-data/bin/hiyori/hiyori_en.zip' },
  { key: 'mao', label: 'Mao', url: 'https://cubism.live2d.com/sample-data/bin/mao/mao_en.zip' },
  { key: 'mark', label: 'Mark', url: 'https://cubism.live2d.com/sample-data/bin/mark/mark_en.zip' },
  { key: 'rice', label: 'Rice', url: 'https://cubism.live2d.com/sample-data/bin/rice/rice_en.zip' },
  { key: 'ren', label: 'Ren', url: 'https://cubism.live2d.com/sample-data/bin/ren/ren_en.zip' },
]

const isModel = name => name.toLowerCase().endsWith('.model3.json')
const isCore = name => {
  const lower = name.toLowerCase()
  return lower === 'live2dcubismcore.min.js' || lower === 'live2dcubismcore.js'
}

/** Breadth-first search for the first file matching `predicate`, at most `maxDepth` folders deep. */
async function findFile(root, predicate, maxDepth) {
  if (!root) return null
  let info
  try { info = await stat(root) } catch { return null }
  if (info.isFile()) return predicate(path.basename(root)) ? root : null
  const queue = [{ directory: root, depth: 0 }]
  while (queue.length > 0) {
    const { directory, depth } = queue.shift()
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isFile() && predicate(entry.name)) return path.join(directory, entry.name)
    }
    if (depth >= maxDepth) continue
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) queue.push({ directory: path.join(directory, entry.name), depth: depth + 1 })
    }
  }
  return null
}

const encodePath = relative => relative.split(path.sep).map(part => encodeURIComponent(part)).join('/')

export class Live2d {
  /**
   * @param dataDir - plugin data directory
   * @param io - `{ unzip(source, destination) }`
   */
  constructor(dataDir, io) {
    this.root = path.join(dataDir, 'live2d')
    this.io = io
    this.core = null
    this.model = null
    this.info = this.describe()
  }

  describe() {
    return {
      core: this.core !== null,
      coreUrl: this.core ? `/pet/live2d/core.js?v=${this.core.stamp}` : null,
      model: this.model !== null,
      modelUrl: this.model ? `/pet/live2d/model/${encodePath(this.model.relative)}?v=${this.model.stamp}` : null,
      modelName: this.model ? path.basename(this.model.file, '.model3.json') : '',
      notice: this.model !== null,
      samples: SAMPLES.map(({ key, label }) => ({ key, label })),
    }
  }

  coreFile() {
    return this.core ? this.core.file : null
  }

  modelDir() {
    return this.model ? this.model.directory : null
  }

  /** Re-resolve the configured paths after a settings change. */
  async refresh(snapshot) {
    const corePath = await findFile(snapshot.live2d.corePath, isCore, 3)
      ?? await findFile(path.join(this.root, 'core', 'live2dcubismcore.min.js'), isCore, 0)
    const localModel = await readFile(path.join(this.root, 'model-path.txt'), 'utf8').then(value => value.trim()).catch(() => '')
    const modelFile = await findFile(snapshot.live2d.modelPath || localModel, isModel, 4)
    const stampOf = async file => {
      if (!file) return null
      try { return Math.floor((await stat(file)).mtimeMs) } catch { return null }
    }
    const [coreStamp, modelStamp] = await Promise.all([stampOf(corePath), stampOf(modelFile)])
    this.core = corePath ? { file: corePath, stamp: coreStamp } : null
    this.model = modelFile
      ? { file: modelFile, directory: path.dirname(modelFile), relative: path.basename(modelFile), stamp: modelStamp }
      : null
    this.info = this.describe()
    return this.info
  }

  async download(url, file) {
    const response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) })
    if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}`)
    const buffer = Buffer.from(await response.arrayBuffer())
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, buffer)
  }

  /**
   * Run one settings-panel action.
   * @param io - `{ save(patch), requireAccepted() }`
   */
  async run(action, body, io) {
    switch (action) {
      case 'download-core': {
        io.requireAccepted()
        const file = path.join(this.root, 'core', 'live2dcubismcore.min.js')
        await this.download(CORE_URL, file)
        await io.save({ live2d: { corePath: file } })
        return { message: 'Cubism Core downloaded.' }
      }
      case 'download-model': {
        io.requireAccepted()
        const sample = SAMPLES.find(entry => entry.key === body.key) ?? SAMPLES[0]
        const directory = path.join(this.root, sample.key)
        const archive = path.join(this.root, `${sample.key}.zip`)
        await rm(directory, { recursive: true, force: true })
        await this.download(sample.url, archive)
        try { await this.io.unzip(archive, directory) } finally { await rm(archive, { force: true }).catch(() => {}) }
        const model = await findFile(directory, isModel, 4)
        if (!model) throw new Error('The downloaded archive contains no *.model3.json file')
        await io.save({ live2d: { modelPath: model } })
        return { message: `${sample.label} downloaded.` }
      }
      case 'use-model': {
        const model = await findFile(String(body.path ?? ''), isModel, 4)
        if (!model) throw new Error('No *.model3.json file found in that folder')
        await io.save({ live2d: { modelPath: model } })
        return { message: path.basename(model) }
      }
      case 'use-core': {
        const core = await findFile(String(body.path ?? ''), isCore, 3)
        if (!core) throw new Error('No live2dcubismcore.min.js found in that folder')
        await io.save({ live2d: { corePath: core } })
        return { message: path.basename(core) }
      }
      case 'clear': {
        await io.save({ live2d: { corePath: '', modelPath: '' } })
        return { message: 'Live2D cleared.' }
      }
      default:
        throw new Error(`Unknown Live2D action: ${action}`)
    }
  }
}
