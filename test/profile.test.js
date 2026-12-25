import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  STANDARD_ACTIONS,
  normalizeActionId,
  pickMessageAction,
  resolveActionSpec,
  resolveToggleValue,
} from '../assets/pet-actions.js'
import { normalizeProfile, resolveProfile } from '../lib/profile.js'
import { reactions } from '../lib/reactions.js'
import { Live2d } from '../lib/live2d.js'
import { createPetServer } from '../lib/server.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const builtinProfilesDir = path.join(__dirname, '..', 'assets', 'profiles')

test('standard action vocabulary contains the 15 agreed actions and maps aliases', () => {
  assert.equal(STANDARD_ACTIONS.length, 15)
  assert.ok(STANDARD_ACTIONS.includes('sleepy'))
  assert.equal(normalizeActionId('灵光一现'), 'idea')
  assert.equal(normalizeActionId('高兴'), 'happy')
  assert.equal(normalizeActionId('震惊'), 'surprised')
  assert.equal(normalizeActionId('沮丧'), 'sad')
  assert.equal(normalizeActionId('困倦'), 'sleepy')
  assert.equal(normalizeActionId('恢复'), 'neutral')
  assert.equal(normalizeActionId('IDEA'), 'idea')
  assert.equal(normalizeActionId('不存在的词'), null)
})

test('resolveActionSpec follows exact match -> fallback chain -> builtin params -> null', () => {
  const custom = normalizeProfile({
    id: 'm1',
    actions: {
      happy: { expression: 'exp/happy.exp3.json' },
      shy: { fallback: 'idea' },
      idea: { fallback: 'shy' }, // intentional cycle
    },
  })
  assert.equal(resolveActionSpec(custom, 'happy')?.source, 'profile')
  assert.equal(resolveActionSpec(custom, 'happy')?.spec.expression, 'exp/happy.exp3.json')
  // `greet` has no mapping in profile -> default fallback tree -> `happy`
  const greet = resolveActionSpec(custom, '打招呼')
  assert.equal(greet?.id, 'happy')
  assert.equal(greet?.source, 'fallback')
  // Cycle `shy <-> idea` terminates cleanly and falls through to builtin param fallback (`happy`).
  const shy = resolveActionSpec(custom, 'shy')
  assert.equal(shy?.id, 'happy')
  assert.equal(shy?.source, 'builtin')
  assert.equal(shy?.spec.params.ParamMouthForm, 1)

  const strict = normalizeProfile({ id: 'm2', actions: {}, builtinFallback: false })
  assert.equal(resolveActionSpec(strict, 'idea'), null)
  assert.equal(resolveActionSpec(strict, 'unknown-action'), null)
})

test('pickMessageAction keeps tone and action separate unless autoActionFromEmotion is enabled', () => {
  assert.equal(pickMessageAction({ emotion: 'happy', autoActionFromEmotion: false }), null)
  assert.equal(pickMessageAction({ emotion: 'happy' }), null)
  assert.equal(pickMessageAction({ emotion: 'happy', autoActionFromEmotion: true }), 'happy')
  assert.equal(pickMessageAction({ emotion: 'angry', action: 'shy', autoActionFromEmotion: true }), 'shy')
  assert.equal(pickMessageAction({ emotion: 'angry', action: '灵光一现', autoActionFromEmotion: false }), 'idea')
})

test('resolveToggleValue honors profileState > legacy dafeiyu config > toggle default', () => {
  const dafeiyu = { id: 'dafeiyu' }
  const basin = { id: 'steelBasin', default: false }
  assert.equal(resolveToggleValue(dafeiyu, basin, {}), false)
  assert.equal(resolveToggleValue(dafeiyu, basin, { legacyLive2d: { steelBasin: true } }), true)
  assert.equal(resolveToggleValue(dafeiyu, basin, {
    legacyLive2d: { steelBasin: true },
    profileState: { dafeiyu: { steelBasin: false } },
  }), false)
  // Another profile ignores legacy dafeiyu settings.
  assert.equal(resolveToggleValue({ id: 'other' }, basin, { legacyLive2d: { steelBasin: true } }), false)
})

