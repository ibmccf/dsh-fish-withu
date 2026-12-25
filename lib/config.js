// Plugin configuration. Every leaf is volatile: saving a setting updates the
// running plugin in place instead of restarting it (and the pet window).
import z from '@deepseek-ai/schemastery'

const number = (value, min, max, step = 1) => z.number().min(min).max(max).step(step).default(value).volatile()
const boolean = value => z.boolean().default(value).volatile()
const text = value => z.string().default(value).volatile()

export const Config = z.object({
  /** Show the pet window when the plugin starts. */
  enabled: boolean(true),
  /** Interface language of the pet window and its settings panel. */
  language: z.union(['zh', 'en']).default('zh').volatile(),
  /**
   * Pet size multiplier. 1.0 is a 480 px box; the ceiling that actually applies is the height of the
   * screen's work area, so the pet's own settings panel ends its slider there and aligns a larger
   * stored value down. This range is only the sanity bound a hand-edited config is held to.
   */
  scale: number(1, 0.5, 5, 0.05),
  /** Window opacity. */
  opacity: number(1, 0.2, 1, 0.05),
  /** Keep the pet above every other window. */
  topmost: boolean(true),
  /** Let every click pass through the pet (locks dragging and clicking). */
  clickThrough: boolean(false),
  /** Play the "pop" sound when the pet is clicked. */
  clickSound: boolean(true),
  /** Volume of click sounds and voice, 0–1. */
  soundVolume: number(0.6, 0, 1, 0.05),
  /** Maximum characters in one bubble; longer text is split and queued. */
  bubbleMaxChars: number(28, 8, 120),
  /** How long each character stays on screen, in milliseconds. */
  bubbleMsPerChar: number(120, 40, 600, 10),
  /** Minimum time one bubble stays on screen, in milliseconds. */
  bubbleMinMs: number(1400, 400, 20000, 100),
  bubble: z.object({
    /** Draw bubbles inside the pet window (above the model / on the chest) instead of separate native windows, so OBS Window Capture sees them. Reserves a strip above the model. */
    inWindow: boolean(false),
    /** Gap from the chosen edge, in pixels. */
    offsetX: number(0, 0, 200),
    /** Gap from the top of the pet window, in pixels. */
    offsetY: number(146, 0, 200),
    /** `center`, `left` or `right` of the pet window. */
    align: z.union(['center', 'left', 'right']).default('center').volatile(),
    /** Text size in pixels. */
    fontSize: number(14, 9, 32, 0.5),
    /** Font family; empty keeps the default UI font. */
    fontFamily: text(''),
    /** Text colour; empty keeps the theme colour. */
    color: text(''),
    /** Bubble background; empty keeps the theme surface. */
    background: text(''),
    /** Longest text one bubble shows before it is shortened with an ellipsis. */
    maxChars: number(300, 40, 2000),
    /** Where her own speech appears: anchor 0 = top of the model, 1 = bottom. */
    speech: z.object({
      /** Keep the current output bubble and queue new speech even when it requests interruption. */
      preventInterrupt: boolean(true),
      /** Seconds before a timed clip ends to preview the next segment of the same message. */
      leadSeconds: number(0.1, 0, 2, 0.1),
      /** Seconds after the bubble text is fully shown to let lingering speech finish before cutting to the next line; 0 cuts as soon as the text completes. */
      overrunSeconds: number(5, 0, 60, 0.5),
      /** Vertical anchor inside the model box; 0 puts it above her head. */
      anchor: number(0, -0.5, 1.5, 0.01),
      /** Horizontal nudge from the model centre, in pixels. */
      offsetX: number(0, -400, 400, 1),
      /** Vertical nudge, in pixels. */
      offsetY: number(0, -400, 400, 1),
    }),
    /** Where the microphone transcript appears: the chest by default. */
    voice: z.object({
      anchor: number(0.64, -0.5, 1.5, 0.01),
      offsetX: number(0, -400, 400, 1),
      offsetY: number(0, -400, 400, 1),
      /** Longest input-bubble text before it is shortened with an ellipsis. */
      maxChars: number(300, 20, 2000),
    }),
  }),
  /** Maximum number of bubbles kept from one message. */
  // Per-message bubbles. 12 x 28 characters silently cut a 500+ character reply;
  // 40 covers the long player questions (up to ~1100 chars) seen in reviews.
  queueMax: number(40, 1, 60),
  tts: z.object({
    /** `off`, `sapi` (Windows voices, offline) or `http` (OpenAI-compatible speech endpoint). */
    mode: z.union(['off', 'sapi', 'http', 'minimax', 'azure']).default('off').volatile(),
    /** SAPI voice name, or the voice id sent to the HTTP endpoint. */
    voice: text(''),
    /** Speaking speed multiplier. */
    rate: number(1, 0.5, 2, 0.05),
    /** Voice volume, 0–4. The clip is normalised first, so 1 is already full-scale speech. */
    volume: number(1, 0, 4, 0.05),
    /** HTTP endpoint that accepts `{model, input, voice, speed, response_format}` and returns audio. */
    url: text(''),
    /** Model sent to the HTTP endpoint. */
    model: text('tts-1'),
    /** Name of the environment variable holding the endpoint's API key. */
    apiKeyEnv: text(''),
    /** MiniMax speech model and optional GroupId. */
    groupId: text(''),
    /** Voice tone sent to MiniMax (`happy`, `sad`, `angry`, `fearful`, `disgusted`, `surprised`, `neutral`); empty keeps the voice's own default. */
    emotion: text(''),
    /** MiniMax HD only: semitone pitch shift sent as `voice_setting.pitch` (-12..12). */
    pitch: number(0, -12, 12, 1),
    /** MiniMax HD only: `voice_modify.pitch` (-100..100, deeper..brighter); 0 is omitted. */
    modifyPitch: number(0, -100, 100, 1),
    /** MiniMax HD only: `voice_modify.intensity` (-100..100, softer..stronger); 0 is omitted. */
    modifyIntensity: number(0, -100, 100, 1),
    /** MiniMax HD only: `voice_modify.timbre` (-100..100, richer..crisper); 0 is omitted. */
    modifyTimbre: number(0, -100, 100, 1),
    /** MiniMax HD only: send `text_normalization_mode: "quality"` (non-streaming only). */
    textNormQuality: boolean(false),
    /** MiniMax HD only: request word-level subtitles and align the bubble reveal to them. */
    subtitle: boolean(false),
    /** MiniMax only: request the audio as a PCM stream and play it while it is still being synthesized. */
    stream: boolean(false),
  }),
  /** Let the window sit partly outside the screen so the pet can reach an edge. */
  allowOffscreen: boolean(false),
  /**
   * Drop WS_EX_TOOLWINDOW so window enumerators (OBS's Window Capture list) can see the pet.
   * OBS filters tool windows out; its "Modern (WGC)" capture method keeps the alpha, so
   * transparency still works. Off keeps the window hidden from that list.
   */
  obsCapture: boolean(false),
  live2d: z.object({
    /** The user accepted Live2D's licence terms; required before downloading anything. */
    accepted: boolean(false),
    /** Path to `live2dcubismcore.min.js`, or the folder that contains it. */
    corePath: text(''),
    /** Path to a `*.model3.json` file, or the folder that contains it. */
    modelPath: text(''),
    /** Optional override path to a pluggable Live2D profile (`*.pet.json` / `pet-profile.json`), or a folder containing it. */
    profilePath: text(''),
    /** When true, passing `emotion` without `action` also triggers the matching Live2D action; default off keeps tone and motion separate. */
    autoActionFromEmotion: boolean(false),
    /** Extra scale applied to the Live2D model inside the pet box. */
    scale: number(1, 0.3, 3, 0.05),
    /** Vertical offset of the model as a fraction of the pet box. */
    offsetY: number(0, -0.9, 0.9, 0.02),
    /** Keep the chest clothing on in every pose and motion (`Exp3/胸口衣服`, Clothes3 = 1). */
    chestClothes: boolean(true),
    /** Keep the big steel basin on (`Exp3/钢盆`, key10 = 1); off leaves it to cues and the rig. */
    steelBasin: boolean(false),
    /** Switch to the long skirt (`Exp3/裙子切换`, Clothes1 = -1); off restores the default skirt. */
    longSkirt: boolean(true),
    /** Body type (`Exp3/默认体型·体型1·体型2` are Clothes2 = 0 / 0.4 / 1). */
    bodyType: z.union(['default', 'type1', 'type2']).default('type2').volatile(),
    /** Clip the window to her silhouette so touch input falls through the transparent area (region mask). */
    touchMask: boolean(true),
    /** Match the drawing buffer to the displayed size (smaller buffer when the pet is shrunk, full sharpness when grown back); off keeps the fixed oversized buffer. */
    dynamicResolution: boolean(true),
    /** Draw a solid-colour silhouette outline around the Live2D model. */
    outlineEnabled: boolean(false),
    /** Outline thickness in displayed CSS pixels (0–12). */
    outlineWidth: number(2, 0, 12, 0.5),
    /** Solid outline colour (`#rrggbb`). */
    outlineColor: text('#ffffff'),
    /** Crossfade parameter transitions when switching motions or actions. */
    motionTransition: boolean(false),
  }),
  physics: z.object({
    /** How far the body lags behind a drag, in degrees. */
    swayAmount: number(0, 0, 30, 0.5),
    /** Spring stiffness of the settle-back after a drag, 40 (soft) to 260 (snappy). */
    swayStiffness: number(100, 40, 260, 5),
    /** Damping of that spring, 4 (long wobble) to 30 (quick settle). */
    swayDamping: number(9, 4, 30, 1),
    /** Idle breathing amplitude fed to the rig's physics. */
    breath: number(3.9, 0, 6, 0.1),
    /** Idle body drift amplitude fed to the rig's physics. Superseded by `idleSway`; kept for saved settings. */
    drift: number(1.2, 0, 6, 0.1),
    /** Idle sway strength, 0 stops the standing sway entirely. */
    idleSway: number(0.4, 0, 3, 0.1),
    /** Head turn toward a nearby cursor, in degrees. */
    gaze: number(0.4, 0, 6, 0.1),
    /** How much of that gaze the head takes: 0 keeps the head still (eyes only), 1 is ±4° yaw. */
    headFollow: number(4.4, 0, 6, 0.1),
    /** How far the mouth opens while speaking, 0–1 of the rig's range. */
    mouthAmp: number(0.65, 0, 1, 0.05),
    /** Apply gentle wind forces to Cubism physics chains (hair, ribbons, clothes). */
    windEnabled: boolean(false),
    /** Base horizontal wind strength fed to Cubism physics (0–1.5). */
    windStrength: number(0.35, 0, 1.5, 0.05),
    /** Gust fluctuation amplitude layered on top of the base wind (0–1). */
    windGust: number(0.5, 0, 1, 0.05),
    /** Horizontal wind direction: `right` (+X) or `left` (-X). */
    windDirection: z.union(['right', 'left']).default('right').volatile(),
    /** Multiplier for wind gust cycle speed (0.2–3; 1 is ~8s per gust). */
    windFrequency: number(1, 0.2, 3, 0.1),
  }),
  /** Press-and-hold speech input: hold the pet, speak, release to transcribe and send. */
  voice: z.object({
    /** Enable press-and-hold recording. */
    enabled: boolean(true),
    /** Fixed Session id, empty for recent activity, or `@web-selected` to follow Web selection. */
    target: text(''),
    /** Microphone device id to record from; empty uses the system default. */
    deviceId: text(''),
    /** Recognition language hint: `auto`, `zh`, `en`, `yue`, `ja` or `ko`. */
    language: text('zh'),
    /** Where speech is transcribed: `dsh` uses the Host's speech service, `deepseek` is the built-in DSH cloud preset (DeepSeek ASR, key from the `DEEPSEEK_API_KEY` credential reference), `qwen` is the built-in Qwen ASR preset (chat-completions shape, gateway key from the credential record), `http` posts to your own endpoint. */
    asrMode: z.union(['dsh', 'deepseek', 'qwen', 'qwen-realtime', 'http']).default('dsh').volatile(),
    /** Qwen ASR model sent by the built-in `qwen` mode; the gateway address itself is fixed by the preset. */
    qwenAsrModel: text('qwen3-asr-flash'),
    /** OpenAI-compatible transcription endpoint (multipart `file` + `model`), used when `asrMode` is `http`. */
    asrUrl: text(''),
    /** Model name sent to that endpoint. */
    asrModel: text('whisper-1'),
    /** Name of the environment variable holding the endpoint's API key (sent as a bearer token). */
    asrApiKeyEnv: text(''),
    /** Send the transcript into the active conversation instead of only showing it. */
    autoSubmit: boolean(true),
    /** Show the recognized transcript with a Send button in the chest bubble; nothing is sent until clicked. */
    manualSend: boolean(false),
    /** Allow starting voice input while she is speaking. Off waits until the speech ends. */
    allowWhileTalking: boolean(true),
    /** Pause her speech (mute) while the microphone is recording; resumes when the input ends. */
    muteWhileInput: boolean(true),
    /** Wave “思考中....” in front of the model while the speech destination session is mid-task. */
    showThinking: boolean(true),
    /** Placement and appearance of the “思考中....” wave (the collapsible group in the panel). */
    thinking: z.object({
      /** Wave text; empty keeps the localized default (“思考中....” / “Thinking....”). */
      text: text(''),
      /** Wave text while the destination waits on a permission approval; empty keeps the localized default. */
      permissionText: text(''),
      /** Vertical anchor inside the model box; 0 above her head, 1 at her feet. */
      anchor: number(0.42, -0.5, 1.5, 0.01),
      /** Horizontal nudge from the anchored centre, in pixels. */
      offsetX: number(0, -400, 400, 1),
      /** Vertical nudge from the anchor, in pixels. */
      offsetY: number(0, -400, 400, 1),
      /** Font size in pixels; 0 scales with the pet box. */
      fontSize: number(0, 0, 64, 0.5),
      /** Font family; empty keeps the default UI font. */
      fontFamily: text(''),
      /** Text colour; empty keeps the theme colour. */
      color: text(''),
      /** Halo thickness (描边) in pixels; 0 draws no outline. */
      outlineWidth: number(3, 0, 12, 0.5),
      /** Halo colour; empty keeps the bubble colour. */
      outlineColor: text(''),
    }),
    /** How long the press must be held before listening starts, in milliseconds. */
    holdMs: number(400, 200, 1500, 50),
    /** Tap the pet during speech input or recognition to cancel that input. */
    cancelOnClick: boolean(true),
    /** Experimental wake word: kept listening for this phrase; empty turns the feature off. */
    wakePhrase: text(''),
    /** Also match Mandarin pinyin syllables, ignoring tones. */
    wakePinyin: boolean(false),
    /** Require the entire utterance, bounded by quiet, to be the wake word. */
    wakeStandalone: boolean(false),
    /** Master switch for the wake word. Off keeps the microphone closed until you hold the pet. */
    wakeEnabled: boolean(false),
    /** How long the wake word waits for something worth sending before it gives up, in milliseconds. */
    wakeIdleMs: number(3000, 1000, 15000, 250),
    /** Shown in a bubble (and spoken when TTS is on) the moment listening starts; empty stays quiet. */
    cue: text('我在听，你说吧'),
    /** How far she leans forward while listening, in `LeanInput` units (0 keeps her upright). */
    lean: number(14, 0, 30, 1),
  }),
  /** Saved window position (top-left corner, in logical pixels); absent means the default corner. */
  position: z.object({
    x: z.number().volatile(),
    y: z.number().volatile(),
  }),
})

