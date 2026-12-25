// Load, validate and normalize pluggable Live2D sidecar profiles (`*.pet.json` / `pet-profile.json`).
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { DEFAULT_PHYSICS, isSafeKey, normalizeActionId, supportedActionIds } from '../assets/pet-actions.js'

const isSafeRelativeDir = value => {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || path.isAbsolute(trimmed)) return false
  const parts = trimmed.split(/[\\/]+/)
  return parts.every(part => part.length > 0 && part !== '.' && part !== '..')
}

const isSafeFileName = value => {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  return trimmed.length > 0 && !trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('..')
}

function sanitizeParams(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!isSafeKey(key)) continue
    const num = Number(value)
    if (Number.isFinite(num)) out[key] = num
  }
  return out
}

function normalizeMotions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const dir = isSafeRelativeDir(src.dir) ? src.dir.trim().replace(/\\/g, '/') : 'Animation'
  const idle = Array.isArray(src.idle)
    ? src.idle.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim())
    : ['idle.motion3.json']
  const reactions = []
  const rawReactions = Array.isArray(src.tap?.reactions) ? src.tap.reactions : []
  for (const entry of rawReactions) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const opening = typeof entry.opening === 'string' ? entry.opening.trim() : ''
    const closing = typeof entry.closing === 'string' ? entry.closing.trim() : ''
    if (!id || !isSafeFileName(opening) || !isSafeFileName(closing)) continue
    const hold = Number(entry.hold)
    const accents = []
    if (Array.isArray(entry.accents)) {
      for (const accent of entry.accents) {
        if (!accent || typeof accent !== 'object') continue
        const param = typeof accent.param === 'string' ? accent.param.trim() : ''
        const value = Number(accent.value)
        const start = Number(accent.start)
        if (!isSafeKey(param) || !Number.isFinite(value)) continue
        accents.push({
          param,
          value,
          start: Number.isFinite(start) && start >= 0 ? start : 0.1,
          peakRatio: Number.isFinite(Number(accent.peakRatio)) && Number(accent.peakRatio) > 0 && Number(accent.peakRatio) <= 1 ? Number(accent.peakRatio) : 1,
        })
      }
    }
    reactions.push({
      id,
      opening,
      closing,
      hold: Number.isFinite(hold) && hold >= 0 ? hold : 0.65,
      accents,
    })
  }
  return { dir, idle, tap: { reactions } }
}

function normalizeActions(raw) {
  const out = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out
  for (const [key, entry] of Object.entries(raw)) {
    if (!isSafeKey(key) || !entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const id = normalizeActionId(key)
    if (!id) continue
    const normalized = {}
    const params = sanitizeParams(entry.params)
    if (params) normalized.params = params
    if (typeof entry.expression === 'string' && entry.expression.trim()) {
      const expr = entry.expression.trim().replace(/\\/g, '/')
      if (!path.isAbsolute(expr) && !expr.split('/').includes('..')) normalized.expression = expr
    }
    if (typeof entry.motion === 'string' && entry.motion.trim()) {
      const motion = entry.motion.trim().replace(/\\/g, '/')
      if (!path.isAbsolute(motion) && !motion.split('/').includes('..')) normalized.motion = motion
    }
    if (Array.isArray(entry.clips) && entry.clips.length >= 2) {
      const opening = String(entry.clips[0] ?? '').trim()
      const closing = String(entry.clips[1] ?? '').trim()
      if (opening && closing) normalized.clips = [opening, closing]
    }
    if (typeof entry.slot === 'string' && entry.slot.trim()) normalized.slot = entry.slot.trim()
    if (Number.isFinite(Number(entry.hold)) && Number(entry.hold) > 0) normalized.hold = Number(entry.hold)
    if (typeof entry.fallback === 'string' && entry.fallback.trim()) {
      const fb = normalizeActionId(entry.fallback)
      if (fb) normalized.fallback = fb
    }
    out[id] = normalized
  }
  return out
}

function normalizePoses(raw) {
  const out = {}
  const listening = raw && typeof raw === 'object' ? raw.listening : null
  if (listening && typeof listening === 'object' && !Array.isArray(listening)) {
    const pose = {}
    const params = sanitizeParams(listening.params)
    if (params) pose.params = params
    if (typeof listening.leanParam === 'string' && isSafeKey(listening.leanParam.trim())) {
      pose.leanParam = listening.leanParam.trim()
      pose.leanSign = Number(listening.leanSign) >= 0 ? 1 : -1
    }
    if (typeof listening.expression === 'string' && listening.expression.trim()) {
      const expr = listening.expression.trim().replace(/\\/g, '/')
      if (!path.isAbsolute(expr) && !expr.split('/').includes('..')) pose.expression = expr
    }
    out.listening = pose
  }
  return out
}

function normalizeToggles(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (!isSafeKey(id) || seen.has(id)) continue
    seen.add(id)
    const label = typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : id
    const labelEn = typeof entry.labelEn === 'string' && entry.labelEn.trim() ? entry.labelEn.trim() : label
    const note = typeof entry.note === 'string' ? entry.note.trim() : ''
    const noteEn = typeof entry.noteEn === 'string' ? entry.noteEn.trim() : note
    if (entry.type === 'enum' && Array.isArray(entry.options) && entry.options.length > 0) {
      const options = []
      for (const opt of entry.options) {
        if (!opt || typeof opt !== 'object') continue
        const value = typeof opt.value === 'string' ? opt.value.trim() : ''
        if (!value) continue
        options.push({
          value,
          label: typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim() : value,
          labelEn: typeof opt.labelEn === 'string' && opt.labelEn.trim() ? opt.labelEn.trim() : (typeof opt.label === 'string' && opt.label.trim() ? opt.label.trim() : value),
          params: sanitizeParams(opt.params) ?? {},
        })
      }
      if (!options.length) continue
      const def = options.some(o => o.value === entry.default) ? entry.default : options[0].value
      out.push({ id, label, labelEn, note, noteEn, type: 'enum', default: def, options })
    } else {
      const on = sanitizeParams(entry.on) ?? {}
      const off = sanitizeParams(entry.off)
      const toggle = { id, label, labelEn, note, noteEn, type: 'boolean', default: entry.default === true, on }
      if (off) toggle.off = off
      out.push(toggle)
    }
  }
  return out
}