test('resolveProfile loads built-in dafeiyu profile and honors sidecar and override priority', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fish-profile-'))
  try {
    const modelDir = path.join(temp, 'model')
    await mkdir(modelDir, { recursive: true })
    const dafeiyuModel = path.join(modelDir, '大肥鱼.model3.json')
    await writeFile(dafeiyuModel, '{}', 'utf8')

    // Built-in match for 大肥鱼
    const builtin = await resolveProfile({ modelFile: dafeiyuModel, dataDir: temp, builtinDir: builtinProfilesDir })
    assert.equal(builtin.id, 'dafeiyu')
    assert.equal(builtin.source, 'builtin')
    assert.equal(builtin.supportedActions.length, 15)
    assert.equal(builtin.toggles.length, 4)
    assert.equal(builtin.motions.tap.reactions.length, 3)

    // User profile directory beats built-in
    const userProfilesDir = path.join(temp, 'live2d', 'profiles')
    await mkdir(userProfilesDir, { recursive: true })
    await writeFile(path.join(userProfilesDir, '大肥鱼.pet.json'), JSON.stringify({ id: 'dafeiyu', name: 'user-copy' }), 'utf8')
    const user = await resolveProfile({ modelFile: dafeiyuModel, dataDir: temp, builtinDir: builtinProfilesDir })
    assert.equal(user.source, 'user')
    assert.equal(user.name, 'user-copy')

    // Sidecar next to model beats user profile dir
    await writeFile(path.join(modelDir, 'pet-profile.json'), JSON.stringify({ id: 'side', name: 'sidecar-copy' }), 'utf8')
    const sidecar = await resolveProfile({ modelFile: dafeiyuModel, dataDir: temp, builtinDir: builtinProfilesDir })
    assert.equal(sidecar.source, 'sidecar')
    assert.equal(sidecar.name, 'sidecar-copy')

    // Explicit override beats sidecar
    const overrideFile = path.join(temp, 'override.pet.json')
    await writeFile(overrideFile, JSON.stringify({ id: 'ovr', name: 'override-copy' }), 'utf8')
    const overridden = await resolveProfile({ modelFile: dafeiyuModel, dataDir: temp, profilePath: overrideFile, builtinDir: builtinProfilesDir })
    assert.equal(overridden.source, 'override')
    assert.equal(overridden.name, 'override-copy')

    // Unknown model without profile falls back to generic
    const otherModel = path.join(temp, 'hiyori', 'hiyori.model3.json')
    await mkdir(path.dirname(otherModel), { recursive: true })
    await writeFile(otherModel, '{}', 'utf8')
    const generic = await resolveProfile({ modelFile: otherModel, dataDir: temp, builtinDir: builtinProfilesDir })
    assert.equal(generic.source, 'generic')
    assert.deepEqual(generic.toggles, [])
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('reactions synthesizes paired scenes from profile config and preserves zero-value accents', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fish-react-'))
  try {
    const animDir = path.join(temp, 'Motions')
    await mkdir(animDir, { recursive: true })
    const clip = duration => JSON.stringify({
      Version: 3,
      Meta: { Duration: duration, Fps: 30, Loop: false },
      Curves: [{ Target: 'Parameter', Id: 'ParamHand', Segments: [0, 0, 0, duration, 1] }],
    })
    await writeFile(path.join(animDir, 'open.motion3.json'), clip(0.5), 'utf8')
    await writeFile(path.join(animDir, 'close.motion3.json'), clip(0.4), 'utf8')

    const scenes = await reactions(temp, new Set(['open.motion3.json', 'close.motion3.json']), {
      dir: 'Motions',
      tap: {
        reactions: [
          {
            id: 'wave',
            opening: 'open.motion3.json',
            closing: 'close.motion3.json',
            hold: 0.65,
            accents: [
              { param: 'key7', value: 0.8, start: 0.15 },
              { param: 'AngleZ', value: 0, start: 0.08, peakRatio: 0.9 },
            ],
          },
        ],
      },
    })
    assert.equal(scenes.size, 1)
    const wave = scenes.get('wave')
    assert.ok(Math.abs(wave.Meta.Duration - 1.55) < 1e-6)
    assert.ok(wave.Curves.some(c => c.Id === 'key7'))
    assert.ok(wave.Curves.some(c => c.Id === 'AngleZ'))

    const empty = await reactions(temp, new Set(['open.motion3.json', 'close.motion3.json']), { dir: 'Motions', tap: { reactions: [] } })
    assert.equal(empty.size, 0)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('Live2d persists toggle state per profile and server invalidates synthesized scene cache on profile stamp change', async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'fish-live2d-srv-'))
  let server = null
  try {
    const modelDir = path.join(temp, 'custom')
    const animDir = path.join(modelDir, 'CustomAnim')
    await mkdir(animDir, { recursive: true })
    await writeFile(path.join(modelDir, 'custom.model3.json'), JSON.stringify({ FileReferences: {} }), 'utf8')
    const clip = duration => JSON.stringify({
      Version: 3,
      Meta: { Duration: duration, Fps: 30, Loop: false },
      Curves: [{ Target: 'Parameter', Id: 'ParamA', Segments: [0, 0, 0, duration, 1] }],
    })
    await writeFile(path.join(animDir, 'open.motion3.json'), clip(0.5), 'utf8')
    await writeFile(path.join(animDir, 'close.motion3.json'), clip(0.5), 'utf8')

    const live2d = new Live2d(temp, { unzip: async () => {}, builtinProfilesDir })
    await live2d.setToggleState('dafeiyu', 'steelBasin', true)
    await live2d.setToggleState('other', 'hat', 'red')
    assert.equal(live2d.profileState.dafeiyu.steelBasin, true)
    assert.equal(live2d.profileState.other.hat, 'red')

    // Reload from disk in a fresh instance
    const live2dReloaded = new Live2d(temp, { unzip: async () => {}, builtinProfilesDir })
    await live2dReloaded.loadProfileState()
    assert.equal(live2dReloaded.profileState.dafeiyu.steelBasin, true)
    assert.equal(live2dReloaded.profileState.other.hat, 'red')

    // Profile-driven server reaction synthesis & cache invalidation
    let currentProfile = normalizeProfile({
      id: 'custom',
      motions: {
        dir: 'CustomAnim',
        tap: { reactions: [{ id: 'salute', opening: 'open.motion3.json', closing: 'close.motion3.json', hold: 0.2 }] },
      },
    }, { stamp: 100 })
    const handlers = {
      state: () => ({}),
      live2d: {
        coreFile: () => null,
        modelDir: () => modelDir,
        profile: () => currentProfile,
      },
    }
    server = await createPetServer({ assetsDir: temp, token: 'tok', handlers, log: () => {} })

    const manifest1 = await fetch(`http://127.0.0.1:${server.port}/pet/live2d/model/custom.model3.json?token=tok`).then(r => r.json())
    assert.equal(manifest1.FileReferences.Motions.Tap[0].File, '__pet_salute.motion3.json')
    const scene1 = await fetch(`http://127.0.0.1:${server.port}/pet/live2d/model/__pet_salute.motion3.json?token=tok`).then(r => r.json())
    assert.ok(Math.abs(scene1.Meta.Duration - 1.2) < 1e-6)

    // Bump profile stamp and hold duration: cache must not serve stale 1.2s scene.
    currentProfile = normalizeProfile({
      id: 'custom',
      motions: {
        dir: 'CustomAnim',
        tap: { reactions: [{ id: 'salute', opening: 'open.motion3.json', closing: 'close.motion3.json', hold: 1.0 }] },
      },
    }, { stamp: 200 })
    await fetch(`http://127.0.0.1:${server.port}/pet/live2d/model/custom.model3.json?token=tok`).then(r => r.json())
    const scene2 = await fetch(`http://127.0.0.1:${server.port}/pet/live2d/model/__pet_salute.motion3.json?token=tok`).then(r => r.json())
    assert.ok(Math.abs(scene2.Meta.Duration - 2.0) < 1e-6)
  } finally {
    await server?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
