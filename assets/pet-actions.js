// Shared Live2D semantic action vocabulary and resolution helpers.
// Used by both the browser pet page (assets/pet.js) and the Node host (lib/profile.js).

/** The 15 canonical action IDs shared across external APIs and model profiles. */
export const STANDARD_ACTIONS = Object.freeze([
  // Basic emotions (8)
  'neutral', 'happy', 'sad', 'angry', 'surprised', 'fearful', 'disgusted', 'shy',
  // Pet interaction reactions (7)
  'idea', 'proud', 'grievance', 'thinking', 'love', 'greet', 'sleepy',
])

export const STANDARD_ACTION_SET = new Set(STANDARD_ACTIONS)

/** Chinese and legacy aliases mapped to canonical action IDs. */
export const ACTION_ALIASES = Object.freeze({
  neutral: ['平静', '默认', '恢复', '收起', 'normal', 'calm', 'default', 'reset'],
  happy: ['高兴', '开心', '微笑', '笑', '喜悦'],
  sad: ['沮丧', '难过', '伤心', '落泪', '流泪', '悲伤'],
  angry: ['生气', '愤怒', '黑脸', '恼火'],
  surprised: ['震惊', '惊讶', '惊呆', '吃惊'],
  fearful: ['害怕', '恐惧', '冷汗', '紧张'],
  disgusted: ['嫌弃', '无语', '厌恶'],
  shy: ['害羞', '脸红', '不好意思'],
  idea: ['灵光一现', '灵机一动', '想到', '竖食指', '有主意'],
  proud: ['得意', '骄傲', '自豪'],
  grievance: ['委屈', '瘪嘴'],
  thinking: ['困惑', '思考', '加载', '疑惑', '想想'],
  love: ['心动', '喜欢', '爱心眼', '爱', '比心'],
  greet: ['打招呼', '挥手', '举手', '你好', '嗨'],
  sleepy: ['困倦', '犯困', '困', '哈欠', '睡觉', '好困'],
})

const ALIAS_LOOKUP = new Map()
for (const id of STANDARD_ACTIONS) ALIAS_LOOKUP.set(id, id)
for (const [id, aliases] of Object.entries(ACTION_ALIASES)) {
  for (const alias of aliases) ALIAS_LOOKUP.set(String(alias).trim().toLowerCase(), id)
}

/** Semantic fallback tree used when a profile omits an action and specifies no explicit fallback. */
export const DEFAULT_ACTION_FALLBACKS = Object.freeze({
  idea: 'happy',
  proud: 'happy',
  love: 'happy',
  greet: 'happy',
  grievance: 'sad',
  shy: 'happy',
  fearful: 'surprised',
  disgusted: 'angry',
  thinking: 'neutral',
  sleepy: 'neutral',
})

/** Lightweight standard Cubism parameter fallbacks when a profile has no mapping. */
export const BUILTIN_PARAM_FALLBACKS = Object.freeze({
  neutral: Object.freeze({}),
  happy: Object.freeze({ ParamMouthForm: 1 }),
  sad: Object.freeze({ ParamMouthForm: -1 }),
  surprised: Object.freeze({ ParamMouthOpenY: 0.7 }),
  angry: Object.freeze({ ParamBrowLY: -0.6, ParamBrowRY: -0.6 }),
  sleepy: Object.freeze({ ParamEyeLOpen: 0.35, ParamEyeROpen: 0.35 }),
})

/** Default physics / gaze / mouth / breath channels for standard Cubism 4 rigs. */
export const DEFAULT_PHYSICS = Object.freeze({
  dragRoll: 'ParamAngleZ',
  dragLean: 'ParamBodyAngleX',
  idleSway: Object.freeze([
    Object.freeze({ id: 'ParamBodyAngleY', period: 11.3, amplitude: 0.35, phase: 0 }),
  ]),
  gaze: Object.freeze({
    headX: 'ParamAngleX',
    headY: 'ParamAngleY',
    eyeX: 'ParamEyeBallX',
    eyeY: 'ParamEyeBallY',
  }),
  mouth: 'ParamMouthOpenY',
  breath: 'ParamBreath',
})

export const isSafeKey = key => typeof key === 'string' && key.length > 0 && key !== '__proto__' && key !== 'constructor' && key !== 'prototype'

