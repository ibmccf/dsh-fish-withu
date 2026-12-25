// Fish with U (dsh-fish-withu) — Host half.
//
// The plugin serves the pet page on a loopback HTTP server, runs a small native
// window host (WebView2) that shows it on top of the desktop, and exposes one
// operation — "say" — to the agent (tool), to humans (slash command) and to the
// pet page itself.
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Config, mergeConfig, readConfig } from './lib/config.js'
import { ensureHelper, resolveDataDir, runUnzip, startHelper } from './lib/helper.js'
import { Live2d } from './lib/live2d.js'
import { STANDARD_ACTIONS, pickMessageAction } from './assets/pet-actions.js'
import { createPetServer } from './lib/server.js'
import { plainText, splitText, stripCues, stripMarkers } from './lib/text.js'
import { createSayHistory } from './lib/say-history.js'
import { DEEPSEEK_ASR_URL, QWEN_ASR_DEFAULT_MODEL, QWEN_ASR_URL, describeDeepseekAsrKey, manageAsrCredential, readAsrKey, resolveDeepseekAsrKey, resolveQwenAsrKey, transcriptFromChatPayload } from './lib/asr-credentials.js'
import { manageTtsCredential, readTtsKey } from './lib/tts-credentials.js'
import { minimaxAudio, requestStream, sseJson } from './lib/minimax-stream.js'
import { createQwenRealtimeAsr } from './lib/asr-realtime.js'
import { matchWakeWord } from './lib/wake-word.js'
import { createRestartRequest } from './lib/restart.js'
import { agentIsRunning, approvalSessionId, createApprovalTracker, createRunningTracker, createWebSelection, FOLLOW_WEB_SELECTION, hasPendingApproval, legacyVoiceDestination, registerSelectionReports, submitToWebSelection, webVoiceDestination } from './lib/voice-routing.js'
import { isFillerOnlyTranscript } from './lib/voice-gate.js'
import { overlayBubbleFrom } from './lib/overlay-bubble.js'

export const name = 'fish-withu'
export { Config }

// Cordis reuses the fiber on an in-place restart; keep the last UI selection without persisting it to disk.
const selectionsByFiber = new WeakMap()
const showAfterRestart = new WeakSet()