function normalizePhysics(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const idleSway = Array.isArray(src.idleSway)
    ? src.idleSway
      .filter(entry => entry && typeof entry === 'object' && isSafeKey(String(entry.id ?? '').trim()))
      .map(entry => ({
        id: String(entry.id).trim(),
        period: Number.isFinite(Number(entry.period)) && Number(entry.period) > 0 ? Number(entry.period) : 10,
        amplitude: Number.isFinite(Number(entry.amplitude)) ? Number(entry.amplitude) : 0.3,
        phase: Number.isFinite(Number(entry.phase)) ? Number(entry.phase) : 0,
      }))
    : DEFAULT_PHYSICS.idleSway.map(entry => ({ ...entry }))
  const gaze = src.gaze && typeof src.gaze === 'object' ? src.gaze : {}
  return {
    dragRoll: typeof src.dragRoll === 'string' && isSafeKey(src.dragRoll.trim()) ? src.dragRoll.trim() : DEFAULT_PHYSICS.dragRoll,
    dragLean: typeof src.dragLean === 'string' && isSafeKey(src.dragLean.trim()) ? src.dragLean.trim() : DEFAULT_PHYSICS.dragLean,
    idleSway,
    gaze: {
      headX: typeof gaze.headX === 'string' && isSafeKey(gaze.headX.trim()) ? gaze.headX.trim() : DEFAULT_PHYSICS.gaze.headX,
      headY: typeof gaze.headY === 'string' && isSafeKey(gaze.headY.trim()) ? gaze.headY.trim() : DEFAULT_PHYSICS.gaze.headY,
      eyeX: typeof gaze.eyeX === 'string' && isSafeKey(gaze.eyeX.trim()) ? gaze.eyeX.trim() : DEFAULT_PHYSICS.gaze.eyeX,
      eyeY: typeof gaze.eyeY === 'string' && isSafeKey(gaze.eyeY.trim()) ? gaze.eyeY.trim() : DEFAULT_PHYSICS.gaze.eyeY,
    },
    mouth: typeof src.mouth === 'string' && isSafeKey(src.mouth.trim()) ? src.mouth.trim() : DEFAULT_PHYSICS.mouth,
    breath: typeof src.breath === 'string' && isSafeKey(src.breath.trim()) ? src.breath.trim() : DEFAULT_PHYSICS.breath,
  }
}