const read = ref => (ref && typeof ref.get === 'function' ? ref.get() : ref)

/** Snapshot the current values of every volatile field into plain JSON. */
export function readConfig(config) {
  return {
    enabled: read(config.enabled) ?? true,
    language: read(config.language) ?? 'zh',
    scale: read(config.scale) ?? 1,
    opacity: read(config.opacity) ?? 1,
    topmost: read(config.topmost) ?? true,
    clickThrough: read(config.clickThrough) ?? false,
    clickSound: read(config.clickSound) ?? true,
    soundVolume: read(config.soundVolume) ?? 0.6,
    bubbleMaxChars: read(config.bubbleMaxChars) ?? 28,
    bubbleMsPerChar: read(config.bubbleMsPerChar) ?? 120,
    bubbleMinMs: read(config.bubbleMinMs) ?? 1400,
    bubble: {
      inWindow: read(config.bubble.inWindow) ?? false,
      offsetX: read(config.bubble.offsetX) ?? 0,
      offsetY: read(config.bubble.offsetY) ?? 146,
      align: read(config.bubble.align) ?? 'center',
      fontSize: read(config.bubble.fontSize) ?? 14,
      fontFamily: read(config.bubble.fontFamily) ?? '',
      color: read(config.bubble.color) ?? '',
      background: read(config.bubble.background) ?? '',
      maxChars: read(config.bubble.maxChars) ?? 300,
      speech: {
        preventInterrupt: read(config.bubble.speech.preventInterrupt) ?? true,
        leadSeconds: read(config.bubble.speech.leadSeconds) ?? 0.1,
        overrunSeconds: read(config.bubble.speech.overrunSeconds) ?? 5,
        anchor: read(config.bubble.speech.anchor) ?? 0,
        offsetX: read(config.bubble.speech.offsetX) ?? 0,
        offsetY: read(config.bubble.speech.offsetY) ?? 0,
      },
      voice: {
        anchor: read(config.bubble.voice.anchor) ?? 0.64,
        offsetX: read(config.bubble.voice.offsetX) ?? 0,
        offsetY: read(config.bubble.voice.offsetY) ?? 0,
        maxChars: read(config.bubble.voice.maxChars) ?? 300,
      },
    },
  queueMax: read(config.queueMax) ?? 40,
    tts: {
      mode: read(config.tts.mode) ?? 'off',
      voice: read(config.tts.voice) ?? '',
      rate: read(config.tts.rate) ?? 1,
      volume: read(config.tts.volume) ?? 0.8,
      url: read(config.tts.url) ?? '',
      model: read(config.tts.model) ?? 'tts-1',
      apiKeyEnv: read(config.tts.apiKeyEnv) ?? '',
      groupId: read(config.tts.groupId) ?? '',
      emotion: read(config.tts.emotion) ?? '',
      pitch: read(config.tts.pitch) ?? 0,
      modifyPitch: read(config.tts.modifyPitch) ?? 0,
      modifyIntensity: read(config.tts.modifyIntensity) ?? 0,
      modifyTimbre: read(config.tts.modifyTimbre) ?? 0,
      textNormQuality: read(config.tts.textNormQuality) ?? false,
      subtitle: read(config.tts.subtitle) ?? false,
      stream: read(config.tts.stream) ?? false,
    },
    live2d: {
      accepted: read(config.live2d.accepted) ?? false,
      corePath: read(config.live2d.corePath) ?? '',
      modelPath: read(config.live2d.modelPath) ?? '',
      profilePath: read(config.live2d.profilePath) ?? '',
      autoActionFromEmotion: read(config.live2d.autoActionFromEmotion) ?? false,
      scale: read(config.live2d.scale) ?? 1,
      offsetY: read(config.live2d.offsetY) ?? 0,
      chestClothes: read(config.live2d.chestClothes) ?? true,
      steelBasin: read(config.live2d.steelBasin) ?? false,
      longSkirt: read(config.live2d.longSkirt) ?? true,
      bodyType: read(config.live2d.bodyType) ?? 'type2',
      touchMask: read(config.live2d.touchMask) ?? true,
      dynamicResolution: read(config.live2d.dynamicResolution) ?? true,
      outlineEnabled: read(config.live2d.outlineEnabled) ?? false,
      outlineWidth: read(config.live2d.outlineWidth) ?? 2,
      outlineColor: read(config.live2d.outlineColor) ?? '#ffffff',
      motionTransition: read(config.live2d.motionTransition) ?? false,
    },
    position: {
      x: read(config.position.x) ?? null,
      y: read(config.position.y) ?? null,
    },
    voice: {
      enabled: read(config.voice?.enabled) ?? true,
      target: read(config.voice?.target) ?? '',
      deviceId: read(config.voice?.deviceId) ?? '',
      language: read(config.voice?.language) ?? 'zh',
      asrMode: ['dsh', 'deepseek', 'qwen', 'qwen-realtime', 'http'].includes(read(config.voice?.asrMode)) ? read(config.voice?.asrMode) : 'dsh',
      qwenAsrModel: read(config.voice?.qwenAsrModel) ?? 'qwen3-asr-flash',
      asrUrl: read(config.voice?.asrUrl) ?? '',
      asrModel: read(config.voice?.asrModel) ?? 'whisper-1',
      asrApiKeyEnv: read(config.voice?.asrApiKeyEnv) ?? '',
      autoSubmit: read(config.voice?.autoSubmit) ?? true,
      manualSend: read(config.voice?.manualSend) ?? false,
      allowWhileTalking: read(config.voice?.allowWhileTalking) ?? true,
      muteWhileInput: read(config.voice?.muteWhileInput) ?? true,
      showThinking: read(config.voice?.showThinking) ?? true,
      thinking: {
        text: read(config.voice?.thinking?.text) ?? '',
        permissionText: read(config.voice?.thinking?.permissionText) ?? '',
        anchor: read(config.voice?.thinking?.anchor) ?? 0.42,
        offsetX: read(config.voice?.thinking?.offsetX) ?? 0,
        offsetY: read(config.voice?.thinking?.offsetY) ?? 0,
        fontSize: read(config.voice?.thinking?.fontSize) ?? 0,
        fontFamily: read(config.voice?.thinking?.fontFamily) ?? '',
        color: read(config.voice?.thinking?.color) ?? '',
        outlineWidth: read(config.voice?.thinking?.outlineWidth) ?? 3,
        outlineColor: read(config.voice?.thinking?.outlineColor) ?? '',
      },
      holdMs: read(config.voice?.holdMs) ?? 400,
      cancelOnClick: read(config.voice?.cancelOnClick) ?? true,
      wakePhrase: read(config.voice?.wakePhrase) ?? '',
      wakePinyin: read(config.voice?.wakePinyin) ?? false,
      wakeStandalone: read(config.voice?.wakeStandalone) ?? false,
      wakeEnabled: read(config.voice?.wakeEnabled) ?? false,
      wakeIdleMs: read(config.voice?.wakeIdleMs) ?? 3000,
      cue: read(config.voice?.cue) ?? '',
      lean: read(config.voice?.lean) ?? 14,
    },
    allowOffscreen: read(config.allowOffscreen) ?? false,
    obsCapture: read(config.obsCapture) ?? false,
    physics: {
      swayAmount: read(config.physics.swayAmount) ?? 0,
      swayStiffness: read(config.physics.swayStiffness) ?? 100,
      swayDamping: read(config.physics.swayDamping) ?? 9,
      breath: read(config.physics.breath) ?? 3.9,
      drift: read(config.physics.drift) ?? 1.2,
      idleSway: read(config.physics.idleSway) ?? 0.4,
      gaze: read(config.physics.gaze) ?? 0.4,
      headFollow: read(config.physics.headFollow) ?? 4.4,
      mouthAmp: read(config.physics.mouthAmp) ?? 0.65,
      windEnabled: read(config.physics.windEnabled) ?? false,
      windStrength: read(config.physics.windStrength) ?? 0.35,
      windGust: read(config.physics.windGust) ?? 0.5,
      windDirection: read(config.physics.windDirection) === 'left' ? 'left' : 'right',
      windFrequency: read(config.physics.windFrequency) ?? 1,
    },
  }
}

/** Recursively merge a settings patch into a raw config object; `undefined` removes a key. */
export function mergeConfig(target, patch) {
  for (const [key, value] of Object.entries(patch ?? {})) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const existing = target[key]
      target[key] = mergeConfig(existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {}, value)
    } else if (value === undefined) {
      delete target[key]
    } else {
      target[key] = value
    }
  }
  return target
}