export function apply(ctx, config) {
  const packageDir = path.dirname(fileURLToPath(import.meta.url))
  const assetsDir = path.join(packageDir, 'assets')
  const dataDir = resolveDataDir()
  const hostAudioDir = path.join(dataDir, 'host-audio')
  const positionFile = path.join(dataDir, 'position.json')
  let positionWrite = Promise.resolve()
  function persistPosition(position) {
    const temporary = `${positionFile}.${process.pid}.tmp`
    positionWrite = positionWrite.catch(() => {}).then(async () => {
      if (position === null) return rm(positionFile, { force: true })
      await writeFile(temporary, JSON.stringify(position), 'utf8')
      await rename(temporary, positionFile)
    })
    return positionWrite
  }
  const token = randomBytes(24).toString('hex')
  const runtime = {
    snapshot: readConfig(config),
    stopped: false,
    server: null,
    helper: null,
    executable: null,
    ready: false,
    pageReady: false,
    voices: [],
    error: '',
    starting: null,
    says: 0,
  }
  // Which sessions are mid-turn, fed by the agent status events below. The pet only
  // cares about the one voice is headed for, but tracking all of them keeps a switch
  // of destination correct without waiting for the next status flip.
  const runningTracker = createRunningTracker()
  // Sessions blocked on a permission approval, counted per in-flight request.
  const approvalTracker = createApprovalTracker()
  let lastThinking = { active: false, sessionId: null, permission: false }
  // The bubbles the desktop page is currently showing (one per kind); the OBS overlay page
  // replays them. null means that bubble is hidden (or has not been reported yet).
  let lastOverlayBubbles = { speech: null, voice: null }
  const live2d = new Live2d(dataDir, {
    unzip: (source, destination) => runUnzip(runtime.executable, source, destination),
    builtinProfilesDir: path.join(assetsDir, 'profiles'),
  })

  const recentLogs = []
  const log = (level, message) => {
    recentLogs.push(`${new Date().toISOString().slice(11, 19)} ${level} ${message}`)
    if (recentLogs.length > 40) recentLogs.shift()
    try {
      const logger = typeof ctx.logger === 'function' ? ctx.logger('fish-withu') : null
      if (logger && typeof logger[level] === 'function') { logger[level](message); return }
    } catch { /* fall through to the console */ }
    if (level === 'error' || level === 'warn') console[level](`[fish-withu] ${message}`)
  }

  const fiber = ctx.fiber
  const restartRequest = createRestartRequest({
    restart: typeof fiber?.restart === 'function' ? async () => {
      showAfterRestart.add(fiber)
      try { await fiber.restart() }
      finally { showAfterRestart.delete(fiber) }
    } : null,
    onError: error => log('error', `could not restart the pet plugin: ${error?.message || error}`),
  })

  const state = () => ({
    config: runtime.snapshot,
    overlayBubbles: lastOverlayBubbles,
    status: {
      platform: process.platform,
      running: runtime.helper !== null,
      ready: runtime.ready,
      error: runtime.error,
      persisted: true,
      voices: runtime.voices,
      live2d: live2d.info,
      pageReady: runtime.pageReady,
      // Is the session speech is headed for mid-task right now? Reconnecting pages
      // read it from here; connected ones also get the dedicated `thinking` event.
      thinking: voiceThinking(),
      logs: recentLogs.slice(-20),
    },
  })
  const broadcast = (event, data) => runtime.server?.broadcast(event, data)
  // Live streaming-ASR sessions (Qwen3-ASR-Flash-Realtime), keyed by the page's stream id.
  const asrStreams = new Map()
  const broadcastState = () => {
    const current = state()
    // A state broadcast already carries the thinking flag, so a later publish of the
    // same value would only repeat it.
    lastThinking = {
      active: current.status.thinking?.active === true,
      sessionId: current.status.thinking?.sessionId ?? null,
      permission: current.status.thinking?.permission === true,
    }
    broadcast('state', current)
  }

  // ---- settings -----------------------------------------------------------

  const settingsFile = path.join(dataDir, 'settings.json')
  let localSettings = {}
  const effectiveSettings = overrides => {
    const base = readConfig(config)
    if (base.position.x === null) delete base.position.x
    if (base.position.y === null) delete base.position.y
    return readConfig(Config(mergeConfig(base, overrides)))
  }
  let settingsWrite = readFile(settingsFile, 'utf8').then(text => {
    const saved = JSON.parse(text)
    const next = effectiveSettings(saved)
    localSettings = saved
    runtime.snapshot = next
  }).catch(error => {
    if (error.code !== 'ENOENT') log('warn', `settings load failed: ${error.message}`)
  })

  const refreshConfig = () => {
    const previous = runtime.snapshot
    runtime.snapshot = effectiveSettings(localSettings)
    if (previous.topmost !== runtime.snapshot.topmost) runtime.helper?.send({ t: 'topmost', v: runtime.snapshot.topmost })
    if (previous.clickThrough !== runtime.snapshot.clickThrough) runtime.helper?.send({ t: 'clickthrough', v: runtime.snapshot.clickThrough })
    if (previous.allowOffscreen !== runtime.snapshot.allowOffscreen) runtime.helper?.send({ t: 'offscreen', v: runtime.snapshot.allowOffscreen })
    if (previous.obsCapture !== runtime.snapshot.obsCapture) runtime.helper?.send({ t: 'obsCapture', v: runtime.snapshot.obsCapture })
    broadcastState()
  }

  const saveSettings = async patch => {
    const operation = settingsWrite.catch(() => {}).then(async () => {
      const next = mergeConfig(structuredClone(localSettings), patch)
      effectiveSettings(next)
      const temporary = `${settingsFile}.${process.pid}.tmp`
      await mkdir(dataDir, { recursive: true })
      await writeFile(temporary, JSON.stringify(next), 'utf8')
      await rename(temporary, settingsFile)
      localSettings = next
      refreshConfig()
      return state()
    })
    settingsWrite = operation
    return operation
  }

  const refreshLive2d = async () => {
    await live2d.refresh(runtime.snapshot)
    broadcastState()
  }

  ctx.on('loader/volatile-update', () => {
    refreshConfig()
    void refreshLive2d().catch(() => {})
  })

  // ---- window lifecycle ---------------------------------------------------

  const start = () => {
    if (runtime.stopped) return Promise.resolve()
    if (runtime.starting) return runtime.starting
    runtime.starting = (async () => {
      try {
        runtime.error = ''
        await settingsWrite.catch(() => {})
        await helperClosing
        await mkdir(dataDir, { recursive: true })
        if (!runtime.server) runtime.server = await createPetServer({ assetsDir, token, handlers, log, hostAudioDir })
        if (!runtime.executable) runtime.executable = await ensureHelper(packageDir, dataDir)
        if (runtime.helper) { runtime.helper.send({ t: 'show' }); return }
        const saved = await readFile(positionFile, 'utf8').then(JSON.parse).catch(() => null)
        const { x, y } = saved ?? runtime.snapshot.position
        const args = [
          '--url', `${runtime.server.url}?token=${token}`,
          '--data', dataDir,
          '--topmost', runtime.snapshot.topmost ? '1' : '0',
          '--clickthrough', runtime.snapshot.clickThrough ? '1' : '0',
          '--offscreen', runtime.snapshot.allowOffscreen ? '1' : '0',
          '--obs-capture', runtime.snapshot.obsCapture ? '1' : '0',
        ]
        // Open at the configured size. Starting at a fixed 480 made the page ask for
        // its real size a moment later, which showed up as a jump/flicker at launch;
        // 480 is the page's BASE × 2. There is no extra bubble headroom any more: the
        // speech bubble is a window of its own, and the old +80 was what pushed the
        // window past the screen height at large scales. The host fits the request to
        // the work area (only it knows the monitor), so an oversized stored value
        // opens at the screen's limit instead of taller than the display.
        const box = Math.round(480 * Math.min(5, Math.max(0.3, Number(runtime.snapshot.scale) || 1)))
        args.push('--w', String(box), '--h', String(box))
        log('info', `pet window ${box}x${box} (scale ${runtime.snapshot.scale})`)
        if (Number.isFinite(x) && Number.isFinite(y)) args.push('--x', String(x), '--y', String(y))
        if (process.env.DSH_DESKTOP_PET_DEVTOOLS === '1') args.push('--devtools', '1')
        runtime.ready = false
        runtime.pageReady = false
        if (runtime.stopped) return
        const helper = startHelper({
          executable: runtime.executable,
          args,
          cwd: dataDir,
          onEvent: event => { if (runtime.helper === helper) onHelperEvent(event) },
          onExit: (code, signal) => { if (runtime.helper === helper) onHelperExit(code, signal) },
        })
        runtime.helper = helper
      } catch (error) {
        runtime.error = String(error && error.message || error)
        log('error', `could not start the pet window: ${runtime.error}`)
        broadcastState()
      } finally {
        runtime.starting = null
      }
    })()
    return runtime.starting
  }

  const onHelperEvent = event => {
    switch (event.t) {
      case 'ready':
        runtime.ready = true
        runtime.helper?.send({ t: 'voices' })
        broadcastState()
        break
      case 'voices':
        runtime.voices = Array.isArray(event.v) ? event.v : []
        broadcastState()
        break
      case 'host-info':
        log('info', `host window ${Math.round(event.w)}x${Math.round(event.h)} dpi=${event.dpi} webview=${event.web}`)
        break
      case 'moved':
        rememberPosition(event.x, event.y)
        break
      case 'fatal':
        runtime.error = String(event.m ?? 'the pet window host failed')
        log('error', runtime.error)
        broadcastState()
        break
      case 'log':
        log(event.level === 'error' ? 'error' : event.level === 'warn' ? 'warn' : 'info', String(event.m ?? ''))
        break
      default:
        break
    }
  }

  let helperClosing
  const onHelperExit = (code, signal) => {
    runtime.helper = null
    runtime.ready = false
    broadcastState()
    if (!runtime.stopped) log('warn', `the pet window closed (code ${code ?? 'null'}, signal ${signal ?? 'none'})`)
  }

  const stopHelper = () => {
    const helper = runtime.helper
    runtime.helper = null
    runtime.ready = false
    if (helper) helperClosing = helper.stop()
    for (const session of asrStreams.values()) { try { session.cancel() } catch { /* already closed */ } }
    asrStreams.clear()
    broadcastState()
  }

  const rememberPosition = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    void persistPosition({ x, y }).catch(error => log('warn', `position not saved: ${error.message}`))
  }

  // ---- say ----------------------------------------------------------------

  // Both the game-companion service and the pet_say tool reach this same say().
  // Remember what was just spoken (with its caller) so the two paths cannot read
  // one reply twice. Same-origin repeats stay allowed (the player may say "again").
  const sayHistory = createSayHistory({ windowMs: 30_000 })

  /**
   * Show text in the pet's bubble. Long text is split into bubbles that are
   * displayed one after another.
   */
  const say = async (text, options = {}) => {
    const clean = plainText(text)
    if (!clean) return { id: 0, chunks: 0, dropped: 0, shown: false }
    const origin = String(options.origin || '')
    const now = Date.now()
    if (sayHistory.duplicate(clean, origin, now)) {
      return { id: 0, chunks: 0, dropped: 0, shown: false, duplicate: true }
    }
    await start()
    if (runtime.error) throw new Error(runtime.error)
    await waitForPage()
    const pieces = splitText(clean, runtime.snapshot.bubbleMaxChars)
    const kept = pieces.slice(0, runtime.snapshot.queueMax)
    const id = ++runtime.says
    const emotion = String(options.emotion ?? '').trim()
    const action = pickMessageAction({
      action: options.action,
      emotion,
      autoActionFromEmotion: runtime.snapshot.live2d?.autoActionFromEmotion === true,
    })
    // `text` is what the bubble prints, including the body cues the page turns into gestures;
    // `speech` is what the voice reads: sound markers stay, cues and other markers are gone.
    const chunks = []
    for (const [index, piece] of kept.entries()) {
      const display = stripMarkers(piece)
      if (!display) continue
      const spoken = stripCues(piece)
      const chunk = { id: `${id}-${index}`, text: display }
      if (display !== spoken) chunk.speech = spoken
      if (emotion) chunk.emotion = emotion
      chunks.push(chunk)
    }
    // The bubble history lists messages, not bubble segments, so it gets the line before
    // splitText cut it up: markers that only the voice uses are dropped, body cues kept for
    // the page to strip. `text` is that whole line.
    if (chunks.length > 0) sayHistory.remember(clean, origin, now)
    broadcast('say', {
      id,
      interrupt: options.interrupt === true,
      chunks,
      text: stripMarkers(clean),
      ...(action ? { action } : {}),
    })
    return { id, chunks: chunks.length, dropped: pieces.length - kept.length, shown: chunks.length > 0 }
  }

  async function waitForPage() {
    const deadline = Date.now() + 12000
    // A stale event stream from a previous window keeps `connected` true, so
    // wait for this window's own hello before speaking into nothing.
    while (!runtime.pageReady) {
      if (runtime.error) throw new Error(runtime.error)
      if (runtime.stopped || !runtime.helper || Date.now() >= deadline) throw new Error('桌宠页面未连接')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }

  const clear = () => broadcast('clear', {})

  // ---- HTTP API used by the pet page --------------------------------------

  const speechRequestSignal = signal => signal
    ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
    : AbortSignal.timeout(30000)
  const httpVoice = async (body, signal) => {
    const tts = runtime.snapshot.tts
    if (tts.mode === 'minimax') return minimaxSpeech(body.text, body.emotion, signal, body.stream === true)
    if (tts.mode === 'azure') throw new Error('Azure Speech synthesis is not wired up yet')
    if (tts.mode !== 'http' || !tts.url) throw new Error('HTTP voice is not configured')
    let url
    try { url = new URL(tts.url) } catch { throw new Error('The voice endpoint URL is invalid') }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('The voice endpoint must use http or https')
    const headers = { 'content-type': 'application/json' }
    const key = tts.apiKeyEnv ? process.env[tts.apiKeyEnv] : undefined
    if (key) headers.authorization = `Bearer ${key}`
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: tts.model || 'tts-1',
        input: String(body.text ?? '').slice(0, 2000),
        voice: tts.voice || 'alloy',
        speed: Number(tts.rate) || 1,
        response_format: 'mp3',
      }),
      signal: speechRequestSignal(signal),
    })
    if (!response.ok) throw new Error(`The voice endpoint returned HTTP ${response.status}`)
    return { __binary: Buffer.from(await response.arrayBuffer()), contentType: response.headers.get('content-type') ?? 'audio/mpeg' }
  }

  async function providerKey(provider) {
    const store = ctx.get('credentials')
    if (!store) throw new Error('The credential store is unavailable')
    const key = await readTtsKey(store, provider)
    if (!key) throw new Error('No API key is stored for this provider')
    return key
  }

  /**
   * The interjection labels MiniMax Studio shows in Chinese, mapped to the English tags its API
   * actually understands. A tag outside this list is left alone (pinyin pronunciation in
   * parentheses, for example, is a real MiniMax feature).
   */
  const INTERJECTIONS = new Map([
    ['笑声', 'laughs'], ['大笑', 'laughs'], ['轻笑', 'chuckle'], ['咳嗽', 'coughs'], ['清嗓子', 'clear-throat'],
    ['呻吟', 'groans'], ['呼吸', 'breath'], ['正常换气', 'breath'], ['换气', 'breath'], ['喘气', 'pant'],
    ['喘息', 'gasps'], ['吸气', 'inhale'], ['呼气', 'exhale'], ['嗅', 'sniffs'], ['叹气', 'sighs'],
    ['哼', 'snorts'], ['打嗝', 'burps'], ['咂嘴', 'lip-smacking'], ['哼歌', 'humming'], ['喷嚏', 'sneezes'],
    ['打喷嚏', 'sneezes'],
  ])
  const INTERJECTION_TAG = new RegExp(`\\((${[...new Set(INTERJECTIONS.values())].join('|')})\\)`, 'g')

  /**
   * Interjection tags only exist in the English spelling, and only the `speech-2.8` series supports
   * them at all; anywhere else the tag would be read out loud, so it is removed there.
   */
  function speakableText(text, model) {
    const mapped = String(text ?? '').replace(/[(（]([^()（）]{1,12})[)）]/g, (whole, name) => {
      const tag = INTERJECTIONS.get(name.trim())
      return tag ? `(${tag})` : whole
    })
    return /^speech-2\.8/.test(model) ? mapped : mapped.replace(INTERJECTION_TAG, '')
  }

  /** Flatten a MiniMax subtitle file into compact [word, beginMs, endMs] rows for the page. */
  function subtitleWordList(parsed) {
    const segments = Array.isArray(parsed) ? parsed : parsed?.subtitles ?? parsed?.segments ?? parsed?.data ?? []
    const words = []
    for (const segment of segments) {
      const stamped = Array.isArray(segment?.timestamped_words) ? segment.timestamped_words : null
      if (stamped) {
        for (const word of stamped) {
          if (word?.word) words.push([String(word.word), Math.round(Number(word.time_begin) || 0), Math.round(Number(word.time_end) || 0)])
        }
      } else if (segment?.text) {
        words.push([String(segment.text), Math.round(Number(segment.time_begin) || 0), Math.round(Number(segment.time_end) || 0)])
      }
    }
    return words.length && words.length <= 500 ? words : null
  }

  /**
   * One MiniMax speech request. `emotion` is a per-line override (from `pet_say`); without it the
   * configured `tts.emotion` applies, and empty means the voice's own default tone.
   */
  async function minimaxSpeech(text, emotion, signal, streamRequested) {
    const tts = runtime.snapshot.tts
    const key = await providerKey('minimax')
    const voice = tts.voice || 'female-shaonv'
    const endpoint = `https://api.minimaxi.com/v1/t2a_v2${tts.groupId ? `?GroupId=${encodeURIComponent(tts.groupId)}` : ''}`
    const model = !tts.model || tts.model === 'tts-1' ? 'speech-2.8-turbo' : tts.model
    // The advanced controls are only offered (and only sent) for HD models.
    const isHd = /-hd$/.test(model)
    // The page sends what it is prepared to play, so the audio format always matches the player
    // even if the page's copy of the settings is one state event behind.
    const streaming = streamRequested === true
    const voiceSetting = { voice_id: voice, speed: Number(tts.rate) || 1, vol: 1, pitch: 0 }
    // MiniMax accepts happy / sad / angry / fearful / disgusted / surprised / calm (plus fluent and
    // whisper on the 2.6 series). Sending it for a voice that does not support it is rejected, so it
    // is only added when one is actually configured.
    const mood = String(emotion ?? tts.emotion ?? '').trim()
    if (mood) voiceSetting.emotion = mood
    const body = {
      model,
      text: speakableText(text, model).slice(0, 2000),
      stream: streaming,
      language_boost: 'auto',
      voice_setting: voiceSetting,
      // Streaming accepts mp3 and pcm only; raw PCM lets the page play each chunk without decoding.
      audio_setting: streaming
        ? { sample_rate: 32000, format: 'pcm', channel: 1 }
        : { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
    }
    // Without this the final chunk repeats the complete audio on top of the streamed chunks.
    if (streaming) body.stream_options = { exclude_aggregated_audio: true }
    if (isHd) {
      const pitch = Number(tts.pitch)
      if (Number.isFinite(pitch)) voiceSetting.pitch = Math.max(-12, Math.min(12, Math.round(pitch)))
      if (!streaming) {
        const modify = {}
        for (const [field, value] of [['pitch', tts.modifyPitch], ['intensity', tts.modifyIntensity], ['timbre', tts.modifyTimbre]]) {
          const amount = Number(value)
          if (Number.isFinite(amount) && amount !== 0) modify[field] = Math.max(-100, Math.min(100, Math.round(amount)))
        }
        if (Object.keys(modify).length) body.voice_modify = modify
        if (tts.textNormQuality) body.text_normalization_mode = 'quality'
        if (tts.subtitle) { body.subtitle_enable = true; body.subtitle_type = 'word' }
      }
    }
    if (streaming) return minimaxStreamingSpeech(body, endpoint, key, signal)
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: speechRequestSignal(signal),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`MiniMax returned HTTP ${response.status}`)
    if (payload?.base_resp?.status_code) throw new Error(`MiniMax: ${payload.base_resp.status_msg || payload.base_resp.status_code}`)
    const hex = payload?.data?.audio
    if (!hex) throw new Error('MiniMax returned no audio')
    // Word timestamps ride back in a header (compact enough for one bubble): the page uses
    // them to stretch its reveal onto the real speech. Best-effort — the audio already exists.
    let headers
    if (isHd && tts.subtitle && payload?.subtitle_file) {
      try {
        const subtitleResponse = await fetch(payload.subtitle_file, { signal: speechRequestSignal(signal) })
        if (subtitleResponse.ok) {
          const words = subtitleWordList(await subtitleResponse.json().catch(() => null))
          const encoded = words ? Buffer.from(JSON.stringify(words), 'utf8').toString('base64url') : ''
          if (encoded && encoded.length <= 12000) headers = { 'x-subtitle-words': encoded }
        }
      } catch { /* subtitles are an enhancement, never a reason to drop the audio */ }
    }
    return { __binary: Buffer.from(hex, 'hex'), contentType: 'audio/mpeg', ...(headers ? { headers } : {}) }
  }

  /**
   * Consume MiniMax's SSE voice stream and return an async iterable of PCM chunks. The upstream
   * request starts immediately so HTTP and upstream errors surface as an error response before the
   * page commits to audio; the body is only read as the caller iterates.
   */
  async function minimaxStreamingSpeech(body, endpoint, key, signal) {
    const controller = new AbortController()
    const forwardAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', forwardAbort, { once: true })
    }
    // A long utterance can keep generating for a while; only a silent upstream is cut off.
    let idle = null
    const armIdle = () => {
      clearTimeout(idle)
      idle = setTimeout(() => controller.abort(new Error('MiniMax stream timed out')), 30000)
      idle.unref?.()
    }
    const cleanup = () => {
      clearTimeout(idle)
      idle = null
      signal?.removeEventListener('abort', forwardAbort)
    }
    armIdle()
    try {
      // node:https rather than global fetch: in the DSH host process the fetch response
      // body of the SSE stream came through empty (502 "audio stream produced no audio").
      const response = await requestStream(endpoint, {
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (response.status < 200 || response.status >= 300) throw new Error(`MiniMax returned HTTP ${response.status}`)
      const type = String(response.headers['content-type'] || '')
      if (!/text\/event-stream/i.test(type)) {
        // A deployment that ignores `stream` may still answer with one complete JSON clip.
        let payload = null
        try { payload = JSON.parse(await response.text()) } catch { payload = null }
        const code = payload?.base_resp?.status_code
        if (code) throw new Error(`MiniMax: ${payload.base_resp.status_msg || code}`)
        const hex = payload?.data?.audio
        if (!hex) throw new Error('MiniMax returned no audio')
        cleanup()
        return { __binary: Buffer.from(hex, 'hex'), contentType: 'audio/pcm', headers: { 'x-audio-sample-rate': '32000' } }
      }
      if (!response.body) throw new Error('MiniMax returned no audio stream')
      clearTimeout(idle)
      idle = null
      // Idle time only counts while waiting for upstream bytes, never while the page is paused
      // on backpressure (for example a prefetched next segment that has not started playing).
      const rawBody = (async function* () {
        try {
          armIdle()
          for await (const value of response.body) {
            clearTimeout(idle)
            idle = null
            yield value
            armIdle()
          }
        } finally {
          clearTimeout(idle)
          idle = null
          try { response.body.destroy() } catch { /* already closed */ }
        }
      })()
      const events = sseJson(rawBody)
      async function* audio() {
        try {
          for await (const chunk of minimaxAudio(events)) yield chunk
        } finally {
          cleanup()
        }
      }
      return {
        __stream: audio(),
        contentType: 'audio/pcm',
        headers: { 'x-audio-sample-rate': '32000', 'x-audio-channels': '1' },
      }
    } catch (error) {
      cleanup()
      throw error
    }
  }
  const ttsCredential = body => manageTtsCredential(ctx.get('credentials'), body)

  // ---- push-to-talk ------------------------------------------------------

  /** A live session's header meta, or null when the session store cannot answer. */
  function sessionMeta(agent) {
    try { return ctx.get('sessions')?.get?.(agent.id)?.meta ?? null } catch { return null }
  }

  /**
   * Live root (non-subagent) conversations, oldest first. A subagent's session carries
   * `origin: 'subagent'`; the Agent object itself has no parent link, which is why the old
   * `agent.parent` check never filtered anything and a delegate could win the "newest" pick.
   */
  function rootAgents() {
    let agents = null
    try { agents = ctx.get('agents') } catch { agents = null }
    if (!agents || typeof agents.list !== 'function') return { agents: null, roots: [] }
    const roots = []
    for (const entry of agents.list() || []) {
      const agent = entry?.agent ?? entry
      if (!agent || !agent.id) continue
      const meta = sessionMeta(agent)
      if (meta && (meta.origin === 'subagent' || Number(meta.delegationDepth ?? 0) > 0)) continue
      roots.push(agent)
    }
    roots.sort((a, b) => Number(sessionMeta(a)?.createdAt ?? 0) - Number(sessionMeta(b)?.createdAt ?? 0))
    return { agents, roots }
  }

  /** The title service folds a projection state, not a bare string; accept either shape. */
  function titleText(value) {
    if (typeof value === 'string') return value.trim()
    if (value && typeof value === 'object') {
      for (const key of ['title', 'text', 'value']) if (typeof value[key] === 'string') return value[key].trim()
    }
    return ''
  }

  /** Human label for one conversation: workspace folder plus its title (or the head of its id). */
  function conversationLabel(id, meta, observedTitle, titleFirst = false) {
    const head = String(id ?? '').slice(0, 8)
    let title = titleText(observedTitle)
    if (!title) {
      try {
        const session = ctx.get('sessions')?.get?.(id)
        if (session) title = titleText(ctx.get('sessionTitle')?.get?.(session))
      } catch { /* Use the workspace or id when no title is available. */ }
    }
    const cwd = String(meta?.cwd ?? '').replace(/[\\/]+$/, '')
    const workspace = cwd.split(/[\\/]/).pop() || ''
    if (titleFirst) return title ? (workspace ? `${title} · ${workspace}` : title) : (workspace || head)
    const name = title || head
    // Several workspaces can hold a conversation with the same title, so the folder comes first.
    return workspace ? `${workspace} · ${name}` : name
  }

  function conversations() {
    const { roots } = rootAgents()
    const items = []
    for (const agent of roots) {
      const id = String(agent.id ?? '')
      if (!id) continue
      const meta = sessionMeta(agent)
      items.push({ id, label: conversationLabel(id, meta), active: id === selections.lastActiveId, createdAt: Number(meta?.createdAt ?? 0) })
    }
    // Newest first in the picker; the auto pick uses its own ordering below.
    items.sort((a, b) => b.createdAt - a.createdAt)
    return { sessions: items.map(item => ({ id: item.id, label: item.label, active: item.active })) }
  }

  /**
   * The conversation the user is most likely looking at: the one that most recently took a user
   * message. Creation order answers a different question — a session from another workspace is
   * created all the time, which is how speech kept landing in the wrong one.
   */
  /**
   * Whether the session speech is expected to go to is currently mid-task. The gate
   * mirrors `previewVoiceDestination`: a destination only counts when press-and-hold
   * sending or the wake word could actually deliver to it. Never throws — an
   * unanswerable route simply means no indicator.
   */
  function voiceThinking() {
    const inactive = { active: false, sessionId: null, permission: false }
    try {
      const voice = runtime.snapshot.voice || {}
      if (voice.showThinking === false) return inactive
      const wake = voice.wakeEnabled === true && Boolean(voice.wakePhrase?.trim())
      const hold = voice.enabled !== false && voice.autoSubmit !== false
      if (!hold && !wake) return inactive
      const route = configuredVoiceRoute(voice)
      let sessionId = null
      let agent = null
      if (route.agent) {
        agent = route.agent
        sessionId = String(agent.id ?? '') || null
      } else if (route.web) {
        sessionId = webVoiceDestination(route.selection, route.web)
        if (sessionId) {
          try { agent = ctx.get('agents')?.get?.(sessionId) ?? null } catch { agent = null }
        }
      }
      if (!sessionId) return inactive
      // A live Agent answers for itself; the tracker covers cold sessions and hosts
      // whose Agent objects carry no readable status.
      const fromAgent = agent ? agentIsRunning(agent) : null
      const running = fromAgent === null ? runningTracker.isRunning(sessionId) : fromAgent
      // Blocked on a permission approval outranks plain running: the indicator swaps
      // its text for "!!申请权限!!" until the answer lands (and lights up even if a
      // status read disagrees about `running`). The gateway's pending-remote-events
      // registry is the authority — the GUI answerer sits in the approval waterfall
      // ahead of any Host listener of ours, so the tracker alone can miss approvals
      // the waterfall never shows us (which is why the poll below exists).
      let gatewayPending = false
      if (!approvalTracker.isPending(sessionId)) {
        try { gatewayPending = hasPendingApproval(ctx.get('typertGateway')?.getPendingRemoteEvents?.(), sessionId) }
        catch { gatewayPending = false }
      }
      const permission = gatewayPending || approvalTracker.isPending(sessionId)
      return { active: permission || running, sessionId, permission }
    } catch {
      return inactive
    }
  }

  /** Broadcast a changed thinking flag to connected pet pages (state carries it for new ones). */
  function publishThinking() {
    const next = voiceThinking()
    if (next.active === lastThinking.active && next.sessionId === lastThinking.sessionId
      && next.permission === lastThinking.permission) return next
    lastThinking = { active: next.active, sessionId: next.sessionId, permission: next.permission }
    broadcast('thinking', next)
    return next
  }

  function noteRunning(sessionId, value) {
    if (sessionId === undefined || sessionId === null || sessionId === '') return
    runningTracker.note(String(sessionId), value)
    publishThinking()
  }

  const selections = selectionsByFiber.get(fiber) ?? { lastActiveId: '', web: createWebSelection() }
  if (fiber) selectionsByFiber.set(fiber, selections)
  try {
    ctx.on('agent/inbox/claimed', payload => {
      const id = String(payload?.agent?.id ?? '')
      if (id) selections.lastActiveId = id
      publishThinking()
    })
  } catch { /* hosts without the agent event feed fall back to creation order */ }

  const webSelection = selections.web
  // A reused selection outlives its fiber; rebind so reports reach this instance.
  webSelection.onChange = () => publishThinking()

  // Mid-task state for the "思考中...." indicator. `api-session/status` is unscoped and
  // covers cold Web-selected sessions; `agent/status` carries the Agent itself as a
  // second feed. Older hosts without either leave the tracker fed only by the Agent
  // objects the destination lookup already reads.
  try {
    ctx.on('api-session/status', (sessionId, isRunning) => noteRunning(sessionId, isRunning))
  } catch { /* no session status feed */ }
  try {
    ctx.on('api-session/removed', sessionId => {
      runningTracker.forget(String(sessionId ?? ''))
      approvalTracker.forget(String(sessionId ?? ''))
      publishThinking()
    })
  } catch { /* no session status feed */ }
  try {
    ctx.on('agent/status', payload => {
      noteRunning(payload?.agent?.id, payload?.status ?? payload?.agent)
    })
  } catch { /* no agent status feed */ }
  try {
    ctx.on('agent/disposed', payload => {
      approvalTracker.forget(String(payload?.agent?.id ?? ''))
      noteRunning(payload?.agent?.id, false)
    })
  } catch { /* no agent status feed */ }
  // Permission approvals blocked on a human answer: while one is in flight for the
  // speech-destination session the indicator swaps its text to "!!申请权限!!". This is
  // a waterfall listener — it observes around `next()` and must never alter or delay
  // the outcome, so every failure path still hands the request straight through.
  try {
    ctx.on('approval/request', async function (req, next) {
      let sessionId = null
      try {
        sessionId = approvalSessionId(req, this)
        if (sessionId) {
          approvalTracker.note(sessionId, 1)
          publishThinking()
        }
      } catch { /* observing must never break the approval itself */ }
      try {
        return await next()
      } finally {
        try {
          if (sessionId) {
            approvalTracker.note(sessionId, -1)
            publishThinking()
          }
        } catch { /* observing must never break the approval itself */ }
      }
    })
  } catch { /* hosts without the approval feed simply never swap the text */ }
  // The waterfall listener above only sees approvals dispatched to Host answerers;
  // GUI approvals are answered by a remote peer ahead of it in the chain, so they
  // never reach us. Poll the gateway's pending registry instead and publish on
  // change (publishThinking dedupes, so an idle second costs one gateway read).
  try {
    ctx.effect(() => {
      const timer = setInterval(() => { try { publishThinking() } catch { /* poll again next tick */ } }, 1000)
      timer.unref?.()
      return () => clearInterval(timer)
    }, 'fish-withu approval poll')
  } catch { /* no effect lifecycle: the waterfall tracker alone remains */ }
  try { runningTracker.syncAgents(rootAgents().roots) } catch { /* sync on first status event instead */ }
  const initialThinking = voiceThinking()
  lastThinking = { active: initialThinking.active, sessionId: initialThinking.sessionId, permission: initialThinking.permission }
  ctx.inject(['connection'], function registerFishSelection(child) {
    registerSelectionReports(child.connection, webSelection)
  })

  function promptRequest(sessionId, text) {
    return {
      requestId: `pet-voice-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sessionId,
      mode: 'queue',
      content: [{ type: 'text', text }],
    }
  }

  async function deliver(agent, text) {
    // The chat view reconciles incoming `user/message` events by the request id the *client* minted,
    // so a message injected straight into the agent shows up to the model but never as a user bubble.
    // Going through the session controller's prompt path — the same one the input box uses — carries
    // that id, so the transcript draws it like anything the user typed.
    let controller = null
    try { controller = ctx.get('sessionController') } catch { controller = null }
    if (controller && typeof controller.prompt === 'function') {
      try {
        await controller.prompt(promptRequest(agent.id, text), AbortSignal.timeout(60000))
        log('info', `voice: sent through the session controller to ${String(agent.id ?? '').slice(0, 8)}`)
        return { ok: true }
      } catch (error) {
        log('warn', `voice: prompt path failed, falling back to followup: ${error && error.message || error}`)
      }
    }
    try {
      await agent.followup({ content: [{ type: 'text', text }], source: { kind: 'user' } })
      log('info', `voice: sent with followup to ${String(agent.id ?? '').slice(0, 8)} (no session controller)`)
      return { ok: true }
    } catch (error) {
      log('warn', `voice: could not reach the conversation: ${error.message}`)
      return { ok: false, reason: String(error.message || error) }
    }
  }

  function configuredVoiceRoute(voice = runtime.snapshot.voice) {
    const target = String(voice?.target || '').trim()
    if (target === FOLLOW_WEB_SELECTION) {
      const controller = ctx.get('sessionController')
      const registry = ctx.get('workspaceRegistry')
      return { selection: webSelection, web: {
        isArchived: id => registry?.archivedSessionIds?.includes(id) === true,
        prompt: typeof controller?.prompt === 'function' ? async (id, content) => {
          await controller.prompt(promptRequest(id, content), AbortSignal.timeout(60000))
          log('info', `voice: sent to the selected Web conversation ${id.slice(0, 8)}`)
        } : null,
      } }
    }
    const { agents, roots } = rootAgents()
    if (!agents) return { reason: '没有 agent 服务' }
    if (!roots.length) return { reason: '当前没有打开的会话' }
    const agent = legacyVoiceDestination(target, selections.lastActiveId, roots)
    return agent ? { agent } : { reason: '选定的会话已关闭，请在设置里重选' }
  }

  /** Preview the destination without creating or resuming an Agent. */
  async function previewVoiceDestination() {
    const voice = runtime.snapshot.voice
    const wake = voice?.wakeEnabled === true && Boolean(voice.wakePhrase?.trim())
    const hold = voice?.enabled !== false && voice?.autoSubmit !== false
    if (!hold && !wake) return { status: 'disabled' }
    const route = configuredVoiceRoute(voice)
    if (route.agent) {
      const { agent } = route
      return { label: conversationLabel(agent.id, agent.session?.header ?? sessionMeta(agent), null, true), wakeOnly: !hold }
    }
    if (!route.web) return { status: 'unavailable' }
    const id = webVoiceDestination(route.selection, route.web)
    if (!id) return { status: 'unavailable' }
    const query = ctx.get('sessionQuery')
    if (typeof query?.observeSession !== 'function') return { status: 'unknown' }
    const signal = AbortSignal.timeout(2500)
    try {
      const observation = await query.observeSession(id, { signal, projectionMode: 'all' })
      try {
        if (observation.header.origin === 'subagent' || route.web.isArchived(id)) return { status: 'unavailable' }
        return { label: conversationLabel(id, observation.header, observation.projections?.values?.title, true), wakeOnly: !hold }
      } finally {
        observation[Symbol.dispose]()
      }
    } catch (error) {
      if (error?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return { status: 'unavailable' }
      throw error
    }
  }

  /** Queue a spoken sentence according to the configured destination policy. */
  async function submitTranscript(text) {
    if (runtime.stopped) return { ok: false, reason: '桌宠正在重启或已停止' }
    const route = configuredVoiceRoute()
    if (route.web) return submitToWebSelection(route.selection, route.web, text)
    if (route.agent) return deliver(route.agent, text)
    return { ok: false, reason: route.reason }
  }

  /** Turn one recorded WAV into text and, unless disabled, into a user message. */
  /**
   * POST one WAV to an OpenAI-compatible transcription endpoint (`/v1/audio/transcriptions` shape:
   * multipart `file` + `model`, optional `language`) and return the text.
   */
  async function transcribeHttp(wav, settings, signal) {
    const raw = String(settings.asrUrl || '').trim()
    if (!raw) throw new Error('语音识别接口地址为空')
    let endpoint
    try { endpoint = new URL(raw) } catch { throw new Error('语音识别接口地址无效') }
    if (endpoint.protocol !== 'http:' && endpoint.protocol !== 'https:') throw new Error('语音识别接口必须是 http 或 https')
    const form = new FormData()
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
    // The model name is optional: DeepSeek's /v1/tools/asr takes only `file`, and rejecting an
    // unknown field there would break a request that is perfectly valid without it.
    const model = String(settings.asrModel || '').trim()
    if (model) form.append('model', model)
    const language = String(settings.language || '').trim()
    if (language && language !== 'auto') form.append('language', language)
    const headers = {}
    // The key comes from the named environment variable when one is configured, otherwise from the
    // DSH credential store (the settings panel can save it there, so nothing lands in settings.json).
    const envName = String(settings.asrApiKeyEnv || '').trim()
    const key = envName ? process.env[envName] : await readAsrKey(ctx.get('credentials'))
    if (key) headers.authorization = `Bearer ${key}`
    return postTranscription(endpoint, form, headers, signal)
  }

  /**
   * The built-in DSH cloud preset: DeepSeek's official ASR endpoint (`/v1/tools/asr`), which takes
   * only the audio file — no model name and no language field. The key is resolved per call from
   * DSH's own `DEEPSEEK_API_KEY` credential reference, so this mode needs no address, model or key
   * typed into the settings panel.
   */
  async function transcribeDeepseek(wav, signal) {
    const resolved = await resolveDeepseekAsrKey(ctx.get('credentials'))
    if (!resolved?.key) {
      throw new Error('没有可用的 DeepSeek 识别密钥：在 DSH 设置中配置 DEEPSEEK_API_KEY 环境变量')
    }
    const form = new FormData()
    form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
    return postTranscription(new URL(DEEPSEEK_ASR_URL), form, { authorization: `Bearer ${resolved.key}` }, signal)
  }

  /**
   * The built-in Qwen preset. The gateway's ASR models are reached through the chat-completions
   * shape rather than a multipart transcription route: the WAV travels as a base64 `input_audio`
   * data URI in the user message, and the transcript comes back as the assistant message content.
   * The key is resolved per call (named env var, the saved credential record, then DSH's
   * `DASHSCOPE_API_KEY` reference); the endpoint itself is fixed by the preset.
   */
  async function transcribeQwen(wav, settings, signal) {
    const resolved = await resolveQwenAsrKey(ctx.get('credentials'), settings.asrApiKeyEnv)
    if (!resolved?.key) {
      throw new Error('没有可用的千问 ASR 密钥：在设置里保存密钥，或配置 DASHSCOPE_API_KEY 环境变量')
    }
    const model = String(settings.qwenAsrModel || '').trim() || QWEN_ASR_DEFAULT_MODEL
    const payload = {
      model,
      stream: false,
      messages: [{
        role: 'user',
        content: [{
          type: 'input_audio',
          input_audio: { data: `data:audio/wav;base64,${Buffer.from(wav).toString('base64')}` },
        }],
      }],
    }
    const response = await fetch(new URL(QWEN_ASR_URL), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${resolved.key}` },
      body: JSON.stringify(payload),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok) {
      const detail = String(result?.error?.message || '').trim().slice(0, 120)
      throw new Error(detail ? `千问 ASR 接口返回 HTTP ${response.status}：${detail}` : `千问 ASR 接口返回 HTTP ${response.status}`)
    }
    const text = transcriptFromChatPayload(result)
    if (!text) throw new Error('千问 ASR 接口没有返回文字')
    return text
  }

  /** POST one transcription form and return the text both endpoint shapes share (`text`/`result`). */
  async function postTranscription(endpoint, form, headers, signal) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: form,
      // A tap-to-cancel abort from the page lands here too, not only the timeout.
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60000)]) : AbortSignal.timeout(60000),
    })
    const payload = await response.json().catch(() => null)
    if (!response.ok) throw new Error(`语音识别接口返回 HTTP ${response.status}`)
    const text = String(payload?.text ?? payload?.result ?? '').trim()
    if (!text) throw new Error('语音识别接口没有返回文字')
    return text
  }

  /** One WAV in, one transcript out: the Host's own speech service, the built-in DeepSeek preset, or the configured HTTP endpoint. */
  async function recognise(wav, settings, signal) {
    if (signal?.aborted) throw new Error('已取消')
    if (settings.asrMode === 'deepseek') return { text: await transcribeDeepseek(wav, signal), seconds: 0 }
    if (settings.asrMode === 'qwen' || settings.asrMode === 'qwen-realtime') return { text: await transcribeQwen(wav, settings, signal), seconds: 0 }
    if (settings.asrMode === 'http') return { text: await transcribeHttp(wav, settings, signal), seconds: 0 }
    const speech = ctx.get('speechToText')
    if (!speech) throw new Error('语音识别没有启用：在插件面板里启用 Voice Input，或把识别方式改成 HTTP 接口')
    const spec = speech.resolve({ audio: new Uint8Array(wav), language: settings.language || 'zh' })
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 60000)
    // The page's tap-to-cancel reaches the recogniser through the request signal.
    const onAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    try {
      const transcript = await speech.transcribe(spec, controller.signal)
      return { text: String(transcript?.text ?? '').trim(), seconds: Number(transcript?.audioSeconds ?? 0) }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  }

  async function transcribeVoice(wav, signal) {
    if (!Buffer.isBuffer(wav) || wav.length < 2048) throw new Error('录音太短，按住再说一次')
    const settings = runtime.snapshot.voice || {}
    const { text, seconds } = await recognise(wav, settings, signal)
    // Cancelled while recognising: the transcript goes nowhere, least of all the conversation.
    if (signal?.aborted) return { text: '', submitted: false, seconds, reason: '已取消', code: 'cancelled' }
    if (!text) return { text: '', submitted: false, seconds, reason: '没听清' }
    // A click or cough in silence comes back as a lone filler syllable; never send that on.
    if (isFillerOnlyTranscript(text)) return { text: '', submitted: false, seconds, reason: '没听清', code: 'filler' }
    if (settings.manualSend === true) return { text, submitted: false, seconds, reason: '手动发送', code: 'manual' }
    if (settings.autoSubmit === false) return { text, submitted: false, seconds, reason: '自动提交已关闭' }
    const sent = await submitTranscript(text)
    return { text, submitted: sent.ok, seconds, reason: sent.reason || '', code: sent.code }
  }

  /** Recognise wake audio locally without submitting. The page applies the matching mode. */
  async function transcribeOnly(wav, signal) {
    if (!Buffer.isBuffer(wav) || wav.length < 2048) return { text: '' }
    try {
      const voice = runtime.snapshot.voice || {}
      const phrase = String(voice.wakePhrase ?? '').trim()
      const { text } = await recognise(wav, { ...voice, asrMode: 'dsh' }, signal)
      return { text, match: matchWakeWord(text, phrase, voice.wakePinyin === true) }
    } catch {
      return { text: '' }
    }
  }

  /** Submit text the recogniser already produced (the wake-word path). */
  async function submitText(body) {
    const text = String(body?.text ?? '').trim()
    if (!text) return { submitted: false, reason: '没有内容' }
    if (isFillerOnlyTranscript(text)) return { submitted: false, reason: '没听清', code: 'filler' }
    const sent = await submitTranscript(text)
    return { submitted: sent.ok, reason: sent.reason || '', code: sent.code }
  }

  const handlers = {
    'tts-credential': ttsCredential,
    'asr-credential': body => manageAsrCredential(ctx.get('credentials'), body),
    'asr-deepseek-status': () => describeDeepseekAsrKey(ctx.get('credentials')),
    state: () => state(),
    hello: body => {
      // The overlay is a second viewer, not the desktop page: it must not make "page ready" true.
      if (body.view !== 'overlay') runtime.pageReady = true
      log('info', `pet page connected (${body.view === 'overlay' ? 'overlay ' : ''}webgl=${body.webgl === true} viewport=${body.viewport ?? '?'})`)
      // A (re)loaded desktop page starts with no bubble; do not leave a stale one on the overlay.
      if (body.view !== 'overlay' && (lastOverlayBubbles.speech || lastOverlayBubbles.voice)) {
        lastOverlayBubbles = { speech: null, voice: null }
        broadcast('overlay-bubble', null)
      }
      return { ok: true }
    },
    // The desktop page mirrors its speech / voice bubble here; every overlay page follows it.
    'overlay-bubble': body => {
      const bubble = overlayBubbleFrom(body)
      lastOverlayBubbles = { ...lastOverlayBubbles, [bubble.kind]: bubble.visible ? bubble : null }
      broadcast('overlay-bubble', bubble)
      return { ok: true }
    },
    'overlay-url': () => ({ url: runtime.server ? `${runtime.server.url}?view=overlay&token=${token}` : '' }),
    say: body => say(body.text, { interrupt: body.interrupt === true, emotion: body.emotion, action: body.action }),
    clear: () => { clear(); return { ok: true } },
    click: () => ({ ok: true }),
    moved: body => { rememberPosition(Number(body.x), Number(body.y)); return { ok: true } },
    settings: body => saveSettings(body.patch ?? {}),
    hidden: () => ({ ok: true }),
    restart: restartRequest.request,
    quit: () => { stopHelper(); return { ok: true } },
    'reset-position': async () => {
      await saveSettings({ position: { x: undefined, y: undefined } })
      await persistPosition(null)
      runtime.helper?.send({ t: 'reset' })
      return state()
    },
    log: body => { log(body.level === 'error' ? 'error' : body.level === 'warn' ? 'warn' : 'info', String(body.m ?? '')); return { ok: true } },
    voice: transcribeVoice,
    wake: transcribeOnly,
    'voice-text': submitText,
    // ---- streaming speech recognition (Qwen3-ASR-Flash-Realtime) -----------
    'asr-stream-open': async body => {
      const id = String(body.id ?? '')
      if (!id) throw new Error('missing stream id')
      const previous = asrStreams.get(id)
      if (previous) { try { previous.cancel() } catch { /* already closed */ } asrStreams.delete(id) }
      const settings = runtime.snapshot.voice || {}
      const resolved = await resolveQwenAsrKey(ctx.get('credentials'), settings.asrApiKeyEnv)
      if (!resolved?.key) throw new Error('No DashScope / Qwen API key is configured for realtime ASR')
      const session = createQwenRealtimeAsr({
        apiKey: resolved.key,
        language: String(settings.language || 'zh'),
        onPartial: text => broadcast('asr-partial', { id, text }),
        onError: error => log('warn', `realtime ASR: ${error && error.message || error}`),
      })
      asrStreams.set(id, session)
      try {
        await session.ready
      } catch (error) {
        asrStreams.delete(id)
        try { session.cancel() } catch { /* already closed */ }
        throw error
      }
      return { ok: true }
    },
    'asr-stream-chunk': body => {
      const session = asrStreams.get(String(body.id ?? ''))
      if (session) session.append(String(body.pcm ?? ''))
      return { ok: true }
    },
    'asr-stream-end': async body => {
      const id = String(body.id ?? '')
      const session = asrStreams.get(id)
      if (!session) throw new Error('realtime ASR stream not found')
      try {
        let timer
        const timeout = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('realtime ASR timed out')), 20000)
          timer.unref?.()
        })
        const text = await Promise.race([session.finish(), timeout])
        clearTimeout(timer)
        return { text: String(text || '').trim() }
      } finally {
        asrStreams.delete(id)
        try { session.cancel() } catch { /* already closed */ }
      }
    },
    'asr-stream-cancel': body => {
      const id = String(body.id ?? '')
      const session = asrStreams.get(id)
      if (session) { asrStreams.delete(id); try { session.cancel() } catch { /* already closed */ } }
      return { ok: true }
    },
    'voice-destination': previewVoiceDestination,
    sessions: () => conversations(),
    tts: httpVoice,
    'preview-action': body => {
      broadcast('preview-action', {
        kind: String(body?.kind ?? 'reset'),
        id: String(body?.id ?? ''),
        file: String(body?.file ?? ''),
        isIdle: body?.isIdle === true,
      })
      return { ok: true }
    },
    live2d: async body => {
      const result = await live2d.run(String(body.action ?? ''), body, {
        save: saveSettings,
        requireAccepted: () => {
          if (!runtime.snapshot.live2d.accepted) throw new Error('Please accept the Live2D licence terms first')
        },
      })
      await refreshLive2d()
      return { ...result, state: state() }
    },
  }
  handlers.live2d.coreFile = () => live2d.coreFile()
  handlers.live2d.modelDir = () => live2d.modelDir()
  handlers.live2d.profile = () => live2d.profileSpec()

  // ---- in-process API for other DSH plugins -------------------------------
  //
  // The game companion (dsh-game-companion) can hand its one-liners to this pet
  // with `petBackend=fish-withu`. Both plugins live in the same Host process, so
  // the companion resolves this service instead of talking to the loopback
  // server, whose per-run token is deliberately not shared with anyone else.
  // `ctx.get('fishWithU')` returns the object below while this plugin is loaded
  // and undefined once it unloads.
  const service = {
    /**
     * Show text in the bubble; same behaviour as `pet_say` and `/desktop-pet`.
     * `emotion` is the per-line voice tone (MiniMax only); it rides with every
     * chunk, so a multi-bubble line keeps one mood.
     */
    say: (text, options = {}) => say(text, {
      interrupt: options.interrupt === true,
      ...(options.emotion ? { emotion: String(options.emotion) } : {}),
      ...(options.action ? { action: String(options.action) } : {}),
      origin: 'game-companion',
    }),
    /** Empty the bubble queue. */
    clear,
    /** Current configuration plus window/voice/page state. */
    status: () => state(),
    /** Whether the speech-destination session is mid-task or blocked on an approval (`{ active, sessionId, permission }`). */
    thinking: () => voiceThinking(),
    /** Start the pet window if it is not running. */
    start,
    show: () => { runtime.helper?.send({ t: 'show' }) },
    hide: () => { runtime.helper?.send({ t: 'hide' }) },
    /** Bring the pet's own settings panel up. */
    async openSettings() {
      await start()
      if (runtime.error) throw new Error(runtime.error)
      await waitForPage()
      runtime.helper?.send({ t: 'clickthrough', v: false })
      broadcast('effect', { name: 'open-settings' })
    },
  }
  if (typeof ctx.provide === 'function') ctx.provide('fishWithU', service)

  // ---- agent tool and slash command ---------------------------------------

  const tool = {
    name: 'pet_say',
    description: 'Show a short message in the Fish with U pet\'s speech bubble, and speak it when the pet\'s voice is enabled. '
      + 'Long text is split into several bubbles shown one after another. '
      + 'Use it when the user asks the pet to say something or wants a brief heads-up on the desktop; do not use it for long explanations.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: { type: 'string', description: 'What the pet should show. Plain text; Markdown is reduced to its words.' },
        interrupt: { type: 'boolean', description: 'Request replacing the current bubble instead of queueing. The pet queues it if bubble interruption protection is enabled.' },
        emotion: {
          type: 'string',
          enum: ['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm'],
          description: 'Voice tone for this line (MiniMax speech only); omit to use the configured tone.',
        },
        action: {
          type: 'string',
          enum: [...STANDARD_ACTIONS],
          description: 'Live2D body/expression action for the whole message, independent from voice tone. Omit for no message-level action.',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          shown: { type: 'boolean' },
          chunks: { type: 'integer' },
          dropped: { type: 'integer' },
        },
        required: ['shown', 'chunks', 'dropped'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.shown ? `The pet shows ${value.chunks} bubble(s)${value.dropped > 0 ? `; ${value.dropped} more were dropped by the queue limit` : ''}.` : 'There was nothing to show.',
      }],
    },
    async execute(args) {
      const text = typeof args?.text === 'string' ? args.text.trim() : ''
      if (!text) throw new Error('pet_say requires non-empty text')
      const result = await say(text, { interrupt: args?.interrupt === true, emotion: args?.emotion, action: args?.action, origin: 'pet_say' })
      return { shown: result.shown, chunks: result.chunks, dropped: result.dropped }
    },
  }

  const commandHandler = async invocation => {
    const raw = invocation.rawInput.trim()
    const word = raw.split(/\s+/)[0]?.toLowerCase() ?? ''
    try {
      switch (word) {
        case '':
          return { kind: 'error', text: 'Usage: /desktop-pet <text> | show | hide | restart | clear | status | settings' }
        case 'show':
          await start()
          if (runtime.error) throw new Error(runtime.error)
          return { kind: 'success', text: 'The pet window is shown.' }
        case 'restart':
          restartRequest.request()
          return { kind: 'success', text: 'Fish with U restart requested. Existing DSH conversations are unaffected.' }
        case 'hide':
          runtime.helper?.send({ t: 'hide' })
          return { kind: 'success', text: 'The pet window is hidden. Use /desktop-pet show to bring it back.' }
        case 'clear':
          clear()
          return { kind: 'success', text: 'The bubble queue is cleared.' }
        case 'settings':
          await start()
          if (runtime.error) throw new Error(runtime.error)
          await waitForPage()
          runtime.helper?.send({ t: 'clickthrough', v: false })
          broadcast('effect', { name: 'open-settings' })
          return { kind: 'success', text: 'The pet settings panel is open.' }
        case 'status': {
          const current = state()
          const model = current.status.live2d.model ? current.status.live2d.modelName : 'built-in'
          return {
            kind: 'success',
            text: `running=${current.status.running} ready=${current.status.ready} model=${model} voice=${current.config.tts.mode}`
              + (current.status.error ? ` error=${current.status.error}` : ''),
          }
        }
        default: {
          const result = await say(raw)
          return { kind: 'success', text: `The pet shows ${result.chunks} bubble(s).` }
        }
      }
    } catch (error) {
      return { kind: 'error', text: String(error && error.message || error) }
    }
  }

  ctx.effect(() => ctx.inject(['tools'], child => child.tools.register(tool)), 'fish-withu tool')
  ctx.effect(() => ctx.inject(['commands'], child => child.commands.register({
    name: 'desktop-pet',
    description: 'Show text in the Fish with U bubble (or: show, hide, restart, clear, status, settings)',
    input: { hint: '<text> | show | hide | restart | clear | status | settings' },
    handler: commandHandler,
  })), 'fish-withu command')

  // ---- lifecycle ----------------------------------------------------------

  const showOnStart = showAfterRestart.delete(fiber)
  ctx.effect(() => {
    void settingsWrite.then(async () => {
      if (runtime.stopped) return
      await refreshLive2d()
      if (runtime.snapshot.enabled || showOnStart) await start()
    }).catch(error => log('warn', `pet initialization failed: ${error.message}`))
    return async () => {
      runtime.stopped = true
      restartRequest.dispose()
      const helper = runtime.helper
      runtime.helper = null
      await Promise.allSettled([helper?.stop(), helperClosing, positionWrite, settingsWrite, runtime.starting])
      await runtime.server?.close()
    }
  }, 'fish-withu window')
}