/** Map a canonical ID or Chinese/English alias to its canonical action ID, or null. */
export function normalizeActionId(raw) {
  const key = String(raw ?? '').trim().toLowerCase()
  if (!key) return null
  return ALIAS_LOOKUP.get(key) ?? null
}

/**
 * True when an action definition contains at least one executable primitive
 * (`params`, `expression`, `motion`, or `clips`).
 */
export function hasActionPayload(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.params && typeof entry.params === 'object') return true
  if (typeof entry.expression === 'string' && entry.expression.trim()) return true
  if (typeof entry.motion === 'string' && entry.motion.trim()) return true
  if (Array.isArray(entry.clips) && entry.clips.length >= 2 && entry.clips[0] && entry.clips[1]) return true
  return false
}

/**
 * Resolve an action token against a normalized profile using the 4-level fallback chain:
 *   1. Exact match in `profile.actions`
 *   2. Explicit or built-in `fallback` chain (cycle-guarded)
 *   3. Standard Cubism parameter fallback (when `profile.builtinFallback !== false`)
 *   4. null (silent skip)
 *
 * Returns `{ id, requestedId, source, spec }` or `null`.
 */
export function resolveActionSpec(profile, rawToken) {
  const requestedId = normalizeActionId(rawToken)
  if (!requestedId) return null
  const actions = profile?.actions && typeof profile.actions === 'object' ? profile.actions : {}
  const visited = new Set()
  let current = requestedId
  while (current && !visited.has(current)) {
    visited.add(current)
    const entry = Object.prototype.hasOwnProperty.call(actions, current) ? actions[current] : null
    if (entry && hasActionPayload(entry)) {
      return {
        id: current,
        requestedId,
        source: current === requestedId ? 'profile' : 'fallback',
        spec: entry,
      }
    }
    const next = typeof entry?.fallback === 'string' && entry.fallback.trim()
      ? normalizeActionId(entry.fallback)
      : (DEFAULT_ACTION_FALLBACKS[current] ?? null)
    current = next
  }

  if (profile?.builtinFallback !== false) {
    let fallbackId = requestedId
    const builtinVisited = new Set()
    while (fallbackId && !builtinVisited.has(fallbackId)) {
      builtinVisited.add(fallbackId)
      if (Object.prototype.hasOwnProperty.call(BUILTIN_PARAM_FALLBACKS, fallbackId)) {
        return {
          id: fallbackId,
          requestedId,
          source: 'builtin',
          spec: { params: { ...BUILTIN_PARAM_FALLBACKS[fallbackId] } },
        }
      }
      fallbackId = DEFAULT_ACTION_FALLBACKS[fallbackId] ?? null
    }
  }

  return null
}

/**
 * Resolve the effective value of one dynamic toggle for the active profile.
 * Priority: `profileState[profile.id][toggle.id]` -> legacy `config.live2d[id]` (for `dafeiyu`) -> `toggle.default`.
 */
const LEGACY_TOGGLE_IDS = new Set(['chestClothes', 'steelBasin', 'longSkirt', 'bodyType'])

export function resolveToggleValue(profile, toggle, { profileState, legacyLive2d } = {}) {
  const profileId = String(profile?.id ?? '')
  const toggleId = String(toggle?.id ?? '')
  const savedMap = profileId && profileState && typeof profileState === 'object' ? profileState[profileId] : null
  if (savedMap && typeof savedMap === 'object' && Object.prototype.hasOwnProperty.call(savedMap, toggleId)) {
    return savedMap[toggleId]
  }
  if (profileId === 'dafeiyu' && LEGACY_TOGGLE_IDS.has(toggleId) && legacyLive2d && Object.prototype.hasOwnProperty.call(legacyLive2d, toggleId)) {
    return legacyLive2d[toggleId]
  }
  return toggle?.default
}

/** Return the list of canonical action IDs this profile explicitly supports. */
export function supportedActionIds(profile) {
  const actions = profile?.actions && typeof profile.actions === 'object' ? profile.actions : {}
  return STANDARD_ACTIONS.filter(id => Object.prototype.hasOwnProperty.call(actions, id) && hasActionPayload(actions[id]))
}

/** Decide the message-level action ID from `action`, `emotion`, and `autoActionFromEmotion`. */
export function pickMessageAction({ action, emotion, autoActionFromEmotion } = {}) {
  const explicit = normalizeActionId(action)
  if (explicit) return explicit
  if (autoActionFromEmotion === true) return normalizeActionId(emotion)
  return null
}