/** Normalize a raw profile object (from JSON or generic fallback) into a safe runtime shape. */
export function normalizeProfile(raw, { file = null, stamp = 0, source = 'builtin', modelName = '' } = {}) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const id = typeof src.id === 'string' && src.id.trim() ? src.id.trim() : (modelName || 'generic')
  const name = typeof src.name === 'string' && src.name.trim() ? src.name.trim() : id
  const normalized = {
    version: 1,
    id,
    name,
    source,
    file,
    stamp: Number.isFinite(Number(stamp)) ? Number(stamp) : 0,
    motions: normalizeMotions(src.motions),
    actions: normalizeActions(src.actions),
    poses: normalizePoses(src.poses),
    toggles: normalizeToggles(src.toggles),
    physics: normalizePhysics(src.physics),
    layout: {
      scale: Number.isFinite(Number(src.layout?.scale)) && Number(src.layout.scale) > 0 ? Number(src.layout.scale) : 1,
      offsetY: Number.isFinite(Number(src.layout?.offsetY)) ? Number(src.layout.offsetY) : 0,
    },
    reset: {
      restorePartOpacities: src.reset?.restorePartOpacities !== false,
    },
    builtinFallback: src.builtinFallback !== false,
  }
  normalized.supportedActions = supportedActionIds(normalized)
  return normalized
}

export function genericProfile(modelName = '') {
  return normalizeProfile({ id: 'generic', name: modelName || 'Generic Live2D' }, { source: 'generic', modelName })
}

async function tryReadJson(file) {
  try {
    const info = await stat(file)
    if (!info.isFile()) return null
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return { raw, file, stamp: Math.floor(info.mtimeMs) }
  } catch {
    return null
  }
}

async function findMatchingProfile(directory, modelName) {
  if (!directory || !modelName) return null
  const direct = await tryReadJson(path.join(directory, `${modelName}.pet.json`))
  if (direct) return direct
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => [])
  const lower = modelName.toLowerCase()
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.json')) continue
    const loaded = await tryReadJson(path.join(directory, entry.name))
    if (!loaded?.raw || typeof loaded.raw !== 'object') continue
    const names = Array.isArray(loaded.raw.match?.modelNames) ? loaded.raw.match.modelNames : []
    if (names.some(name => String(name ?? '').trim().toLowerCase() === lower)) return loaded
    if (String(loaded.raw.id ?? '').trim().toLowerCase() === lower) return loaded
  }
  return null
}

/**
 * Resolve the effective Live2D profile for `modelFile`:
 *   1. Explicit `profilePath` override (file or folder containing `*.pet.json` / `pet-profile.json`)
 *   2. Sidecar next to the model: `<modelName>.pet.json` or `pet-profile.json`
 *   3. User profiles folder: `<dataDir>/live2d/profiles/`
 *   4. Built-in profiles folder: `assets/profiles/`
 *   5. Built-in generic fallback
 */
export async function resolveProfile({ modelFile, dataDir, profilePath, builtinDir } = {}) {
  const modelName = modelFile ? path.basename(modelFile, '.model3.json') : ''
  const modelDir = modelFile ? path.dirname(modelFile) : ''

  // 1. Explicit override
  if (profilePath) {
    const candidate = String(profilePath).trim()
    let loaded = await tryReadJson(candidate)
    if (!loaded) loaded = await tryReadJson(path.join(candidate, `${modelName}.pet.json`))
    if (!loaded) loaded = await tryReadJson(path.join(candidate, 'pet-profile.json'))
    if (loaded) return normalizeProfile(loaded.raw, { file: loaded.file, stamp: loaded.stamp, source: 'override', modelName })
  }

  // 2. Sidecar in model directory
  if (modelDir) {
    const sidecar = (modelName ? await tryReadJson(path.join(modelDir, `${modelName}.pet.json`)) : null)
      ?? await tryReadJson(path.join(modelDir, 'pet-profile.json'))
    if (sidecar) return normalizeProfile(sidecar.raw, { file: sidecar.file, stamp: sidecar.stamp, source: 'sidecar', modelName })
  }

  // 3. User profiles directory
  if (dataDir && modelName) {
    const userDir = path.join(dataDir, 'live2d', 'profiles')
    const matched = await findMatchingProfile(userDir, modelName)
    if (matched) return normalizeProfile(matched.raw, { file: matched.file, stamp: matched.stamp, source: 'user', modelName })
  }

  // 4. Built-in profiles directory
  if (builtinDir && modelName) {
    const matched = await findMatchingProfile(builtinDir, modelName)
    if (matched) return normalizeProfile(matched.raw, { file: matched.file, stamp: matched.stamp, source: 'builtin', modelName })
  }

  // 5. Generic fallback
  return genericProfile(modelName)
}
