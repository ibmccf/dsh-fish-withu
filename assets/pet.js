/* Fish with U page.
 *
 * The plugin (DSH Host) owns state and serves this page over loopback; the
 * native host process owns the window. The page is a renderer: it draws the
 * pet, plays the bubble queue, and forwards window-level requests.
 *
 *   page -> plugin : fetch('api/...')            (text, settings, TTS audio)
 *   plugin -> page : EventSource('api/events')   (state, say, clear)
 *   page -> host   : window.chrome.webview.postMessage(JSON)  (move, hit, speak)
 *   host -> page   : window.chrome.webview 'message' event    (voices, speech-end, folder)
 */
import { createWakeUtterance, WAKE_WINDOW_MS, wakeWindow } from './wake-audio.js'
import { createMicMeter } from './mic-meter.js'
import { dropSpeechBatch, isBubbleLeadWindow, isSpeechOverrun, nextSpeechSegment, prepareSpeechBatch } from './bubble-queue.js'
import { createSpeechLookahead } from './speech-lookahead.js'
import { createPcm16Decoder, encodePcmWav } from './pcm-stream.js'
import { createBubbleReveal, subtitleSteps } from './bubble-reveal.js'
import { normalizeThinkingStyle, thinkingFontSize, thinkingTextShadow } from './thinking-style.js'
import { cancelOnClickEnabled, voiceCancelTarget } from './voice-cancel.js'
import { gateSpeechSamples } from './voice-gate.js'
import { formatHistoryTime, messageHistoryText, pushBubbleHistory } from './bubble-history.js'
import { LIVE2D_CANVAS, applyTextureFiltering, bufferResolution, dynamicResolutionEnabled, fullBufferSize, normalizeDpr, resolveBufferStep, steppedBufferSize } from './live2d-resolution.js'
import { DEFAULT_OUTLINE_COLOR, DEFAULT_OUTLINE_WIDTH, OUTLINE_FRAGMENT_SHADER, OUTLINE_WIDTH_MAX, OUTLINE_WIDTH_MIN, normalizeOutlineStyle, outlineActive, outlineFitPadding, outlineLogicalWidth, parseHexColor } from './live2d-outline.js'
import { beginMotionTransition, clearMotionTransition, createMotionTransition, stepMotionTransition } from './motion-transition.js'
import { DEFAULT_PHYSICS, normalizeActionId, resolveActionSpec, resolveToggleValue } from './pet-actions.js'
import { overlayPetBox } from './overlay-layout.js'
import { copyTextToClipboard } from './clipboard.js'
import { uploadHostAudio, wavFromSamples } from './host-speech.js'
import { BUBBLE_HEADROOM_FRACTION, bubbleHeadroom, clampBubbleTop, inWindowBubblePlacement, windowSizeForBox } from './bubble-window.js'

(() => {
  'use strict'

  const params = new URLSearchParams(location.search)
  const settingsWindow = params.get('view') === 'settings'
  if (settingsWindow) document.body.classList.add('native-settings')
  const historyWindow = params.get('view') === 'history'
  if (historyWindow) document.body.classList.add('history-view')
  // OBS browser-source overlay: display only (pet, speech bubble, transcript); no audio, no input.
  const overlayWindow = params.get('view') === 'overlay'
  if (overlayWindow) document.body.classList.add('overlay-view')
  const token = params.get('token') || ''
  const bridge = window.chrome && window.chrome.webview ? window.chrome.webview : null
  const $ = id => document.getElementById(id)
  const els = {
    wrap: $('pet-wrap'), sprite: $('sprite'), canvas: $('live2d'), bubble: $('bubble-card'),
    bubbleText: $('bubble-text'), bubbleMore: $('bubble-more'), menu: $('menu'), panel: $('panel'),
    voiceBubble: $('voice-bubble'), voiceBubbleText: $('voice-bubble-text'), voiceSend: $('voice-send'),
    voiceCancel: $('voice-cancel'), voiceActions: $('voice-actions'), voiceMic: $('voice-mic'),
    voiceInput: $('voice-input'), voiceStatus: $('voice-status'),
    thinking: $('thinking'), thinkingText: $('thinking-text'),
    history: $('history'), historyList: $('history-list'), historyTitle: $('history-title'), historyClose: $('history-close'),
  }

  const BASE = 240
  /** Internal render resolution of the pet canvas; the CSS box scales it. */
  const CANVAS = LIVE2D_CANVAS
  const DRAG_THRESHOLD = 5

  const TEXT = {
    zh: {
      settings: '设置', hide: '隐藏桌宠', restart: '重启桌宠', quit: '退出桌宠', saySomething: '说点什么…',
      history: '气泡历史记录', historyEmpty: '暂无记录',
      skipMessage: '跳过本次对话',
      restartStarting: '正在重启桌宠…', restartFailed: '无法重启桌宠：{e}',
      menuVoiceTarget: '语音预计发送到', menuVoiceWakeTarget: '唤醒语音预计发送到',
      menuVoiceLoading: '正在查询…', menuVoiceUnavailable: '无可用会话', menuVoiceDisabled: '未开启语音发送', menuVoiceUnknown: '暂无法查询',
      title: '桌宠设置', close: '关闭', apply: '完成',
      sAppearance: '外观', scale: '大小', opacity: '不透明度', topmost: '始终置顶', clickThrough: '鼠标穿透（锁定）',
      sBubble: '气泡', bubbleMaxChars: '每段字数', bubbleMsPerChar: '每字停留 (ms)',
      bubbleAlign: '水平位置', alignCenter: '居中', alignLeft: '靠左', alignRight: '靠右',
      sBubbleOut: '输出气泡（她说话，位于头顶）', sBubbleIn: '输入气泡（麦克风，位于胸前）',
      preventBubbleInterrupt: '气泡防打断', preventBubbleInterruptNote: '开启后，新消息按顺序等待当前气泡显示和播报结束。',
      bubbleLeadSeconds: '提前切换时间（秒）', bubbleLeadNote: '0 为关闭。只在同一条长消息内提前显示下一泡，不截断语音；适用于 HTTP / MiniMax，系统语音不提前。',
      bubbleOverrunSeconds: '文字完语音超时（秒）', bubbleOverrunNote: '气泡文字全部显示后，语音再超过这个秒数还没结束，就掐掉语音切下一句。0 表示文字显示完立即切换。',
      bubbleLeadNeedsReload: '当前运行的插件还不支持此设置。请完全退出并重新打开 DSH（不是只点「重启桌宠」）。',
      bubbleLeadNotSaved: '提前切换时间未保存：桌宠没有确认新值，请重试。',
      micWaitForSpeech: '桌宠正在播报，等播完后再按住说话。', ttsQueued: '试听已提交到桌宠队列。',
      bubbleAnchor: '垂直位置', bubbleAnchorNote: '0 表示头顶，1 表示脚下。',
      bubbleOffsetX: '左右偏移 (px)', bubbleOffsetY: '距顶部 (px)', bubbleFontSize: '字号 (px)',
      bubbleVoiceMaxChars: '输入气泡字数上限',
      bubbleFont: '字体', fontDefault: '默认', bubbleColor: '文字颜色', bubbleBg: '气泡背景色',
      sSound: '音效', clickSound: '点击时播放"啵"', soundVolume: '音效音量',
      sVoice: '语音 (TTS)', ttsMode: '模式', ttsOff: '关闭', ttsSapi: '系统语音（离线）', ttsHttp: 'HTTP 接口',
      ttsVoice: '音色', ttsDefaultVoice: '默认', ttsRate: '语速', ttsVolume: '音量',
      ttsUrl: '接口地址 (POST)', ttsModel: '模型', ttsVoiceId: '音色 ID', ttsKeyEnv: 'API Key 环境变量', ttsGroupId: 'GroupId',
      ttsPitch: '音高 pitch', ttsPitchNote: '-12~12 的半音偏移，0 为原声。',
      ttsModifyPitch: '效果·低沉/明亮', ttsModifyIntensity: '效果·柔和/力量', ttsModifyTimbre: '效果·磁性/清脆',
      ttsModifyNote: 'MiniMax 声音效果器滑杆，0 为原声、不发送该项。',
      ttsTextNorm: '高质量归一化', ttsTextNormNote: '数字、日期等朗读更准，延迟略高；仅 HD 非流式生效。',
      ttsSubtitle: '字幕时间戳', ttsSubtitleNote: '请求词级时间戳，让气泡文字跟语音对齐；仅 HD。',
      ttsStream: '流式生成（边合成边播）', ttsStreamNote: '文字仍一次完整提交，音频分片到达就播放；流式时不发送 HD 音色修饰、字幕对齐和高质量归一化。',
      ttsGroupIdNote: 'MiniMax GroupId，可留空。',
      ttsEmotion: '情绪', ttsEmotionDefault: '跟随音色默认', ttsEmotionHappy: '开心', ttsEmotionSad: '悲伤', ttsEmotionAngry: '生气',
      ttsEmotionFearful: '害怕', ttsEmotionDisgusted: '厌恶', ttsEmotionSurprised: '惊讶', ttsEmotionCalm: '平静',
      ttsTry: '试听', ttsTrying: '正在朗读…',
      sLive2d: 'Live2D', live2dLoading: '正在加载 Live2D 模型…', live2dNone: '未启用，当前显示内置桌宠。',
      live2dNeedCore: '缺少 Cubism Core 运行时。', live2dNeedModel: '缺少模型文件（*.model3.json）。',
      live2dAgree: '我已阅读并同意 Live2D 的', live2dLicense: '《Live2D 专有软件许可协议》', live2dSample: '《Live2D 样本数据使用条款》',
      live2dSamplePick: '官方示例模型', live2dDownloadCore: '下载运行时', live2dDownloadModel: '下载示例模型',
      live2dPickModel: '选择模型文件夹…', live2dPickCore: '选择运行时文件夹…', live2dClear: '清除',
      live2dScale: '模型缩放', live2dOffsetY: '垂直偏移',
      touchMask: '触控区域裁切', touchMaskNote: '只在桌宠轮廓内拦截触控。',
      dynamicResolution: '动态分辨率', dynamicResolutionNote: '按显示大小调整画布缓冲：缩小时降低渲染分辨率、放大时恢复清晰。',
      live2dOutlineEnabled: '纯色描边', live2dOutlineEnabledNote: '为模型外轮廓叠加纯色描边，不影响原模型文件。',
      live2dOutlineWidth: '描边粗细 (px)',
      live2dOutlineColor: '描边颜色',
      autoActionFromEmotion: '按语气自动联动表情', autoActionFromEmotionNote: '关闭时语气（emotion）与动作（action）完全分开；开启后只传 emotion 未传 action 时也会触发同名动作。',
      live2dProfile: '动作配置', live2dProfileGeneric: '通用兜底（{n} 个内置动作）', live2dProfileLoaded: '{name}（{n} 个标准动作）',
      live2dProfilePath: '配置文件路径（可选）', live2dProfilePathNote: '留空自动查找模型旁 *.pet.json / pet-profile.json 或内置配置。',
      outfitSwitches: '模型开关',
      chestClothes: '胸衣', chestClothesNote: '开启后每个动作都保持胸口衣服穿着。',
      steelBasin: '钢盆', steelBasinNote: '开启后一直戴着大钢盆。',
      longSkirt: '长裙', longSkirtNote: '开启后切换为长裙，关闭恢复默认裙子。',
      bodyType: '体型',
      bodyDefault: '默认体型', bodyType1: '体型1', bodyType2: '体型2',
      live2dNotice: '本内容使用了 Live2D Inc. 拥有版权的样本数据，样本数据的使用遵循 Live2D Inc. 规定的条款与条件。本内容由作者自行制作。',
      live2dWorking: '正在处理…', pickModelTitle: '选择包含 *.model3.json 的文件夹', pickCoreTitle: '选择包含 live2dcubismcore.min.js 的文件夹',
      sApi: '接口', apiNote: '在 DSH 对话里输入 /desktop-pet 文字，或让模型调用 pet_say 工具，桌宠就会用气泡说出来。',
      tabLook: '外观', tabBubble: '气泡', tabSound: '声音', tabModel: '模型', tabActions: '动作', tabVoice: '语音输入', tabApi: '接口',
      sActions: '动作预览', actionsNote: '点击按钮即可实时切换桌宠动作与表情进行预览。',
      actionsReset: '恢复待机', actionsMotions: '动作文件', actionsPresets: '预设动作',
      motionTransition: '动作过渡', motionTransitionNote: '开启后切换动作或表情时平滑过渡（约 0.25 秒），不再硬切。',
      actionsNeedModel: '请先在「模型」页加载 Live2D 模型。', actionsEmpty: '当前模型没有检测到动作文件。',
      sPhysics: '物理', physSway: '拖拽滞后幅度 (°)', physStiffness: '回弹刚度', physDamping: '回弹阻尼',
      physBreath: '待机呼吸', physDrift: '待机摆动幅度', physGaze: '视线跟随', physHeadFollow: '头部跟随', physMouth: '张嘴幅度',
      physWindEnabled: '风模拟', physWindEnabledNote: '向模型物理链（头发、丝带、裙摆等）施加持续微风与阵风。',
      physWindStrength: '风力强度', physWindGust: '阵风起伏',
      physWindDirection: '风向', physWindRight: '向右', physWindLeft: '向左',
      physWindFrequency: '起伏频率',
      sVoiceInput: '语音输入（按住说话）', voiceEnabled: '按住她说话', voiceWake: '唤醒词', voiceWakeNote: '实验功能；留空关闭唤醒。', voiceCue: '开始听时说的话', voiceWakeIdle: '唤醒后等待时间 (ms)', voiceWakeIdleNote: '唤醒后，如果这段时间内没有听到可发送的内容，就退出倾听。', voiceWakeEnabled: '常听唤醒词（会一直占用麦克风）',
      voiceWakePinyin: '按拼音匹配唤醒词', voiceWakePinyinNote: '适用于两个及以上汉字，不区分普通话声调。例如「大飞鱼」也能唤醒「大肥鱼」，但可能增加误唤醒。',
      voiceWakeStandalone: '仅单独说唤醒词时唤醒', voiceWakeStandaloneNote: '先单独说唤醒词，等提示语说完（不播报时，等显示「在听…」）再说指令；可和拼音匹配一起开启。',
      voiceTarget: '语音发送到', voiceTargetAuto: '自动（最近在用的会话）', voiceTargetWeb: '自动（最近选中的会话）', voiceTargetMissing: '（已关闭的会话）',
      voiceTargetNote: '● 表示最近处理过消息的会话。「最近选中」跟随你在 DSH 中点开的会话，不用先发消息。',
      voiceTargetWebUnavailable: '未发送：请先在 DSH 打开一个可发送的会话',
      voiceDevice: '麦克风', voiceDeviceAuto: '系统默认', voiceDeviceMissing: '（已拔出的设备）', voiceDeviceN: '麦克风',
      asrMode: '识别方式', asrDsh: 'DSH 内置语音识别（SenseVoice-Small 本机）', asrDeepseek: 'DSH 云端识别（DeepSeek ASR）', asrHttp: 'HTTP 接口（OpenAI 兼容）',
      asrDeepseekNote: '固定用 DeepSeek 官方 ASR 接口（只发送录音文件），密钥自动读取 DSH 内置的 DEEPSEEK_API_KEY 环境变量，不用填地址、模型或密钥。唤醒词仍走 DSH 内置识别（SenseVoice-Small 本机模型）。',
      asrDeepseekFound: '已找到 DEEPSEEK_API_KEY，可以直接使用。', asrDeepseekMissing: '还没有 DEEPSEEK_API_KEY：请在 DSH 的 API 设置里添加这个环境变量。',
      asrQwen: '千问 ASR（内置网关）',
      asrQwenRealtime: '千问实时 ASR（流式）',
      asrQwenRealtimeNote: '用 qwen3-asr-flash-realtime（DashScope 实时 WebSocket）：按住说话时边录边识别，胸口气泡实时显示文字，松手后提交。密钥用下方保存的千问 key 或 DASHSCOPE_API_KEY。',
      asrQwenNote: '固定用千问网关的 chat 接口识别（音频以消息形式发送），不用填地址；密钥存在下方凭据库（或 DSH 的 DASHSCOPE_API_KEY 环境变量）。唤醒词仍走 DSH 内置识别（SenseVoice-Small 本机模型）。',
      asrUrl: '识别接口地址 (POST)', asrModel: '模型', asrKeyEnv: 'API Key 环境变量', asrModelHint: 'whisper-1（留空则不发送）',
      asrKey: 'API Key（存 DSH 凭据库）', asrKeySave: '保存', asrKeyClear: '清除',
      asrKeySaved: '已保存到凭据库。', asrKeyMissing: '还没有保存。', asrKeyReadOnly: '凭据库是只读的，无法保存。', asrKeyStatusUnknown: '无法读取凭据状态。',
      asrNote: '接口按 OpenAI 的 /v1/audio/transcriptions 约定接收 multipart（file + model + language），返回 JSON 里的 text。',
      voiceDeviceNote: '识别用的是这里的麦克风。如果听到的是游戏/系统声音，多半是默认设备被设成了立体声混音。',
      voiceDeviceHidden: '如果设备名未显示，可先点「测试麦克风」授权。',
      micLevel: '输入响度', micTest: '测试麦克风', micStop: '停止测试',
      micIdle: '测试只在本机显示响度，不录音、不发送。', micStarting: '正在打开麦克风…',
      micRunning: '请说句话，观察响度条。', micError: '无法读取所选麦克风，请检查设备和系统权限。',
      voiceLastSend: '上次发送：', voiceLastSendNone: '上次发送：还没有记录（先说一句）。',
      allowOffscreen: '允许移出屏幕（贴边更近）',
      obsCapture: '允许 OBS 窗口捕获',
      obsCaptureNote: '让桌宠出现在 OBS 的窗口采集列表中；采集方式请选「新版 (WGC)」，独立的提示气泡不在这个窗口里。',
      overlayNote: '在 OBS 里添加「浏览器」源并粘贴下面的地址，即可看到桌宠、说话气泡和识别文字（只显示：不发声、不能点）。',
      overlayCopy: '复制 OBS 叠加地址',
      overlayCopied: '已复制叠加地址：在 OBS 添加「浏览器」源，粘贴到 URL 即可。',
      overlayCopyFailed: '复制失败，请允许剪贴板访问后重试。',
      resetPosition: '恢复默认位置', hidden: '桌宠已隐藏，可在 DSH 里用 /desktop-pet show 重新显示。',
      queued: '还有 {n} 段', saveFailed: '保存失败：{e}', ttsFailed: '语音失败：{e}', loaded: '已加载：{name}',
      downloadFailed: '下载失败：{e}', clickHint: '点击气泡可跳过当前这段',
      listening: '● 在听…', voiceSending: '识别中…', voiceEmpty: '没听清，再说一次', voiceFailed: '语音识别失败',
      voiceNoMic: '拿不到麦克风，检查系统权限', voiceNotSent: '已识别，但没有可发送的会话',
      voiceCancelled: '已取消',
      bubbleInWindow: '气泡显示在窗口内',
      bubbleInWindowNote: '保持开启：窗口上方多预留 30% 给说话气泡，识别气泡仍在胸口；两个气泡都在主窗口里，OBS 用 WGC 采集这个窗口即可连气泡一起录到。',
      voiceCancelOnClick: '点桌宠取消语音输入',
      voiceCancelOnClickNote: '语音输入或识别中时，点一下桌宠即取消本次输入并丢弃录音，不发送到会话。',
      voiceManualSend: '语音识别后手动发送',
      voiceManualSendNote: '开启后，识别完成的文字先显示在胸口气泡里，点气泡里的「发送」按钮才会发到会话。',
      voiceAllowWhileTalking: '播报时允许语音输入',
      voiceAllowWhileTalkingNote: '开启后，她正在播报时也能按住说话或点 🎤 续录；关闭则要等她播完再说（用扬声器外放、麦克风会收到她声音时建议关闭）。',
      voiceMuteWhileInput: '语音输入时静音播报',
      voiceMuteWhileInputNote: '开启后，录音期间她的播报会暂停（静音），输入结束后继续；只在「播报时允许语音输入」开启时有意义。',
      voiceSend: '发送',
      voiceCancelSend: '取消发送',
      voiceMic: '继续语音输入',
      voiceListeningHint: '● 在听… 再点 🎤 结束',
      thinking: '思考中....',
      permission: '!!申请权限!!',
      thinkingText: '思考中文本',
      thinkingTextNote: '目标会话等待权限申请时，会改显下面的权限文本。',
      permissionText: '权限文本',
      permissionTextNote: '目标会话等待权限申请时显示的文字。',
      voiceShowThinking: '会话忙碌时显示“思考中....”',
      voiceShowThinkingNote: '语音预计发送到的会话正在执行任务时，在桌宠模型前方波浪显示。',
      thinkingSettings: '「思考中....」设置',
      thinkingOffsetY: '上下偏移 (px)',
      thinkingFontSize: '字号 (px)',
      thinkingFontSizeNote: '0 表示随桌宠大小自动缩放。',
      thinkingOutline: '描边宽度 (px)',
      thinkingOutlineNote: '0 表示无描边。',
      thinkingOutlineColor: '描边颜色',
      thinkingOutlineColorNote: '留空时跟随气泡背景色。',
    },
    en: {
      settings: 'Settings', hide: 'Hide pet', restart: 'Restart pet', quit: 'Quit pet', saySomething: 'Say something…',
      history: 'Bubble history', historyEmpty: 'No records yet',
      skipMessage: 'Skip this message',
      restartStarting: 'Restarting the pet…', restartFailed: 'Could not restart the pet: {e}',
      menuVoiceTarget: 'Speech destination', menuVoiceWakeTarget: 'Wake-word speech destination',
      menuVoiceLoading: 'Checking…', menuVoiceUnavailable: 'No available conversation', menuVoiceDisabled: 'Speech sending is off', menuVoiceUnknown: 'Couldn’t check destination',
      title: 'Pet settings', close: 'Close', apply: 'Done',
      sAppearance: 'Appearance', scale: 'Size', opacity: 'Opacity', topmost: 'Always on top', clickThrough: 'Mouse pass-through (lock)',
      sBubble: 'Bubble', bubbleMaxChars: 'Characters per bubble', bubbleMsPerChar: 'Ms per character',
      bubbleAlign: 'Horizontal position', alignCenter: 'Center', alignLeft: 'Left', alignRight: 'Right',
      sBubbleOut: 'Output bubble (her speech, above her head)', sBubbleIn: 'Input bubble (microphone, on her chest)',
      preventBubbleInterrupt: 'Prevent bubble interruptions', preventBubbleInterruptNote: 'New messages wait in order until the current bubble finishes displaying and speaking.',
      bubbleLeadSeconds: 'Switch bubble early (seconds)', bubbleLeadNote: '0 turns this off. Only previews the next part of the same message without cutting off audio. Works with HTTP and MiniMax, not system voices.',
      bubbleOverrunSeconds: 'Cut lingering speech (seconds)', bubbleOverrunNote: 'Seconds to wait after the bubble text is fully shown before cutting speech that still has not ended and moving to the next line. 0 cuts as soon as the text completes.',
      bubbleLeadNeedsReload: 'The running plugin does not support this setting. Quit and reopen DSH completely; restarting just the pet is not enough.',
      bubbleLeadNotSaved: 'Bubble lead time was not saved: the pet did not confirm the new value. Try again.',
      micWaitForSpeech: 'Wait for the pet to finish speaking before holding to talk.', ttsQueued: 'Sample submitted to the pet’s speech queue.',
      bubbleAnchor: 'Vertical anchor', bubbleAnchorNote: '0 means the top of the head; 1 means the feet.',
      bubbleOffsetX: 'Side offset (px)', bubbleOffsetY: 'Distance from top (px)', bubbleFontSize: 'Font size (px)',
      bubbleVoiceMaxChars: 'Input bubble character limit',
      bubbleFont: 'Font', fontDefault: 'Default', bubbleColor: 'Text colour', bubbleBg: 'Bubble background',
      sSound: 'Sound', clickSound: 'Play "pop" on click', soundVolume: 'Sound volume',
      sVoice: 'Voice (TTS)', ttsMode: 'Mode', ttsOff: 'Off', ttsSapi: 'System voice (offline)', ttsHttp: 'HTTP endpoint',
      ttsVoice: 'Voice', ttsDefaultVoice: 'Default', ttsRate: 'Speed', ttsVolume: 'Volume',
      ttsUrl: 'Endpoint (POST)', ttsModel: 'Model', ttsVoiceId: 'Voice ID', ttsKeyEnv: 'API key env var', ttsGroupId: 'GroupId',
      ttsPitch: 'Pitch', ttsPitchNote: 'Semitone shift from -12 to 12; 0 is the original pitch.',
      ttsModifyPitch: 'Effect · deep/bright', ttsModifyIntensity: 'Effect · soft/strong', ttsModifyTimbre: 'Effect · rich/crisp',
      ttsModifyNote: 'MiniMax voice-effect sliders; 0 is the original sound and is not sent.',
      ttsTextNorm: 'HQ text normalization', ttsTextNormNote: 'More accurate number/date reading, slightly slower; HD non-streaming only.',
      ttsSubtitle: 'Subtitle timestamps', ttsSubtitleNote: 'Requests word-level timestamps so the bubble text tracks the speech; HD only.',
      ttsStream: 'Streamed synthesis (play while generating)', ttsStreamNote: 'The text is still one complete request; audio plays as chunks arrive. HD voice effects, subtitle alignment and HQ normalization are not sent while streaming.',
      ttsGroupIdNote: 'Optional MiniMax GroupId.',
      ttsEmotion: 'Emotion', ttsEmotionDefault: "Voice default", ttsEmotionHappy: 'Happy', ttsEmotionSad: 'Sad', ttsEmotionAngry: 'Angry',
      ttsEmotionFearful: 'Fearful', ttsEmotionDisgusted: 'Disgusted', ttsEmotionSurprised: 'Surprised', ttsEmotionCalm: 'Calm',
      ttsTry: 'Try', ttsTrying: 'Speaking…',
      sLive2d: 'Live2D', live2dLoading: 'Loading Live2D model…', live2dNone: 'Not enabled; showing the built-in pet.',
      live2dNeedCore: 'Cubism Core runtime is missing.', live2dNeedModel: 'Model file (*.model3.json) is missing.',
      live2dAgree: 'I have read and agree to the', live2dLicense: 'Live2D Proprietary Software License', live2dSample: 'Live2D Sample Data Terms',
      live2dSamplePick: 'Official sample model', live2dDownloadCore: 'Download runtime', live2dDownloadModel: 'Download sample model',
      live2dPickModel: 'Pick model folder…', live2dPickCore: 'Pick runtime folder…', live2dClear: 'Clear',
      live2dScale: 'Model scale', live2dOffsetY: 'Vertical offset',
      touchMask: 'Clip to her silhouette', touchMaskNote: 'Only the visible pet silhouette intercepts pointer input.',
      dynamicResolution: 'Dynamic resolution', dynamicResolutionNote: 'Match the drawing buffer to the displayed size: lower resolution when shrunk, full sharpness when grown back.',
      live2dOutlineEnabled: 'Solid outline', live2dOutlineEnabledNote: 'Draw a solid-colour silhouette outline around the model without modifying model files.',
      live2dOutlineWidth: 'Outline width (px)',
      live2dOutlineColor: 'Outline colour',
      autoActionFromEmotion: 'Link action from tone', autoActionFromEmotionNote: 'When off, voice tone (`emotion`) and Live2D `action` stay separate; when on, omitting `action` triggers the matching tone action.',
      live2dProfile: 'Action profile', live2dProfileGeneric: 'Generic fallback ({n} built-in actions)', live2dProfileLoaded: '{name} ({n} standard actions)',
      live2dProfilePath: 'Profile path (optional)', live2dProfilePathNote: 'Leave blank to auto-load *.pet.json / pet-profile.json next to the model or a built-in profile.',
      outfitSwitches: 'Model switches',
      chestClothes: 'Chest clothing', chestClothesNote: 'Keep her chest clothing on in every pose.',
      steelBasin: 'Steel basin', steelBasinNote: 'Keep the big steel basin on.',
      longSkirt: 'Long skirt', longSkirtNote: 'Switch to the long skirt; off restores the default skirt.',
      bodyType: 'Body type',
      bodyDefault: 'Default', bodyType1: 'Type 1', bodyType2: 'Type 2',
      live2dNotice: 'This content uses sample data owned and copyrighted by Live2D Inc. The sample data are utilized in accordance with terms and conditions set by Live2D Inc. This content itself is created at the author\'s sole discretion.',
      live2dWorking: 'Working…', pickModelTitle: 'Select the folder that contains *.model3.json', pickCoreTitle: 'Select the folder that contains live2dcubismcore.min.js',
      sApi: 'Interface', apiNote: 'Type /desktop-pet <text> in a DSH conversation, or let the model call the pet_say tool, and the pet shows it in a bubble.',
      tabLook: 'Look', tabBubble: 'Bubble', tabSound: 'Sound', tabModel: 'Model', tabActions: 'Actions', tabVoice: 'Speech', tabApi: 'API',
      sActions: 'Action preview', actionsNote: 'Click any button to preview the motion or expression on the pet.',
      actionsReset: 'Reset to idle', actionsMotions: 'Motion clips', actionsPresets: 'Preset actions',
      motionTransition: 'Smooth transitions', motionTransitionNote: 'Crossfade parameters (~0.25s) when switching motions or actions instead of snapping.',
      actionsNeedModel: 'Load a Live2D model in the Model tab first.', actionsEmpty: 'No motion clips found for this model.',
      sPhysics: 'Physics', physSway: 'Drag lag (°)', physStiffness: 'Spring stiffness', physDamping: 'Spring damping',
      physBreath: 'Idle breathing', physDrift: 'Idle sway', physGaze: 'Gaze follow', physHeadFollow: 'Head follow', physMouth: 'Mouth openness',
      physWindEnabled: 'Wind simulation', physWindEnabledNote: 'Apply a continuous breeze and gusts to the model physics chains (hair, ribbons, skirt).',
      physWindStrength: 'Wind strength', physWindGust: 'Gust variation',
      physWindDirection: 'Wind direction', physWindRight: 'Right', physWindLeft: 'Left',
      physWindFrequency: 'Gust frequency',
      sVoiceInput: 'Speech input (hold to talk)', voiceEnabled: 'Hold the pet to talk', voiceWake: 'Wake word', voiceWakeNote: 'Experimental. Leave blank to turn off wake word detection.', voiceCue: 'Line when listening starts', voiceWakeIdle: 'Wait time after waking (ms)', voiceWakeIdleNote: 'Stop listening if there is nothing to send within this time after waking.', voiceWakeEnabled: 'Listen for the wake word (keeps the microphone open)',
      voiceWakePinyin: 'Match wake word by pinyin', voiceWakePinyinNote: 'For two or more Chinese characters. Matches Mandarin homophones without checking tones, which may cause false wakes.',
      voiceWakeStandalone: 'Only wake when the wake word is said on its own', voiceWakeStandaloneNote: 'Say the wake word on its own, then wait for the spoken cue to finish (or for “Listening…” if silent) before giving a command. Works with pinyin matching.',
      voiceTarget: 'Send speech to', voiceTargetAuto: 'Automatic (most recently used)', voiceTargetWeb: 'Automatic (most recently selected)', voiceTargetMissing: '(conversation closed)',
      voiceTargetNote: '● marks the conversation that last processed a message. “Most recently selected” follows the conversation you open in DSH, even before you send a message.',
      voiceTargetWebUnavailable: 'Not sent: open a conversation in DSH first',
      voiceDevice: 'Microphone', voiceDeviceAuto: 'System default', voiceDeviceMissing: '(device unplugged)', voiceDeviceN: 'Microphone',
      asrMode: 'Recognition', asrDsh: "DSH's own speech service (SenseVoice-Small, on-device)", asrDeepseek: 'DSH cloud (DeepSeek ASR)', asrHttp: 'HTTP endpoint (OpenAI-compatible)',
      asrDeepseekNote: "Fixed to DeepSeek's official ASR endpoint (audio file only). The key is read automatically from DSH's built-in DEEPSEEK_API_KEY environment variable — no URL, model or key to fill in. The wake word still uses DSH's own on-device service.",
      asrDeepseekFound: 'DEEPSEEK_API_KEY found — ready to use.', asrDeepseekMissing: 'DEEPSEEK_API_KEY is not configured yet: add that environment variable in DSH API settings.',
      asrQwen: 'Qwen ASR (built-in gateway)',
      asrQwenRealtime: 'Qwen realtime ASR (streaming)',
      asrQwenRealtimeNote: 'Uses qwen3-asr-flash-realtime over the DashScope realtime WebSocket: audio streams out while you hold to talk and the chest bubble shows live text; release to submit. Uses the saved Qwen key or DASHSCOPE_API_KEY.',
      asrQwenNote: "Fixed to the Qwen gateway's chat endpoint (audio sent as a message); no URL to fill in. The key is kept in the credential field below (or DSH's DASHSCOPE_API_KEY environment variable). The wake word still uses DSH's own service (SenseVoice-Small, on-device).",
      asrUrl: 'Endpoint (POST)', asrModel: 'Model', asrKeyEnv: 'API key env var', asrModelHint: 'whisper-1 (empty = not sent)',
      asrKey: 'API key (in the DSH credential store)', asrKeySave: 'Save', asrKeyClear: 'Clear',
      asrKeySaved: 'Saved in the credential store.', asrKeyMissing: 'Nothing saved yet.', asrKeyReadOnly: 'The credential store is read-only.', asrKeyStatusUnknown: 'Could not read the credential status.',
      asrNote: 'The endpoint is called like OpenAI\'s /v1/audio/transcriptions: multipart with file, model and language, and its JSON `text` is used.',
      voiceDeviceNote: 'The microphone the recogniser records. If you hear the game or system sound instead, the default device is probably "Stereo Mix".',
      voiceDeviceHidden: 'If device names are hidden, try “Test microphone” to grant access.',
      micLevel: 'Input level', micTest: 'Test microphone', micStop: 'Stop test',
      micIdle: 'This test shows levels locally. It does not record or send audio.', micStarting: 'Opening microphone…',
      micRunning: 'Speak to see the input level.', micError: 'Could not read the selected microphone. Check the device and system permissions.',
      voiceLastSend: 'Last send:', voiceLastSendNone: 'Last send: nothing yet — say something first.',
      allowOffscreen: 'Allow moving off screen (closer to the edge)',
      obsCapture: 'Allow OBS Window Capture',
      obsCaptureNote: 'List the pet in OBS Window Capture — pick Modern (WGC) as the capture method; the separate bubble windows are not part of this window.',
      overlayNote: 'Add a Browser source in OBS and paste the address below to see the pet, speech bubbles and transcripts (display only: silent and not clickable).',
      overlayCopy: 'Copy OBS overlay URL',
      overlayCopied: 'Overlay URL copied. Add a Browser source in OBS and paste it as the URL.',
      overlayCopyFailed: 'Copy failed. Allow clipboard access and try again.',
      resetPosition: 'Reset position', hidden: 'Pet hidden. Use /desktop-pet show in DSH to bring it back.',
      queued: '{n} more', saveFailed: 'Save failed: {e}', ttsFailed: 'Voice failed: {e}', loaded: 'Loaded: {name}',
      downloadFailed: 'Download failed: {e}', clickHint: 'Click the bubble to skip this part',
      listening: '● Listening…', voiceSending: 'Transcribing…', voiceEmpty: 'Did not catch that — try again',
      voiceFailed: 'Speech recognition failed', voiceNoMic: 'No microphone access — check the system permission',
      voiceNotSent: 'Recognised, but no conversation to send it to',
      voiceCancelled: 'Cancelled',
      bubbleInWindow: 'Show bubbles inside the pet window',
      bubbleInWindowNote: 'On: the window gains a 30% strip above the model for speech bubbles, the transcript stays on her chest, and both are inside the main window — OBS Modern (WGC) Window Capture records them too.',
      voiceCancelOnClick: 'Click the pet to cancel speech input',
      voiceCancelOnClickNote: 'While recording or recognising, one click cancels this input and discards the audio — nothing is sent.',
      voiceManualSend: 'Send recognised speech manually',
      voiceManualSendNote: 'When on, the recognised text appears in the chest bubble with a Send button; nothing is sent to the conversation until you click it.',
      voiceAllowWhileTalking: 'Allow voice input while she is speaking',
      voiceAllowWhileTalkingNote: 'When on, you can hold to talk or use the mic button while she is speaking; when off, input waits until the speech finishes (turn off if your microphone picks up her speakers).',
      voiceMuteWhileInput: 'Mute her speech while inputting',
      voiceMuteWhileInputNote: 'When on, her playback pauses while the microphone is recording and resumes when the input ends; only relevant while "allow voice input while she is speaking" is on.',
      voiceSend: 'Send',
      voiceCancelSend: 'Cancel sending',
      voiceMic: 'Continue voice input',
      voiceListeningHint: '● Listening… click 🎤 to stop',
      thinking: 'Thinking....',
      permission: '!!Permission needed!!',
      thinkingText: 'Thinking text',
      thinkingTextNote: 'While the destination session waits on a permission approval, the permission text below shows instead.',
      permissionText: 'Permission text',
      permissionTextNote: 'Shown while the destination session waits on a permission approval.',
      voiceShowThinking: 'Show “Thinking....” while the session is busy',
      voiceShowThinkingNote: 'While the session speech is headed for is mid-task, wave this in front of the pet model.',
      thinkingSettings: '“Thinking....” settings',
      thinkingOffsetY: 'Vertical offset (px)',
      thinkingFontSize: 'Font size (px)',
      thinkingFontSizeNote: '0 scales with the pet’s size.',
      thinkingOutline: 'Outline width (px)',
      thinkingOutlineNote: '0 draws no outline.',
      thinkingOutlineColor: 'Outline colour',
      thinkingOutlineColorNote: 'Empty follows the bubble background.',
    },
  }

  let state = { config: null, status: null }
  let cfg = null
  let queue = []
  let current = null
  let currentPlayback = null
  let queuedPreview = null
  let panelOpen = false
  let panelNote = null
  let overlayCopyNote = ''
  let bubbleProtectionError = ''
  const bubbleLeadSave = { pending: null, error: '' }
  let ttsTestNote = ''
  let busy = false
  // Sliders currently held down. A range input does not capture the mouse pointer, so the release can
  // land anywhere on the page; one listener for all of them ends every drag, and the settings panel
  // stays untouched while one is held.
  const heldRanges = new Set()
  function releaseRanges() { for (const release of [...heldRanges]) release() }
  window.addEventListener('pointerup', releaseRanges, true)
  window.addEventListener('pointercancel', releaseRanges, true)
  let lastHit = ''
  let lastFitBox = 0
  let audioContext = null
  let speechWaiters = new Map()
  let folderWaiters = new Map()
  // Pending `speech-start` notifications from the native host, keyed by clip id.
  let speechStartWaiters = new Map()
  let idCounter = 0
  const live2d = { key: '', app: null, model: null, visible: null, box: null, error: '', gesture: false, parts: null, toggleForced: new Set(), listeningPoseIds: new Set(), activeExpression: null, outlineFilter: null, transition: createMotionTransition(), physicsOutputIds: new Set(), physicsOutputMask: null }
  const activeProfile = () => state?.status?.live2d?.profile ?? null
  const activeProfileState = () => state?.status?.live2d?.profileState ?? {}
  const activePhysics = () => activeProfile()?.physics ?? DEFAULT_PHYSICS
  // One listener for the page: a resize changes the pet box, and a DPR change
  // (moving to another monitor) also announces itself this way.
  window.addEventListener('resize', () => syncLive2dResolution())
  let mouthLevel = 0
  let talking = false

  const t = (key, vars) => {
    const dict = TEXT[(cfg && cfg.language) || 'zh'] || TEXT.zh
    let text = dict[key] ?? TEXT.en[key] ?? key
    if (vars) for (const [name, value] of Object.entries(vars)) text = text.replace(`{${name}}`, String(value))
    return text
  }

  // ---- transport ----------------------------------------------------------

  function sendHost(message) {
    if (!bridge) return false
    try { bridge.postMessage(JSON.stringify(message)); return true } catch { return false }
  }

  async function api(path, body) {
    const sep = path.includes('?') ? '&' : '?'
    const response = await fetch(`api/${path}${sep}token=${encodeURIComponent(token)}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
    })
    const text = await response.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }
    if (!response.ok) throw new Error((data && data.error) || `HTTP ${response.status}`)
    return data
  }

  /** A timeout that a tap-to-cancel abort can pre-empt (voice requests carry both). */
  function requestSignal(controller, timeoutMs) {
    const timeout = AbortSignal.timeout(timeoutMs)
    return controller && AbortSignal.any ? AbortSignal.any([controller.signal, timeout]) : timeout
  }

  function report(level, message) {
    sendHost({ t: 'log', level, m: String(message) })
    if (level === 'error') api('log', { level, m: String(message) }).catch(() => {})
  }

  window.addEventListener('error', event => report('error', `${event.message} @${event.filename}:${event.lineno}`))
  window.addEventListener('unhandledrejection', event => report('error', `unhandled: ${event.reason}`))

  if (bridge) {
    bridge.addEventListener('message', event => {
      let data = event.data
      if (typeof data === 'string') { try { data = JSON.parse(data) } catch { return } }
      if (data && typeof data === 'object') onHostMessage(data)
    })
  }

  function onHostMessage(data) {
    if (data.t === 'speech-end') {
      const waiter = speechWaiters.get(data.id)
      if (waiter) { speechWaiters.delete(data.id); waiter(data.ok !== false) }
    } else if (data.t === 'speech-start') {
      const waiter = speechStartWaiters.get(data.id)
      if (waiter) { speechStartWaiters.delete(data.id); waiter(true) }
    } else if (data.t === 'host-info') {
      hostView = {
        w: Number(data.w) || 0, h: Number(data.h) || 0,
        maxW: Number(data.maxW) || 0, maxH: Number(data.maxH) || 0,
      }
      lastHit = ''
      alignScaleToScreen()
      layoutPet()
      // The slider's own upper end may have moved with the screen it is on.
      if (panelOpen) renderPanel()
    } else if (data.t === 'reflow') {
      // The settings dialog closed, and a size it only previewed must not outlive it: apply the
      // setting again, which asks for the window the settings want.
      lastHit = ''
      syncLayout()
    } else if (data.t === 'mask-reset') {
      maskKey = ''
    } else if (data.t === 'pet-input') {
      if (data.kind === 'contextmenu') {
        if (!panelOpen) openMenu(data.x, data.y)
        return
      }
      els.wrap.dispatchEvent(new PointerEvent(data.kind, {
        bubbles: true, pointerId: data.id, pointerType: data.id ? 'touch' : 'mouse',
        isPrimary: !press || press.id === data.id, button: 0,
        clientX: data.x, clientY: data.y, screenX: data.sx, screenY: data.sy,
      }))
    } else if (data.t === 'cursor') {
      // The host reports the pointer on every move and on every query. Only a *move* counts as
      // attention: a pointer parked on one spot releases her after `GAZE_IDLE_MS`.
      const previous = gaze.cursor
      gaze.cursor = data
      gaze.at = performance.now()
      if (!previous || Math.abs(previous.x - data.x) > 0.5 || Math.abs(previous.y - data.y) > 0.5) {
        gaze.movedAt = gaze.at
      }
    } else if (data.t === 'drag-motion') {
      const limit = Number(cfg.physics?.swayAmount ?? 0)
      sway.target = clamp(-data.x * 0.55, -limit, limit)
      sway.lastInput = performance.now()
      // The host drag has passed the threshold: a press that is moving must not become
      // a long-press recording (and one that already started is cancelled).
      if (press && !press.moved) {
        press.moved = true
        cancelTalk()
        if (talk.active && !talk.fromMic) void cancelListening()
      }
    } else if (data.t === 'drag-end') {
      sway.target = 0
      releasePress()
      cancelTalk()
      // A press that became a recording is not a click.
      if (talk.active) { void stopListening(); return }
      if (data.moved !== true) petClicked()
    } else if (data.t === 'voices') {
      state.voices = Array.isArray(data.v) ? data.v : []
      if (panelOpen) renderPanel()
    } else if (data.t === 'folder') {
      const waiter = folderWaiters.get(data.id)
      if (waiter) { folderWaiters.delete(data.id); waiter(data.path || null) }
    } else if (data.t === 'history-request') {
      // The history window asks for the list it should show; the pet page owns it.
      if (!historyWindow) sendHost({ t: 'history-data', entries: bubbleHistory })
    } else if (data.t === 'history-data') {
      if (historyWindow && Array.isArray(data.entries)) {
        // Oldest first, the same order the box shows: the newest message sits at the bottom.
        // A refresh with entries already on screen keeps the reading position instead of
        // jumping to the end.
        const refresh = historyViewEntries.length > 0
        historyViewEntries = data.entries.filter(entry => entry && typeof entry.text === 'string')
        els.history.classList.remove('hidden')
        renderHistory(historyViewEntries, refresh)
      }
    } else if (data.t === 'history-entry') {
      if (historyWindow && data.entry && typeof data.entry.text === 'string') {
        // A live entry is the newest message, so it is appended below what is on screen.
        const entry = pushBubbleHistory(historyViewEntries, data.entry.text, data.entry.at)
        if (!entry) return
        els.history.classList.remove('hidden')
        renderHistory(historyViewEntries, true)
      }
    }
  }

  function connectEvents() {
    const source = new EventSource(`api/events?token=${encodeURIComponent(token)}`)
    source.addEventListener('state', event => {
      try {
        const next = JSON.parse(event.data)
        const previousScale = cfg?.scale
        applyState(next)
        // A scale change needs a new window size; ask for it after applying.
        if (previousScale !== next.config?.scale) layoutPet()
      } catch (error) { report('error', error) }
    })
    source.addEventListener('say', event => { if (settingsWindow || historyWindow || overlayWindow) return; try { enqueue(JSON.parse(event.data)) } catch (error) { report('error', error) } })
    source.addEventListener('thinking', event => { if (settingsWindow || historyWindow) return; try { const data = JSON.parse(event.data); setThinking(data?.active === true, data?.permission === true) } catch {} })
    source.addEventListener('clear', () => { if (!overlayWindow) clearQueue() })
    source.addEventListener('effect', event => { if (overlayWindow) return; try { const data = JSON.parse(event.data); if (data.name === 'pop') clickEffect(); if (data.name === 'open-settings') togglePanel(true) } catch {} })
    source.addEventListener('preview-action', event => { if (settingsWindow || historyWindow || overlayWindow) return; try { previewAction(JSON.parse(event.data)) } catch {} })
    source.addEventListener('overlay-bubble', event => {
      if (!overlayWindow) return
      try {
        const data = JSON.parse(event.data)
        if (data) applyOverlayBubble(data)
        else { hideOverlayBubble('speech'); hideOverlayBubble('voice') }
      } catch {}
    })
    source.addEventListener('asr-partial', event => {
      if (!talk.active && !talk.busy) return
      try {
        const data = JSON.parse(event.data)
        if (!data || !talk.asr || data.id !== talk.asr.id) return
        const text = String(data.text || '').trim()
        if (!text) return
        if (voiceInput && voiceInput.recording) {
          if (voiceInput.inline) {
            els.voiceInput.value = insertAt(voiceInput.base, voiceInput.at, text)
            autoGrowVoiceInput()
            placeInWindowBubble('voice')
            syncLayout()
          } else showReadOnlyVoice(text)
        } else if (cfg?.voice?.manualSend !== true) showVoiceBubble(text)
      } catch {}
    })
    source.onerror = () => { /* EventSource reconnects on its own */ }
  }

  // ---- state --------------------------------------------------------------

  function applyState(next) {
    const previous = state
    state = next
    cfg = next.config
    const before = previous && previous.config ? previous.config : null
    applyConfig(before)
    setThinking(next?.status?.thinking?.active === true, next?.status?.thinking?.permission === true)
    // The history window's titles follow the configured language once it arrives.
    if (historyWindow) renderHistory(historyViewEntries, true)
    // The overlay page replays the bubbles the desktop page reported, including on first connect.
    if (overlayWindow) applyOverlayBubbles(next?.overlayBubbles)
  }

  /** Hide one overlay bubble (kind: 'speech' | 'voice'). */
  function hideOverlayBubble(kind) {
    const voice = kind === 'voice'
    const box = voice ? els.voiceBubble : els.bubble
    const textNode = voice ? els.voiceBubbleText : els.bubbleText
    box.classList.add('hidden')
    textNode.textContent = ''
  }

  /** Apply the full per-kind map carried by the initial state. */
  function applyOverlayBubbles(map) {
    if (!overlayWindow) return
    for (const kind of ['speech', 'voice']) {
      const data = map?.[kind]
      if (data && data.visible !== false) applyOverlayBubble(data)
      else hideOverlayBubble(kind)
    }
  }

  /**
   * Draw the speech / voice bubble reported by the desktop page. The overlay never runs the
   * speech queue itself: text and visibility come from `overlay-bubble` events (and the initial
   * state), so its bubble matches the desktop one without re-synthesising audio.
   */
  function applyOverlayBubble(data) {
    if (!overlayWindow || !data) return
    const voice = data.kind === 'voice'
    const visible = data.visible !== false && typeof data.text === 'string' && data.text.length > 0
    const textNode = voice ? els.voiceBubbleText : els.bubbleText
    const box = voice ? els.voiceBubble : els.bubble
    if (!visible) {
      hideOverlayBubble(voice ? 'voice' : 'speech')
      return
    }
    if (textNode.textContent !== data.text) textNode.textContent = data.text
    if (!voice) els.bubbleMore.classList.add('hidden')
    box.classList.remove('hidden')
  }

  // ---- "思考中...." ---------------------------------------------------------
  // The destination session is mid-task: one character per span, each bobbing on a
  // staggered delay so the whole word travels like a wave. Positioning follows the
  // measured model box (anchor + offsets, like the bubbles), falling back to the
  // wrap centre for the built-in sprite; appearance comes from the panel settings.

  let thinkingActive = false
  let thinkingPermission = false
  let thinkingTextBuilt = ''

  function buildThinkingText() {
    if (!els.thinkingText) return
    // Waiting on a permission approval swaps the text outright; otherwise the
    // panel's custom text wins over the localized default. Each mode has its own
    // custom text, with the localized string as the empty-field fallback.
    const style = normalizeThinkingStyle(cfg?.voice?.thinking)
    const full = thinkingPermission
      ? style.permissionText || t('permission')
      : style.text || t('thinking')
    els.thinking.setAttribute('aria-label', full)
    if (full === thinkingTextBuilt && els.thinkingText.childElementCount > 0) return
    thinkingTextBuilt = full
    els.thinkingText.replaceChildren(...[...full].map((char, index) => {
      const span = el('span', { class: 'thinking-char' })
      span.style.setProperty('--i', String(index))
      span.textContent = char
      return span
    }))
  }

  function placeThinking() {
    if (!els.thinking || !cfg) return
    const style = normalizeThinkingStyle(cfg.voice?.thinking)
    const wrapWidth = els.wrap.clientWidth || boxSize()
    const box = live2d.box
    // Same anchoring as the bubbles (anchor + pixel offsets), over the measured model.
    const x = (box ? box.left + box.width / 2 : wrapWidth / 2) + style.offsetX
    const y = (box ? box.top + box.height * style.anchor : wrapWidth * style.anchor) + style.offsetY
    const node = els.thinking.style
    node.left = `${x}px`
    node.top = `${y}px`
    const thinkingSize = thinkingFontSize(style, wrapWidth)
    node.fontSize = `${overlayWindow && Number(style.fontSize) > 0
      ? clamp(thinkingSize * boxSize() / Math.max(1, desiredBox()), 1, 96)
      : thinkingSize}px`
    node.fontFamily = style.fontFamily
    node.color = style.color
    node.textShadow = thinkingTextShadow(style)
  }

  function setThinking(active, permission) {
    if (!els.thinking) return
    const on = active === true && cfg?.voice?.showThinking !== false
    const mode = permission === true
    if (on === thinkingActive && mode === thinkingPermission) {
      if (on) { buildThinkingText(); placeThinking() }
      return
    }
    thinkingActive = on
    thinkingPermission = mode
    buildThinkingText()
    els.thinking.classList.toggle('hidden', !on)
    if (on) placeThinking()
  }

  function applyConfig(before) {
    if (!cfg) return
    if (before && speechVoiceKey(before.tts) !== speechVoiceKey(cfg.tts)) speechLookahead.cancel()
    if (settingsWindow) {
      panelOpen = true
      document.getElementById('stage').classList.add('hidden')
      els.panel.classList.remove('hidden')
      renderPanel()
      return
    }
    // The pet box follows the window; the model fills it, so nothing is clipped.
    alignScaleToScreen()
    const size = boxSize()
    els.wrap.style.width = `${size}px`
    els.wrap.style.height = `${size}px`
    els.wrap.style.opacity = String(clamp(Number(cfg.opacity) || 1, 0.2, 1))
    buildThinkingText()
    placeThinking()
    document.documentElement.lang = cfg.language === 'en' ? 'en' : 'zh-CN'
    document.body.classList.toggle('talking', talking)
    syncTouchMask()
    // The experimental wake word follows the setting: it starts and stops with the phrase.
    try { syncWake() } catch (error) { report('warn', `wake: ${error && error.message || error}`) }
    if (before && before.language !== cfg.language && panelOpen) renderPanel()
    if (live2d.app && (!before || before.scale !== cfg.scale || before.live2d?.scale !== cfg.live2d?.scale || before.live2d?.offsetY !== cfg.live2d?.offsetY || before.live2d?.outlineEnabled !== cfg.live2d?.outlineEnabled || before.live2d?.outlineWidth !== cfg.live2d?.outlineWidth || lastFitBox !== boxSize())) {
      lastFitBox = boxSize()
      try { fitLive2d() } catch (error) { fallbackLive2d(error) }
    }
    syncLive2dOutline()
    if (cfg?.live2d?.motionTransition !== true) clearMotionTransition(live2d.transition)
    syncLive2dResolution()
    const info = state.status && state.status.live2d ? state.status.live2d : null
    const key = info && info.coreUrl && info.modelUrl ? `${info.coreUrl}|${info.modelUrl}` : ''
    if (key !== live2d.key) {
      live2d.key = key
      if (key) loadLive2d(info).catch(fallbackLive2d)
      else { live2d.error = ''; showSprite() }
    }
    // Bubble geometry and typography come from settings.
    const style = cfg.bubble || {}
    const bubbleStyle = els.bubble.style
    // The overlay lays bubbles out by CSS; the desktop's pixel offsets do not apply there.
    // In-window bubbles are placed from the model anchor instead (placeInWindowBubble).
    if (!overlayWindow && cfg?.bubble?.inWindow !== true) {
      const align = style.align === 'left' || style.align === 'right' ? style.align : 'center'
      bubbleStyle.left = align === 'center' ? '50%' : `${Number(style.offsetX) || 0}px`
      bubbleStyle.right = align === 'right' ? `${Number(style.offsetX) || 0}px` : ''
      bubbleStyle.top = `${Number(style.offsetY ?? 146) || 0}px`
      bubbleStyle.transform = align === 'center' ? 'translateX(-50%)' : ''
    }
    // Switching modes must not show two bubbles: clear the native windows when entering
    // in-window mode, and hand the current text back to them when leaving it.
    if (before && before.bubble?.inWindow !== cfg.bubble?.inWindow) {
      if (cfg.bubble?.inWindow === true) {
        sendHost({ t: 'bubble', kind: 'speech', text: '', visible: false })
        sendHost({ t: 'bubble', kind: 'voice', text: '', visible: false })
        syncInWindowBubbles()
      } else {
        els.bubble.classList.remove('in-window')
        els.voiceBubble.classList.remove('in-window')
        els.bubble.classList.add('hidden')
        els.voiceBubble.classList.add('hidden')
        if (shownBubbles.speech) hostBubble('speech', shownBubbles.speech, true)
        if (shownBubbles.voice) hostBubble('voice', shownBubbles.voice, true, shownBubbles.wave)
      }
    }
    // The overlay fills whatever browser-source size OBS gives it; keep the desktop's proportions.
    const overlayFontScale = overlayWindow ? boxSize() / Math.max(1, desiredBox()) : 1
    const bubbleFontSize = clamp((Number(style.fontSize) || 14) * overlayFontScale, 9, 64)
    bubbleStyle.fontSize = `${bubbleFontSize}px`
    bubbleStyle.fontFamily = style.fontFamily || ''
    bubbleStyle.color = style.color || ''
    bubbleStyle.background = style.background || ''
    if (els.voiceBubble) {
      const voiceStyle = els.voiceBubble.style
      voiceStyle.fontSize = `${bubbleFontSize}px`
      voiceStyle.fontFamily = style.fontFamily || ''
      voiceStyle.color = style.color || ''
      voiceStyle.background = style.background || ''
    }
    // The bubble's position and style travel with the text, so a changed anchor, offset or font only
    // showed up the next time a bubble appeared. Re-place whatever is on screen right now.
    if (shownBubbles.speech) hostBubble('speech', shownBubbles.speech, true)
    if (shownBubbles.voice) hostBubble('voice', shownBubbles.voice, true, shownBubbles.wave)
    lastHit = ''
    syncLayout()
    if (panelOpen) renderPanel()
  }

  // ---- layout and hit regions ---------------------------------------------

  // Her box is BASE * 2 at scale 1 (480 px). The ceiling is not a taste setting: the window can never
  // be taller than the screen's work area, so the slider ends where the screen does instead of at a
  // number the host would clamp away anyway (which is why most of the old 0.5–5 range did nothing).
  const SCALE_MIN = 0.3
  const SCALE_MAX = 5
  const SCALE_STEP = 0.05
  const BOX_MIN = 120

  // What the host last reported about itself (HostInfo in PetHost.cs): its geometry and the work area
  // it has, both in the CSS pixels this page draws in.
  let hostView = { w: 0, h: 0, maxW: 0, maxH: 0 }

  /** The room the pet window has: the host's work area, otherwise this page's own screen. */
  function screenRoom() {
    if (hostView.maxW > 0 && hostView.maxH > 0) return { w: hostView.maxW, h: hostView.maxH }
    const screen = window.screen || {}
    const w = Number(screen.availWidth) || 0
    const h = Number(screen.availHeight) || 0
    return w > 0 && h > 0 ? { w, h } : { w: 0, h: 0 }
  }

  /** Upper end of the size slider: the largest scale this screen can show, on the 0.05 grid. */
  function scaleMax() {
    const room = screenRoom()
    if (!room.w || !room.h) return SCALE_MAX
    const headroomShare = cfg?.bubble?.inWindow === true ? 1 + BUBBLE_HEADROOM_FRACTION : 1
    const largest = Math.min(room.w, room.h / headroomShare) / (BASE * 2)
    const steps = Math.floor(largest / SCALE_STEP + 1e-6)
    // Hundredths, not 29 × 0.05: the slider's value has to sit on its own step grid exactly.
    return clamp(Math.round(steps * SCALE_STEP * 100) / 100, SCALE_MIN, SCALE_MAX)
  }

  /** The box the settings ask for; the host clamps the window it actually gets. */
  function desiredBox() {
    return Math.round(BASE * 2 * clamp(Number(cfg?.scale) || 1, SCALE_MIN, scaleMax()))
  }

  // Set when a resize request goes out and cleared once the window has that size. It only holds the
  // *drawn* size steady; it never suppresses a resize event — freezing those for 720 ms is what made
  // a bigger pet stay small and then jump.
  let resizeHoldUntil = 0

  /**
   * Rendered pet box on screen, in CSS pixels; the model scales with it.
   *
   * The size comes from the settings, never from the viewport: measuring the viewport here and asking
   * the window to match the result is what used to feed the size back into another request
   * (672 -> 892 -> 670 -> 893). While a resize this page asked for is in flight the new size is drawn
   * already — she is anchored to the bottom centre, so the couple of pixels that do not fit yet are
   * clipped at the top for a frame instead of her staying small and then jumping.
   */
  function boxSize() {
    if (overlayWindow) {
      // The OBS browser source is the frame: the pet fills its lower part, leaving room for bubbles.
      return overlayPetBox(window.innerWidth, window.innerHeight, BOX_MIN)
    }
    const target = desiredBox()
    if (performance.now() < resizeHoldUntil) return Math.max(BOX_MIN, target)
    // Afterwards the window is the truth: a host that clamped the request (stale maximum, monitor
    // change) must not be drawn past, or the top of her head is cut off.
    const width = window.innerWidth || target
    const height = window.innerHeight || target
    if (bubblesInWindow()) return Math.max(BOX_MIN, Math.min(target, width, height / (1 + BUBBLE_HEADROOM_FRACTION)))
    return Math.max(BOX_MIN, Math.min(target, width, height))
  }

  /** Size the pet box to the window and re-fit the model; used on load and on resize. */
  function layoutPet() {
    if (!cfg || settingsWindow) return
    const size = boxSize()
    els.wrap.style.width = `${size}px`
    els.wrap.style.height = `${size}px`
    if (bubblesInWindow()) placeInWindowBubble('speech'), placeInWindowBubble('voice')
    if (thinkingActive) placeThinking()
    if (live2d.app && lastFitBox !== size) {
      lastFitBox = size
      try { fitLive2d() } catch (error) { fallbackLive2d(error) }
    }
    syncLive2dResolution()
    lastHit = ''
    syncLayout()
  }

  function computeHit() {
    if (panelOpen) {
      const panel = els.panel.getBoundingClientRect()
      return panel.width && panel.height ? [[panel.left, panel.top, panel.width, panel.height, 0]] : []
    }
    // Measure the box itself instead of deriving it from the viewport: the wrap is
    // centred with a transform, so a window wider than the pet would otherwise shift
    // every region sideways (the click area sat left of her).
    const rect = els.wrap.getBoundingClientRect()
    const pet = rect.width || els.wrap.offsetWidth || BASE
    const petH = rect.height || pet
    const regions = []
    if (live2d.app) {
      const box = live2d.box
      if (box && box.width > 0 && box.height > 0) {
        // Shrink slightly so the transparent fringe of the model still passes clicks.
        const inset = 0.94
        const w = box.width * inset
        const h = box.height * inset
        regions.push([rect.left + box.left + (box.width - w) / 2, rect.top + box.top + (box.height - h) / 2, w, h, 1])
      }
    } else {
      // The sprite's body is centred at 56% of its 200×200 viewBox.
      const rx = pet * 0.39
      const ry = petH * 0.39
      regions.push([rect.left + pet / 2 - rx, rect.top + petH * 0.56 - ry, rx * 2, ry * 2, 1])
    }
    if (!els.bubble.classList.contains('hidden')) {
      const rect = els.bubble.getBoundingClientRect()
      regions.push([rect.left, rect.top, rect.width, rect.height + 8, 0])
    }
    if (!els.voiceBubble.classList.contains('hidden')) {
      const rect = els.voiceBubble.getBoundingClientRect()
      regions.push([rect.left, rect.top, rect.width, rect.height, 0])
    }
    if (!els.menu.classList.contains('hidden')) {
      const rect = els.menu.getBoundingClientRect()
      regions.push([rect.left, rect.top, rect.width, rect.height, 0])
    }
    if (!els.history.classList.contains('hidden')) {
      const rect = els.history.getBoundingClientRect()
      regions.push([rect.left, rect.top, rect.width, rect.height, 0])
    }
    return regions.map(region => region.map(value => Math.round(value)))
  }

  /** Ask the host for a window that fits the configured size; it clamps to the screen. */
  let requested = { w: 0, h: 0 }
  // One message per thumb movement is still more than the host needs, and a slider drag can ask for a
  // new size dozens of times a second.
  const RESIZE_GAP_MS = 60
  let resizeSentAt = 0
  let resizeTimer = 0

  function sendResize() {
    resizeTimer = 0
    resizeSentAt = performance.now()
    sendHost({ t: 'resize', w: requested.w, h: requested.h })
  }

  function requestWindowSize() {
    if (!cfg || !bridge) return
    // One CSS pixel is one WPF DIP: the host pins WebView2's zoom so the page can measure itself.
    // Multiplying by a ratio sampled mid-resize made the two sides chase each other.
    const width = Math.round(desiredBox())
    const { w, h } = windowSizeForBox(width, bubblesInWindow())
    const height = h
    // Hysteresis: a couple of pixels of rounding must not start a resize loop.
    if (Math.abs(w - requested.w) < 2 && Math.abs(height - requested.h) < 2) return
    requested = { w, h: height }
    resizeHoldUntil = performance.now() + 600
    // Leading + trailing throttle: the first move of a drag goes out at once, the last one still
    // arrives after the hand has stopped.
    const wait = Math.max(0, RESIZE_GAP_MS - (performance.now() - resizeSentAt))
    if (wait === 0) { clearTimeout(resizeTimer); sendResize() }
    else if (!resizeTimer) resizeTimer = setTimeout(sendResize, wait)
  }

  let loggedGeometry = ''
  let loggedAt = -Infinity
  function syncLayout() {
    if (!cfg) return
    requestWindowSize()
    requestAnimationFrame(() => {
      const regions = computeHit()
      const geometry = `${window.innerWidth}x${window.innerHeight}`
      // Throttled: a slider drag changes the viewport a dozen times a second, and the plugin's log
      // ring is small enough to lose the interesting lines to that.
      const now = performance.now()
      if (geometry !== loggedGeometry && now - loggedAt > 1000) {
        loggedGeometry = geometry
        loggedAt = now
        report('info', `geometry viewport=${geometry} host=${hostView.w}x${hostView.h} box=${boxSize()} hit=${JSON.stringify(regions[0] ?? null)}`)
      }
      const hit = JSON.stringify(regions)
      if (hit !== lastHit) { lastHit = hit; sendHost({ t: 'hit', r: regions }) }
    })
  }

  // The only resizes this window can see are the ones asked for above, plus a DPI change when it is
  // dragged to another monitor. A resize only re-lays out what the settings say; it never asks for
  // another size, so the page and the window cannot chase each other.
  let hostInfoAt = 0
  window.addEventListener('resize', () => {
    // The window has the size that was asked for, so the drawn size can trust the viewport again.
    if (Math.abs(window.innerWidth - requested.w) <= 2 && Math.abs(window.innerHeight - requested.h) <= 2) {
      resizeHoldUntil = 0
    } else if (requested.w > 0 && performance.now() - hostInfoAt > 3000) {
      // It came back smaller than it was asked for: the host is clamping to a work area this page
      // overestimated (another monitor, a changed taskbar). Ask for the real ceiling — the answer
      // moves the slider's upper end and aligns the stored value.
      reportHostInfo()
    }
    layoutPet()
  })

  /** Ask the native host for its own geometry and for the room the screen gives her. */
  function reportHostInfo() {
    hostInfoAt = performance.now()
    if (bridge) sendHost({ t: 'host-info' })
  }

  let scaleAlignedTo = 0

  /**
   * A stored size above what the screen can show would leave the slider pinned at its end while the
   * number beside it claims something else — and nothing would move when it was dragged. Align it
   * once, so the saved number is the size she actually is.
   */
  function alignScaleToScreen() {
    if (!cfg || settingsWindow || overlayWindow || heldRanges.size > 0) return
    // The host's work area is the exact number; window.screen is only trusted when there is no host
    // to ask (the plain browser preview), because a WebView2 screen report can be the physical size.
    if (bridge && !(hostView.maxW > 0 && hostView.maxH > 0)) return
    const max = scaleMax()
    if (max <= SCALE_MIN) return
    // Once per ceiling: if the host later reports a smaller work area than the screen does, the saved
    // value is aligned to that one too.
    if (Math.abs(max - scaleAlignedTo) < 0.001) return
    scaleAlignedTo = max
    const scale = Number(cfg.scale) || 1
    if (scale <= max + 0.001) return
    cfg.scale = max
    save({ scale: max })
  }

  // ---- built-in pet -------------------------------------------------------

  const SPRITE = `
    <defs>
      <radialGradient id="pet-body" cx="38%" cy="30%" r="78%">
        <stop offset="0" stop-color="#9ccbff"/><stop offset="0.55" stop-color="#4b8ef0"/><stop offset="1" stop-color="#2c6ad0"/>
      </radialGradient>
      <radialGradient id="pet-belly" cx="50%" cy="38%" r="72%">
        <stop offset="0" stop-color="#ffffff" stop-opacity="0.96"/><stop offset="1" stop-color="#d7e8ff" stop-opacity="0.88"/>
      </radialGradient>
    </defs>
    <ellipse class="pet-shadow" cx="100" cy="190" rx="56" ry="7" fill="rgba(0,0,0,0.2)"/>
    <g class="pet-whole">
      <path class="pet-ear pet-ear-l" d="M54 54 C40 30 52 12 68 20 C78 26 80 42 74 52 Z" fill="#4b8ef0" stroke="#1d3f7a" stroke-width="4" stroke-linejoin="round"/>
      <path class="pet-ear pet-ear-r" d="M146 54 C160 30 148 12 132 20 C122 26 120 42 126 52 Z" fill="#4b8ef0" stroke="#1d3f7a" stroke-width="4" stroke-linejoin="round"/>
      <ellipse cx="100" cy="112" rx="76" ry="74" fill="url(#pet-body)" stroke="#1d3f7a" stroke-width="4"/>
      <ellipse cx="100" cy="134" rx="45" ry="38" fill="url(#pet-belly)"/>
      <g class="pet-eyes">
        <g class="pet-eye"><ellipse cx="72" cy="100" rx="11" ry="14" fill="#17233d"/><circle cx="76" cy="95" r="4.2" fill="#fff"/></g>
        <g class="pet-eye"><ellipse cx="128" cy="100" rx="11" ry="14" fill="#17233d"/><circle cx="132" cy="95" r="4.2" fill="#fff"/></g>
      </g>
      <ellipse cx="50" cy="124" rx="11" ry="6.5" fill="#ff8fa3" opacity="0.6"/>
      <ellipse cx="150" cy="124" rx="11" ry="6.5" fill="#ff8fa3" opacity="0.6"/>
      <path class="pet-mouth-closed" d="M90 126 Q100 137 110 126" fill="none" stroke="#17233d" stroke-width="3.5" stroke-linecap="round"/>
      <ellipse class="pet-mouth-open" cx="100" cy="131" rx="7.5" ry="5.5" fill="#7a2b3a"/>
      <ellipse cx="76" cy="185" rx="15" ry="8" fill="#2c6ad0" stroke="#1d3f7a" stroke-width="3"/>
      <ellipse cx="124" cy="185" rx="15" ry="8" fill="#2c6ad0" stroke="#1d3f7a" stroke-width="3"/>
    </g>`

  function mountSprite() {
    els.sprite.innerHTML = SPRITE
  }

  function showSprite() {
    if (live2d.app) {
      try { live2d.app.destroy(false, { children: true }) } catch {}
      live2d.app = null
      live2d.model = null
      live2d.outlineFilter = null
      clearMotionTransition(live2d.transition)
      live2d.physicsOutputIds.clear()
      live2d.physicsOutputMask = null
    }
    // A new rig brings a different parameter set: forget both the active cues and the probes.
    // No closing clip here — the model that raised the hand is already gone.
    clearMessageAction(false)
    clearBody(false)
    body.presence.clear()
    live2d.toggleForced.clear()
    live2d.listeningPoseIds.clear()
    live2d.activeExpression = null
    live2d.visible = null
    live2d.box = null
    els.canvas.classList.add('hidden')
    els.sprite.classList.remove('hidden')
    if (thinkingActive) placeThinking()
    syncLayout()
    revealPage()
  }

  // The native window waits for this signal before it becomes visible: the first
  // composite of a WebView2 is blank, and showing it painted a white flash. It is
  // sent once the pet that will stay on screen (model or built-in sprite) is fitted.
  let revealed = false
  function revealPage() {
    if (revealed) return
    revealed = true
    // Two frames: one to paint the pet, one to make sure that frame reached the host.
    requestAnimationFrame(() => requestAnimationFrame(() => sendHost({ t: 'painted' })))
  }

  // ---- Live2D -------------------------------------------------------------

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = src
      script.onload = () => resolve()
      script.onerror = () => reject(new Error(`failed to load ${src}`))
      document.head.appendChild(script)
    })
  }

  async function loadLive2d(info) {
    panelNote = t('live2dLoading')
    if (panelOpen) renderPanel()
    if (live2d.app) showSprite()
    await loadScript(info.coreUrl)
    if (!window.Live2DCubismCore) throw new Error('Cubism Core did not initialise')
    if (!window.PIXI) await loadScript('vendor/pixi.min.js')
    if (!window.PIXI || !window.PIXI.live2d) await loadScript('vendor/pixi-live2d-display.js')
    if (!window.PIXI || !window.PIXI.live2d) throw new Error('Live2D renderer is unavailable')
    const size = CANVAS
    const app = new window.PIXI.Application({
      view: els.canvas,
      width: size,
      height: size,
      transparent: true,
      backgroundAlpha: 0,
      antialias: true,
      resolution: normalizeDpr(window.devicePixelRatio),
      autoDensity: false,
      autoStart: true,
      // The touch mask samples this canvas from a 2D context; without a preserved buffer the
      // drawing buffer may already be cleared when we read it.
      preserveDrawingBuffer: true,
    })
    const model = await window.PIXI.live2d.Live2DModel.from(info.modelUrl, { autoInteract: false, idleMotionGroup: 'Idle', motionPreload: 'IDLE' })
    // The Cubism 4 renderer packs multiple clipping regions into one texture.
    // Size that texture before the first render (including the bounds probe).
    const masks = model.internalModel.renderer?._clippingManager
    if (masks) {
      const gl = app.renderer.gl
      const maxSize = gl.getParameter(gl.MAX_TEXTURE_SIZE)
      masks.setClippingMaskBufferSize(Math.min(2048, maxSize))
    }
    applyModelTextureFiltering(model)
    app.stage.addChild(model)
    const internal = model.internalModel
    // The bundled Cubism breath table sways the head by ±7.5° / ±4° / ±5° — far too much for a pet that
    // should keep facing forward. Trim only the head channels; the body keeps its full breath.
    try {
      for (const entry of internal.breath?.getParameters?.() ?? []) {
        if (/^ParamAngle[XYZ]$/i.test(entry?.parameterId ?? '')) entry.peak *= 0.3
      }
    } catch { /* older runtimes expose no breath table */ }
    // `beforePhysicsUpdate` is not an event pixi-live2d-display ever emits, so the old hook here never
    // fired: no sway, no breathing, no blinking, no cursor gaze. `afterMotionUpdate` is emitted right
    // after the motion queue has written its parameters and before expressions, focus and physics run —
    // the only point where our own additions still reach the rig's physics chain and its draw.
    let lastPhysics = performance.now()
    internal.on('afterMotionUpdate', () => {
      const now = performance.now()
      const dt = clamp((now - lastPhysics) / 1000, 0, 1 / 30)
      lastPhysics = now
      updatePetPhysics(internal, dt)
    })
    // After physics and pose, before the draw: the only place a head offset survives this rig.
    // Body cues are written in the same place so a gesture is not overwritten by the rig's own pose.
    let lastBody = performance.now()
    internal.on('beforeModelUpdate', () => {
      const now = performance.now()
      const dt = clamp((now - lastBody) / 1000, 0, 1 / 20)
      lastBody = now
      applyGaze(internal.coreModel)
      applyBody(internal.coreModel, dt)
      if (cfg?.live2d?.motionTransition === true && live2d.transition.active) {
        const values = internal.coreModel?.getModel?.()?.parameters?.values
        if (values) {
          stepMotionTransition(live2d.transition, values, dt, live2d.physicsOutputMask)
          applyToggles(internal.coreModel)
        }
      }
    })
    // A finished click gesture leaves the rig on whatever pose its last keyframe wrote; put it back.
    internal.motionManager.on('motionFinish', () => restoreAfterGesture(internal))
    live2d.app = app
    live2d.model = model
    live2d.visible = null
    live2d.box = null
    live2d.error = ''
    live2d.gesture = false
    live2d.parts = null
    live2d.outlineFilter = null
    clearMotionTransition(live2d.transition)
    const physicsOutputs = collectPhysicsOutputs(internal)
    live2d.physicsOutputIds = physicsOutputs.ids
    live2d.physicsOutputMask = physicsOutputs.mask
    live2d.toggleForced.clear()
    live2d.listeningPoseIds.clear()
    live2d.activeExpression = null
    body.presence.clear()
    panelNote = t('loaded', { name: info.modelName || '' })
    report('info', `Live2D model loaded: ${info.modelName || 'unnamed'} (profile=${activeProfile()?.id || 'generic'})`)
    els.sprite.classList.add('hidden')
    els.canvas.classList.remove('hidden')
    app.ticker.add(() => {
      if (!live2d.model) return
      try {
        const core = live2d.model.internalModel.coreModel
        const mouthId = activePhysics().mouth || 'ParamMouthOpenY'
        if (!hasParameter(core, mouthId)) return
        const mouth = clamp(Number(cfg.physics?.mouthAmp ?? 0.65), 0, 1)
        core.setParameterValueById(mouthId, talking ? mouthLevel * mouth : 0)
      } catch {}
    })
    fitLive2d()
    // The first render starts at the full device-pixel buffer; now that the
    // model and its app exist, let the dynamic-resolution step shrink it to
    // the displayed size (the settings may have arrived before the model).
    bufferStep.size = null
    bufferStep.pendingSince = null
    clearTimeout(bufferTimer)
    syncLive2dResolution()
    // The resting part opacities are captured once the first frames have run: the pose manager writes
    // them on its first update, and a snapshot taken before that would keep parts that must stay
    // hidden. A gesture that is already running wins — wait for it to finish instead.
    const captureParts = () => {
      if (live2d.model !== model) return
      if (live2d.gesture) { setTimeout(captureParts, 500); return }
      live2d.parts = snapshotPartOpacities(internal)
    }
    setTimeout(captureParts, 500)
    if (panelOpen) renderPanel()
  }

  function fallbackLive2d(error) {
    live2d.error = String(error?.message || error)
    showSprite()
    renderPanel()
  }

  /**
   * Trilinear sampling for the model's own textures. The Cubism assets ship as
   * large images; minification without mipmaps aliases and shimmers. On PIXI 6
   * the sampling mode lives on each BaseTexture (`mipmap` + `scaleMode`), and
   * the model's loaded PIXI.Texture objects are in `model.textures` — the
   * internal Cubism renderer has no getTextureNo() accessor to walk drawables.
   */
  function applyModelTextureFiltering(model) {
    try {
      const PIXI = window.PIXI
      const loaded = Array.isArray(model?.textures) ? model.textures : []
      const bases = loaded.map(texture => texture?.baseTexture).filter(base => base && typeof base === 'object')
      const adjusted = applyTextureFiltering(bases, {
        linearScaleMode: PIXI?.SCALE_MODES?.LINEAR ?? 1,
        mipmapOn: PIXI?.MIPMAP_MODES?.ON ?? 2,
      })
      report('info', `live2d textures: ${bases.length} loaded, ${adjusted} set to mipmapped linear`)
    } catch (error) {
      report('warn', `live2d texture filtering skipped: ${error?.message || error}`)
    }
  }

  /** How long a smaller buffer must be the target before it is applied. */
  const BUFFER_SHRINK_MS = 600
  /** `size` is the drawing-buffer edge in device pixels; null = read it from the live renderer. */
  const bufferStep = { size: null, pendingSince: null }
  let bufferTimer = 0

  /**
   * Resize the drawing buffer to the currently displayed pet size. Growing is
   * immediate; shrinking waits out the debounce so a resize drag does not
   * re-allocate the buffer on every frame. The CSS box and the logical
   * coordinate space (CANVAS) never change — only the backing pixels do.
   */
  function syncLive2dResolution() {
    const app = live2d.app
    const renderer = app?.renderer
    if (!renderer) return
    if (!(bufferStep.size > 0)) {
      bufferStep.size = Math.round(renderer.screen.width * (renderer.resolution || 1))
      bufferStep.pendingSince = null
    }
    const dpr = normalizeDpr(window.devicePixelRatio)
    const full = fullBufferSize(dpr, CANVAS)
    if (!dynamicResolutionEnabled(cfg, app)) {
      clearTimeout(bufferTimer)
      bufferStep.pendingSince = null
      if (bufferStep.size !== full) {
        applyBufferSize(full)
        bufferStep.size = full
      }
      return
    }
    const target = steppedBufferSize(boxSize(), dpr, CANVAS)
    const now = performance.now()
    const step = resolveBufferStep(bufferStep, target, now, BUFFER_SHRINK_MS)
    bufferStep.size = step.size
    bufferStep.pendingSince = step.pendingSince
    clearTimeout(bufferTimer)
    if (step.changed) {
      applyBufferSize(step.size)
    } else if (step.pendingSince !== null) {
      const wait = Math.max(0, BUFFER_SHRINK_MS - (now - step.pendingSince))
      bufferTimer = setTimeout(syncLive2dResolution, wait + 16)
    }
  }

  function applyBufferSize(size) {
    const app = live2d.app
    const renderer = app?.renderer
    if (!renderer) return
    const next = Math.round(size)
    const resolution = bufferResolution(next, CANVAS)
    if (!(next > 0) || Math.abs((renderer.resolution || 1) - resolution) < 1e-6) return
    try {
      // resolution is the backing-pixel scale. The screen stays 1200x1200
      // logical: calling resize(next, next) would shrink the viewport too and
      // zoom/clip the model — it is not a resolution change in PIXI.
      renderer.resolution = resolution
      renderer.resize(CANVAS, CANVAS)
      report('info', `live2d buffer ${next}px (resolution ${resolution.toFixed(3)}) for displayed ${Math.round(boxSize())}px @${normalizeDpr(window.devicePixelRatio)}x`)
    } catch (error) {
      report('warn', `live2d buffer resize skipped: ${error?.message || error}`)
    }
  }

  /**
   * Measure the model's visible pixels, ignoring the transparent margins most
   * models carry. Fitting the drawn area (instead of the raw canvas) is what
   * keeps the pet filling its box and keeps the click region on the pet.
   */
  function measureVisibleBox(app, model) {
    const PIXI = window.PIXI
    const size = 128
    const parent = model.parent
    const saved = {
      x: model.x, y: model.y, sx: model.scale.x, sy: model.scale.y,
      ax: model.anchor.x, ay: model.anchor.y, rt: model.rotation,
      filters: model.filters, filterArea: model.filterArea,
    }
    let texture = null
    try {
      const stage = new PIXI.Container()
      if (parent) parent.removeChild(model)
      stage.addChild(model)
      model.filters = null
      model.filterArea = null
      model.anchor.set(0, 0)
      model.rotation = 0
      model.position.set(0, 0)
      model.scale.set(1)
      const local = model.getLocalBounds()
      if (!(local.width > 0) || !(local.height > 0)) throw new Error('empty bounds')
      const k = Math.min(size / local.width, size / local.height)
      model.scale.set(k)
      model.position.set(-local.x * k, -local.y * k)
      texture = PIXI.RenderTexture.create({ width: size, height: size, resolution: 1 })
      app.renderer.render(stage, { renderTexture: texture, clear: true })
      const pixels = app.renderer.extract.pixels(texture)
      let minX = size, minY = size, maxX = -1, maxY = -1
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (pixels[(y * size + x) * 4 + 3] > 8) {
            if (x < minX) minX = x
            if (y < minY) minY = y
            if (x > maxX) maxX = x
            if (y > maxY) maxY = y
          }
        }
      }
      stage.removeChild(model)
      if (parent) parent.addChild(model)
      if (maxX < 0) throw new Error('no visible pixels')
      return {
        x: minX / k + local.x,
        y: minY / k + local.y,
        width: (maxX - minX + 1) / k,
        height: (maxY - minY + 1) / k,
      }
    } catch {
      if (parent && model.parent !== parent) parent.addChild(model)
      return null
    } finally {
      if (texture) { try { texture.destroy(true) } catch {} }
      model.anchor.set(saved.ax, saved.ay)
      model.rotation = saved.rt
      model.scale.set(saved.sx, saved.sy)
      model.position.set(saved.x, saved.y)
      model.filters = saved.filters
      model.filterArea = saved.filterArea
    }
  }

  function syncLive2dOutline() {
    const model = live2d.model
    const app = live2d.app
    if (!model || !app || !window.PIXI?.Filter) return
    const style = normalizeOutlineStyle(cfg?.live2d)
    if (!outlineActive(style)) {
      model.filters = null
      model.filterArea = null
      return
    }
    if (!live2d.outlineFilter) {
      live2d.outlineFilter = new window.PIXI.Filter(undefined, OUTLINE_FRAGMENT_SHADER, {
        uColor: style.rgb.slice(),
        uThickness: 0,
      })
    }
    const logical = outlineLogicalWidth(style.width, boxSize(), CANVAS)
    live2d.outlineFilter.uniforms.uColor = style.rgb.slice()
    live2d.outlineFilter.uniforms.uThickness = logical
    live2d.outlineFilter.padding = Math.ceil(logical) + 2
    model.filterArea = app.screen
    model.filters = [live2d.outlineFilter]
  }

  function fitLive2d() {
    const model = live2d.model
    const app = live2d.app
    if (!model || !app) return
    const box = CANVAS
    const fill = 1
    const extra = clamp(Number(cfg.live2d && cfg.live2d.scale) || 1, 0.3, 3)
    const offset = clamp(Number(cfg.live2d && cfg.live2d.offsetY) || 0, -0.9, 0.9)
    if (!live2d.visible) {
      live2d.visible = measureVisibleBox(app, model)
      if (!live2d.visible) {
        model.scale.set(1)
        live2d.visible = { x: 0, y: 0, width: model.width || 1, height: model.height || 1 }
      }
    }
    const bounds = live2d.visible
    const outlinePad = outlineFitPadding(normalizeOutlineStyle(cfg?.live2d), boxSize(), box)
    const pad = Math.max(box * 0.01, outlinePad)
    const avail = Math.max(1, box - pad * 2)
    const k = Math.min(avail / bounds.width, avail / bounds.height) * fill * extra
    model.anchor.set(0, 0)
    model.scale.set(k)
    model.x = box / 2 - (bounds.x + bounds.width / 2) * k
    model.y = box - pad - (bounds.y + bounds.height) * k + offset * box
    const left = model.x + bounds.x * k
    const top = model.y + bounds.y * k
    const width = bounds.width * k
    const height = bounds.height * k
    // Canvas units -> CSS pixels of the current pet box, for hit testing.
    const scale = boxSize() / CANVAS
    live2d.box = { left: left * scale, top: top * scale, width: width * scale, height: height * scale }
    syncLive2dOutline()
    if (thinkingActive) placeThinking()
    lastHit = ''
    syncLayout()
    // The model is on screen now: this is the first frame worth showing.
    revealPage()
  }

  const sway = { target: 0, lastInput: -Infinity, angle: 0, velocity: 0, time: 0, settle: 1 }

  const gaze = { cursor: null, x: 0, y: 0, ex: 0, ey: 0, at: 0, movedAt: 0 }

  /** How long a still pointer keeps her attention before she looks forward again. */
  const GAZE_IDLE_MS = 2000

  // Where the head should point, in degrees. The writes happen in `applyGaze`, which runs after the
  // rig's physics: feeding the gaze through `AngleX/AngleY` instead put it behind a heavy pendulum
  // (`PhysicsSetting1`: Mobility 0.01, Delay 10, Scale 28), so her head drifted off to one side and
  // took many seconds to come back.
  function updateGazeTarget(dt, enabled) {
    let x = 0
    let y = 0
    let ex = 0
    let ey = 0
    const box = live2d.box
    // Only a pointer that is still moving holds her attention. Two seconds after the last movement
    // the target drops back to straight ahead, and the existing ease takes her there.
    const strength = clamp(Number(cfg.physics?.gaze ?? 0.4), 0, 2)
    const awake = performance.now() - gaze.movedAt < GAZE_IDLE_MS
    if (enabled && strength > 0 && box && gaze.cursor && !press && awake) {
      const rect = els.wrap.getBoundingClientRect()
      const dx = gaze.cursor.x - rect.left - box.left - box.width / 2
      const dy = gaze.cursor.y - rect.top - box.top - box.height * 0.23
      const distance = Math.hypot(dx, dy)
      const reach = Math.max(180, box.height * 0.85)
      const proximity = clamp((reach - distance) / (reach * 0.4), 0, 1)
      // `gaze` is the eye tracking, `headFollow` the head share: 1 → ±4° yaw, 0 keeps the head still.
      const headFollow = clamp(Number(cfg.physics?.headFollow ?? 4.4), 0, 6)
      const lookX = clamp(dx / 105, -1, 1) * proximity
      const lookY = clamp(-dy / 105, -1, 1) * proximity
      x = lookX * 4 * headFollow
      y = lookY * 2 * headFollow
      ex = lookX * 1.5 * strength
      ey = lookY * 1.5 * strength
    }
    const blend = 1 - Math.exp(-6 * dt)
    gaze.x += (x - gaze.x) * blend
    gaze.y += (y - gaze.y) * blend
    gaze.ex += (ex - gaze.ex) * blend
    gaze.ey += (ey - gaze.ey) * blend
  }

  // Added after physics and pose, just before the draw, so nothing downstream overwrites it.
  function applyGaze(core) {
    if (Math.abs(gaze.x) < 0.01 && Math.abs(gaze.y) < 0.01 && Math.abs(gaze.ex) < 0.01 && Math.abs(gaze.ey) < 0.01) return
    const channels = activePhysics().gaze || DEFAULT_PHYSICS.gaze
    if (hasParameter(core, channels.headX)) core.addParameterValueById(channels.headX, gaze.x)
    if (hasParameter(core, channels.headY)) core.addParameterValueById(channels.headY, gaze.y)
    // The eyes lead the head a little; it reads as attention rather than a stiff turn.
    if (hasParameter(core, channels.eyeX)) core.addParameterValueById(channels.eyeX, gaze.ex)
    if (hasParameter(core, channels.eyeY)) core.addParameterValueById(channels.eyeY, gaze.ey)
  }

  // ---- semantic actions & body cues ---------------------------------------
  // Four-layer composition:
  //   0. Idle motion / physics / blink / gaze
  //   1. Message-level base action (`say({ action })`, held across all chunks of one message)
  //   2. Inline transient cue (`〔词〕`, fades after `hold` seconds and falls back to Layer 1)
  //   3. Persistent profile toggles (e.g. outfit/body switches, outermost protection)
  const BODY_HOLD_MS = 3200
  const CUE = /〔([^〕]*)〕/g
  // Layer 1: message-level base state
  const messageBody = { batch: null, id: null, entries: new Map(), expression: null, slots: new Set() }
  // Layer 2: inline transient cue state; `presence` caches parameter availability per rig.
  const body = { entries: new Map(), expression: null, expressionUntil: 0, presence: new Map() }
  // Active paired-clip slots: slot -> { layer, opening, closing, timer }
  const slotClips = new Map()

  /** Cache which parameters this rig actually has: a foreign model must never be written blindly. */
  function hasParameter(core, id) {
    if (!id || !core) return false
    if (body.presence.has(id)) return body.presence.get(id)
    let present = false
    try { present = typeof core.getParameterIndex === 'function' && core.getParameterIndex(id) >= 0 } catch { present = false }
    body.presence.set(id, present)
    return present
  }

  function setEntryTarget(map, params, until) {
    for (const [id, value] of Object.entries(params || {})) {
      if (!Number.isFinite(Number(value))) continue
      const previous = map.get(id)
      map.set(id, { target: Number(value), current: previous ? previous.current : 0, until })
    }
  }

  function findExpression(nameOrFile) {
    if (!nameOrFile || !live2d.model) return null
    const target = String(nameOrFile).replace(/\\/g, '/').toLowerCase()
    const targetBase = target.split('/').pop()
    const definitions = live2d.model?.internalModel?.motionManager?.expressionManager?.definitions
      || live2d.model?.internalModel?.settings?.expressions
      || []
    const index = definitions.findIndex(entry => {
      const file = String(entry?.File ?? '').replace(/\\/g, '/').toLowerCase()
      const name = String(entry?.Name ?? '').toLowerCase()
      return name === target || file === target || file.endsWith(`/${target}`) || file.split('/').pop() === targetBase
    })
    return index >= 0 ? { index, key: target } : null
  }

  function syncExpression(now = performance.now()) {
    if (body.expression && now >= body.expressionUntil) {
      body.expression = null
      body.expressionUntil = 0
    }
    const desired = body.expression || messageBody.expression || null
    if (desired === live2d.activeExpression) return
    const manager = live2d.model?.internalModel?.motionManager?.expressionManager
    if (!desired) {
      live2d.activeExpression = null
      try { manager?.resetExpression?.() } catch {}
      return
    }
    const found = findExpression(desired)
    if (!found || typeof live2d.model?.expression !== 'function') {
      live2d.activeExpression = desired
      return
    }
    live2d.activeExpression = desired
    try { live2d.model.expression(found.index) } catch {}
  }

  function findMotion(name) {
    const target = String(name ?? '').replace(/\\/g, '/').toLowerCase()
    if (!target) return null
    const targetBase = target.split('/').pop()
    const definitions = live2d.model?.internalModel?.motionManager?.definitions || {}
    // Prefer exact path match, then basename match, then substring fallback.
    for (const matcher of [
      file => file === target,
      file => file.split('/').pop() === targetBase,
      file => file.includes(target),
    ]) {
      for (const [group, entries] of Object.entries(definitions)) {
        const index = (entries || []).findIndex(entry => matcher(String(entry?.File ?? '').replace(/\\/g, '/').toLowerCase()))
        if (index >= 0) return { group, index }
      }
    }
    return null
  }

  function findIdleMotion() {
    const definitions = live2d.model?.internalModel?.motionManager?.definitions || {}
    for (const [group, entries] of Object.entries(definitions)) {
      if (/^idle$/i.test(group) && Array.isArray(entries) && entries.length > 0) return { group, index: 0 }
    }
    return null
  }

  function previewAction(payload) {
    const model = live2d.model
    if (!model || !window.PIXI?.live2d) return
    const kind = String(payload?.kind ?? 'reset')
    if (kind === 'reset') {
      resetPose(model)
      live2d.gesture = false
      const idle = findIdleMotion()
      if (idle) {
        try { model.motion(idle.group, idle.index, window.PIXI.live2d.MotionPriority.IDLE) } catch {}
      }
      return
    }
    if (kind === 'motion') {
      resetPose(model)
      live2d.gesture = false
      const found = findMotion(payload.file)
      if (!found) return
      const priority = payload.isIdle
        ? window.PIXI.live2d.MotionPriority.IDLE
        : window.PIXI.live2d.MotionPriority.FORCE
      try {
        model.motion(found.group, found.index, priority)
      } catch (error) { report('warn', `preview motion failed: ${error.message}`) }
      return
    }
    if (kind === 'action') {
      const resolved = resolveActionSpec(activeProfile(), payload.id)
      resetPose(model)
      live2d.gesture = false
      if (!resolved || resolved.id === 'neutral') {
        const idle = findIdleMotion()
        if (idle) {
          try { model.motion(idle.group, idle.index, window.PIXI.live2d.MotionPriority.IDLE) } catch {}
        }
        return
      }
      applyActionSpec(resolved.spec, { layer: 'cue', holdMs: 60000 })
    }
  }

  function playClip(name) {
    const found = findMotion(name)
    if (!found || !live2d.model?.motion) return false
    try {
      live2d.model.motion(found.group, found.index, window.PIXI?.live2d?.MotionPriority?.FORCE ?? 3)
      return true
    } catch { return false }
  }

  function closeSlot(slot, playClosing = true) {
    const active = slotClips.get(slot)
    if (!active) return
    clearTimeout(active.timer)
    slotClips.delete(slot)
    messageBody.slots.delete(slot)
    if (playClosing && active.closing) playClip(active.closing)
  }

  function openSlotClips(spec, { layer, holdMs }) {
    if (!Array.isArray(spec.clips) || spec.clips.length < 2) return false
    const [opening, closing] = spec.clips
    const slot = spec.slot || opening
    const existing = slotClips.get(slot)
    if (existing) {
      clearTimeout(existing.timer)
      slotClips.delete(slot)
      messageBody.slots.delete(slot)
      if (existing.opening !== opening && existing.closing) playClip(existing.closing)
    }
    if (!playClip(opening)) return false
    const record = { layer, opening, closing, timer: null }
    if (layer === 'cue') {
      record.timer = setTimeout(() => {
        if (slotClips.get(slot) !== record) return
        slotClips.delete(slot)
        if (closing) playClip(closing)
      }, Math.max(300, holdMs))
    } else {
      messageBody.slots.add(slot)
    }
    slotClips.set(slot, record)
    return true
  }

  function applyActionSpec(spec, { layer = 'cue', holdMs = BODY_HOLD_MS } = {}) {
    if (!spec) return
    const until = layer === 'message' ? Infinity : performance.now() + holdMs
    const map = layer === 'message' ? messageBody.entries : body.entries
    if (spec.params) setEntryTarget(map, spec.params, until)
    if (spec.expression) {
      if (layer === 'message') messageBody.expression = spec.expression
      else {
        body.expression = spec.expression
        body.expressionUntil = until
      }
      syncExpression()
    }
    if (spec.clips) openSlotClips(spec, { layer, holdMs })
    else if (spec.motion) playClip(spec.motion)
  }

  function setMessageAction(batch, rawAction) {
    if (messageBody.batch === batch) return
    clearMessageAction(true)
    messageBody.batch = batch
    if (!rawAction) return
    const resolved = resolveActionSpec(activeProfile(), rawAction)
    if (!resolved) {
      report('info', `action skipped (no mapping): ${rawAction}`)
      return
    }
    messageBody.id = resolved.id
    if (resolved.id === 'neutral') return
    applyActionSpec(resolved.spec, { layer: 'message' })
  }

  function clearMessageAction(close) {
    messageBody.batch = null
    messageBody.id = null
    messageBody.expression = null
    for (const slot of [...messageBody.slots]) closeSlot(slot, close)
    if (close) {
      const now = performance.now()
      for (const entry of messageBody.entries.values()) { entry.target = 0; entry.until = now }
      syncExpression(now)
      return
    }
    messageBody.entries.clear()
    syncExpression()
  }

  /** Apply the tokens of one cue. Unknown names are ignored so a typo never breaks the line. */
  function runCue(tokens, holdMs, explicitHold = false) {
    const profile = activeProfile()
    for (const token of tokens) {
      const canonical = normalizeActionId(token)
      if (canonical === 'neutral') { clearBody(true); continue }
      if (token.startsWith('-')) {
        const resolved = resolveActionSpec(profile, token.slice(1))
        if (!resolved) continue
        if (resolved.spec.clips) {
          const slot = resolved.spec.slot || resolved.spec.clips[0]
          if (slotClips.get(slot)?.layer === 'cue') closeSlot(slot, true)
        }
        if (resolved.spec.expression && body.expression === resolved.spec.expression) {
          body.expression = null
          body.expressionUntil = 0
          syncExpression()
        }
        if (resolved.spec.params) {
          const now = performance.now()
          for (const id of Object.keys(resolved.spec.params)) {
            const entry = body.entries.get(id)
            if (entry) { entry.target = 0; entry.until = now }
          }
        }
        continue
      }
      // Escape hatch for direct parameter debugging.
      const direct = /^([\w.]+)\s*=\s*(-?\d+(?:\.\d+)?)$/.exec(token)
      if (direct) { setEntryTarget(body.entries, { [direct[1]]: Number(direct[2]) }, performance.now() + holdMs); continue }
      const resolved = resolveActionSpec(profile, token)
      if (!resolved) continue
      const effectiveHold = explicitHold ? holdMs : (Number(resolved.spec.hold) > 0 ? Number(resolved.spec.hold) * 1000 : holdMs)
      applyActionSpec(resolved.spec, { layer: 'cue', holdMs: effectiveHold })
    }
  }

  /** Apply Layer 3 persistent profile toggles (e.g. outfit/body switches). */
  function applyToggles(core) {
    const profile = activeProfile()
    const toggles = Array.isArray(profile?.toggles) ? profile.toggles : []
    if (!toggles.length) return
    const valueOpts = { profileState: activeProfileState(), legacyLive2d: cfg?.live2d }
    for (const toggle of toggles) {
      const value = resolveToggleValue(profile, toggle, valueOpts)
      if (toggle.type === 'enum') {
        const option = (toggle.options || []).find(opt => opt.value === value) || toggle.options?.[0]
        if (!option?.params) continue
        for (const [id, target] of Object.entries(option.params)) {
          if (!hasParameter(core, id)) continue
          // Float32 tolerance: Cubism reads 0.4 back as 0.40000000596…
          if (Math.abs(core.getParameterValueById(id) - target) > 0.001) {
            core.setParameterValueById(id, target)
          }
        }
        continue
      }
      const forcedKey = `${profile.id}:${toggle.id}`
      if (value === true) {
        for (const [id, target] of Object.entries(toggle.on || {})) {
          if (!hasParameter(core, id)) continue
          if (Math.abs(core.getParameterValueById(id) - target) > 0.001) {
            core.setParameterValueById(id, target)
          }
        }
        live2d.toggleForced.add(forcedKey)
      } else if (live2d.toggleForced.has(forcedKey)) {
        live2d.toggleForced.delete(forcedKey)
        if (toggle.off) {
          for (const [id, target] of Object.entries(toggle.off)) {
            if (!hasParameter(core, id)) continue
            core.setParameterValueById(id, target)
          }
        }
      }
    }
  }

  /** Every frame: ease Layer 1 (message base), then Layer 2 (inline cues), then Layer 3 (toggles). */
  function applyBody(core, dt) {
    const now = performance.now()
    const blend = 1 - Math.exp(-16 * dt)
    if (messageBody.entries.size) {
      for (const [id, entry] of [...messageBody.entries]) {
        if (!hasParameter(core, id)) { messageBody.entries.delete(id); continue }
        if (now >= entry.until) entry.target = 0
        entry.current += (entry.target - entry.current) * blend
        // If Layer 2 currently owns this channel, keep Layer 1's smoothed state without writing over it.
        if (!body.entries.has(id)) {
          try { core.setParameterValueById(id, entry.current) } catch { messageBody.entries.delete(id); continue }
        }
        if (entry.target === 0 && Math.abs(entry.current) < 0.01) messageBody.entries.delete(id)
      }
    }
    if (body.entries.size) {
      for (const [id, entry] of [...body.entries]) {
        if (!hasParameter(core, id)) { body.entries.delete(id); continue }
        if (now >= entry.until) entry.target = 0
        entry.current += (entry.target - entry.current) * blend
        try { core.setParameterValueById(id, entry.current) } catch { body.entries.delete(id); continue }
        if (entry.target === 0 && Math.abs(entry.current) < 0.01) body.entries.delete(id)
      }
    }
    if (body.expression && now >= body.expressionUntil) syncExpression(now)
    applyToggles(core)
  }

  /**
   * Drop every inline cue (Layer 2). `close` plays closing clips and fades parameters out instead
   * of snapping them off abruptly.
   */
  function clearBody(close) {
    for (const [slot, record] of [...slotClips]) {
      if (record.layer === 'cue') closeSlot(slot, close)
    }
    if (close) {
      const now = performance.now()
      for (const entry of body.entries.values()) { entry.target = 0; entry.until = now }
      body.expression = null
      body.expressionUntil = 0
      syncExpression(now)
      return
    }
    body.entries.clear()
    body.expression = null
    body.expressionUntil = 0
    syncExpression()
  }

  /**
   * Split a line into the text a bubble prints and the cues it carries. `at` counts printed
   * characters, so a cue fires exactly when the reveal reaches it.
   */
  function parseCues(text) {
    const source = String(text ?? '')
    const cues = []
    let display = ''
    let last = 0
    for (const match of source.matchAll(CUE)) {
      display += source.slice(last, match.index)
      let raw = match[1].trim()
      let hold = BODY_HOLD_MS
      let explicitHold = false
      const timed = /^(.*?):\s*(\d+(?:\.\d+)?)$/.exec(raw)
      if (timed) { raw = timed[1].trim(); hold = clamp(Number(timed[2]) * 1000, 200, 60000); explicitHold = true }
      const tokens = raw.split(/[\s、,，]+/).filter(Boolean)
      if (tokens.length) cues.push({ at: [...display].length, tokens, hold, explicitHold })
      last = match.index + match[0].length
    }
    display += source.slice(last)
    return { display, cues }
  }

  // The host only reports a *changed* pointer position, so a mouse that stops moving stops being
  // reported and her gaze falls back to the front after a while. Ask for the position a few times a
  // second instead, so a parked pointer keeps her attention and a distant one still releases it.
  window.setInterval(() => {
    if (!cfg || panelOpen || press || !live2d.model || overlayWindow) return
    if (clamp(Number(cfg.physics?.gaze ?? 0.4), 0, 2) <= 0) return
    sendHost({ t: 'cursor-query' })
  }, 400)

  const blink = { next: 2 + Math.random() * 3, progress: -1, length: 0.16 }

  /** Random, irregular blinks; a double blink now and then, as a person does. */
  function updateBlink(core, dt) {
    let value = 1
    if (blink.progress >= 0) {
      blink.progress += dt
      const t = blink.progress / blink.length
      if (t >= 1) { blink.progress = -1; blink.next = 2 + Math.random() * 4.5 }
      else value = Math.abs(Math.cos(Math.PI * t))
    } else {
      blink.next -= dt
      if (blink.next <= 0) {
        blink.progress = 0
        blink.length = 0.13 + Math.random() * 0.08
        if (Math.random() < 0.18) blink.next = 1.1
      }
    }
    core.setParameterValueById('ParamEyeLOpen', value)
    core.setParameterValueById('ParamEyeROpen', value)
  }

  // Idle sway channels come from the active profile's `physics.idleSway` (falling back to standard
  // `ParamBodyAngleY` for generic models without a profile).

  function updatePetPhysics(internal, deltaSeconds) {
    const dt = clamp(deltaSeconds, 0, 1 / 30)
    sway.time += dt
    const tuning = cfg.physics || {}
    const physicsSpec = activePhysics()
    const target = performance.now() - sway.lastInput < 80 ? sway.target : 0
    // Underdamped spring: acceleration follows the drag, then overshoots on release.
    sway.velocity += (Number(tuning.swayStiffness ?? 100) * (target - sway.angle) - Number(tuning.swayDamping ?? 9) * sway.velocity) * dt
    sway.angle += sway.velocity * dt
    const core = internal.coreModel
    const idle = internal.motionManager.state.currentPriority <= window.PIXI.live2d.MotionPriority.IDLE
    // Ease the sway in and out instead of switching it, or every gesture starts with a visible jump.
    sway.settle += ((idle ? 1 : 0) - sway.settle) * Math.min(1, dt * 2.5)
    const amount = Number(tuning.idleSway ?? 0.4) * sway.settle
    for (const channel of physicsSpec.idleSway || []) {
      if (hasParameter(core, channel.id)) {
        core.addParameterValueById(channel.id, amount * channel.amplitude * Math.sin((sway.time * 2 * Math.PI) / channel.period + channel.phase))
      }
    }
    if (physicsSpec.dragRoll && hasParameter(core, physicsSpec.dragRoll)) {
      core.addParameterValueById(physicsSpec.dragRoll, sway.angle)
    }
    if (physicsSpec.dragLean && hasParameter(core, physicsSpec.dragLean)) {
      core.addParameterValueById(physicsSpec.dragLean, sway.angle * 0.45 + amount * 0.35 * Math.sin((sway.time * 2 * Math.PI) / 11.3))
    }
    if (physicsSpec.breath && hasParameter(core, physicsSpec.breath)) {
      core.addParameterValueById(physicsSpec.breath, amount * 0.03 * Number(tuning.breath ?? 3.9) * Math.sin(sway.time * 1.5))
    }
    updateWindPhysics(internal, tuning, sway.time)
    // Apply toggles before physics runs so physics-linked outfit parameters take effect immediately.
    applyToggles(core)
    // Listening pose comes from the active profile (`poses.listening`), skipped cleanly on generic models.
    const listeningPose = activeProfile()?.poses?.listening
    talk.settle += (((talk.active || talk.busy || wake.collectUntil > 0) ? 1 : 0) - talk.settle) * Math.min(1, dt * 6)
    if (listeningPose && talk.settle > 0.01) {
      if (listeningPose.leanParam && hasParameter(core, listeningPose.leanParam)) {
        const sign = Number(listeningPose.leanSign) >= 0 ? 1 : -1
        core.setParameterValueById(listeningPose.leanParam, sign * Math.abs(Number(cfg?.voice?.lean ?? 14)) * talk.settle)
        live2d.listeningPoseIds.add(listeningPose.leanParam)
      }
      for (const [id, value] of Object.entries(listeningPose.params || {})) {
        if (!hasParameter(core, id)) continue
        core.setParameterValueById(id, value)
        live2d.listeningPoseIds.add(id)
      }
      talk.posed = true
    } else if (talk.posed) {
      if (listeningPose) {
        for (const id of Object.keys(listeningPose.params || {})) {
          if (hasParameter(core, id)) core.setParameterValueById(id, 0)
        }
        if (listeningPose.leanParam && hasParameter(core, listeningPose.leanParam)) {
          core.setParameterValueById(listeningPose.leanParam, 0)
        }
      }
      talk.posed = false
    }
    // Blinking writes the eye parameters outright, so it must not run while a gesture animates them.
    if (idle) updateBlink(core, dt)
    updateGazeTarget(dt, idle)
  }

  // A motion that gets interrupted keeps whatever parameter values it last wrote, so clicking again
  // during the wobble used to freeze her mid-pose with two expressions stacked on top of each other.
  // Every new gesture therefore starts from the model's own defaults: stop the queue, put every
  // parameter back, then play. (Parameters are restored by id, so extra/missing ones in other models
  // are simply ignored.) `ids` narrows the reset to one pose, leaving a running motion alone.
  /** Drive CubismPhysics' native wind vector directly (zero allocations per frame). */
  function updateWindPhysics(internal, tuning, time) {
    const options = internal?.physics?.getOption?.()
    const wind = options?.wind
    if (!wind) return
    if (tuning?.windEnabled !== true) {
      wind.x = 0
      wind.y = 0
      return
    }
    const strength = clamp(Number(tuning.windStrength ?? 0.35), 0, 1.5)
    const gust = clamp(Number(tuning.windGust ?? 0.5), 0, 1)
    if (strength <= 0) {
      wind.x = 0
      wind.y = 0
      return
    }
    const freq = clamp(Number(tuning.windFrequency ?? 1), 0.2, 3)
    const t = time * freq
    const swell = 0.5 + 0.5 * Math.sin(t * 0.78 + 0.45 * Math.sin(t * 0.29))
    const ripple = 0.5 + 0.5 * Math.sin(t * 1.85 + 1.1)
    const shaped = swell * swell * (0.72 + 0.28 * ripple)
    // gust=0 keeps a steady breeze (1.0); gust=1 creates intermittent gusts down to 0 so hair falls back.
    const floor = (1 - gust) * (1 - gust)
    const envelope = clamp(floor + (1 - floor) * shaped, 0, 1)
    const dir = tuning?.windDirection === 'left' ? -1 : 1
    wind.x = clamp(dir * strength * envelope, -1.8, 1.8)
    wind.y = clamp(strength * envelope * gust * 0.16 * Math.sin(t * 1.25 + 0.3), -0.5, 0.5)
  }

  function collectPhysicsOutputs(internal) {
    const ids = new Set()
    const outputs = internal?.physics?._physicsRig?.outputs
    if (Array.isArray(outputs)) {
      for (const output of outputs) {
        const id = output?.destination?.id
        if (typeof id === 'string' && id) ids.add(id)
      }
    }
    const params = internal?.coreModel?.getModel?.()?.parameters
    let mask = null
    if (params && ids.size > 0) {
      mask = new Uint8Array(params.count)
      for (let i = 0; i < params.count; i++) {
        if (ids.has(params.ids[i])) mask[i] = 1
      }
    }
    return { ids, mask }
  }

  function buildResetSkipIds() {
    const skip = new Set(live2d.physicsOutputIds)
    const spec = activePhysics()
    if (spec.dragRoll) skip.add(spec.dragRoll)
    if (spec.dragLean) skip.add(spec.dragLean)
    if (spec.breath) skip.add(spec.breath)
    for (const channel of spec.idleSway || []) {
      if (channel?.id) skip.add(channel.id)
    }
    const gazeSpec = spec.gaze
    if (gazeSpec) {
      if (gazeSpec.headX) skip.add(gazeSpec.headX)
      if (gazeSpec.headY) skip.add(gazeSpec.headY)
      if (gazeSpec.eyeX) skip.add(gazeSpec.eyeX)
      if (gazeSpec.eyeY) skip.add(gazeSpec.eyeY)
    }
    return skip
  }

  function resetParameters(core, ids, skipIds) {
    let parameters
    try { parameters = core?.getModel?.()?.parameters } catch { parameters = undefined }
    if (!core || !parameters) return
    for (let index = 0; index < parameters.count; index++) {
      const id = parameters.ids[index]
      if (ids && !ids.has(id)) continue
      if (skipIds && skipIds.has(id)) continue
      try { core.setParameterValueById(id, parameters.defaultValues[index]) } catch {}
    }
  }

  function releaseListeningPose() {
    const internal = live2d.model?.internalModel
    if (!internal || !live2d.listeningPoseIds.size) return
    resetParameters(internal.coreModel, live2d.listeningPoseIds)
    live2d.listeningPoseIds.clear()
  }

  function captureTransition(modelOrInternal) {
    if (cfg?.live2d?.motionTransition !== true) return
    const core = modelOrInternal?.coreModel ?? modelOrInternal?.internalModel?.coreModel
    const values = core?.getModel?.()?.parameters?.values
    if (values) beginMotionTransition(live2d.transition, values)
  }

  function resetPose(model) {
    if (!model) return
    captureTransition(model)
    const internal = model.internalModel
    try { internal?.motionManager?.stopAllMotions() } catch (error) { report('warn', `motion reset failed: ${error.message}`) }
    // A cue belongs to the line that wrote it: once the pose is reset, the face goes back too.
    clearMessageAction(true)
    clearBody(true)
    resetParameters(internal?.coreModel, undefined, buildResetSkipIds())
  }

  // A gesture clip can end on a *swapped* pose: this rig's "切出来" clips fade the default hand out
  // and a prop in, and only the matching "切回" clip brings the hand back. Played alone as a click
  // gesture, she stayed with the default hand at near-zero opacity, drawn over the idle motion — the
  // "did not fully recover" look. So a finished gesture always returns to the resting pose.
  //
  // Motion clips can also animate PartOpacity directly (`Target: "PartOpacity"` in the .motion3.json),
  // which no parameter reset can reach; the opacities measured right after load are kept as the
  // resting state and put back afterwards.
  function snapshotPartOpacities(internal) {
    const core = internal?.coreModel
    if (!core || typeof core.getPartCount !== 'function') return null
    let count = 0
    try { count = core.getPartCount() } catch { return null }
    const values = new Array(count)
    for (let index = 0; index < count; index++) {
      try { values[index] = core.getPartOpacityByIndex(index) } catch { values[index] = 1 }
    }
    return values
  }

  function restorePartOpacities(internal, values) {
    const core = internal?.coreModel
    if (!core || !values || typeof core.setPartOpacityByIndex !== 'function') return
    for (let index = 0; index < values.length; index++) {
      try { core.setPartOpacityByIndex(index, values[index]) } catch {}
    }
  }

  function restoreAfterGesture(internal) {
    if (!live2d.gesture) return
    captureTransition(internal)
    live2d.gesture = false
    if (activeProfile()?.reset?.restorePartOpacities !== false) restorePartOpacities(internal, live2d.parts)
    resetParameters(internal?.coreModel, undefined, buildResetSkipIds())
  }

  function tapMotion() {
    const model = live2d.model
    if (!model || !window.PIXI || !window.PIXI.live2d) return false
    const groups = model.internalModel.motionManager.definitions || {}
    const idlePatterns = Array.isArray(activeProfile()?.motions?.idle) && activeProfile().motions.idle.length
      ? activeProfile().motions.idle.map(name => String(name).toLowerCase())
      : ['idle.motion3.json']
    const isIdleFile = fileRef => {
      const normalized = String(fileRef ?? '').replace(/\\/g, '/').toLowerCase()
      const base = normalized.split('/').pop()
      return idlePatterns.some(pat => normalized === pat || base === pat || normalized.endsWith(`/${pat}`))
    }
    // `Clips` is the raw hand-gesture library for body cues: a click must not play half an arm
    // motion, so it is skipped here and only the composed scenes take part in the tap gesture.
    const clips = Object.entries(groups)
      .filter(([group]) => !/^idle$/i.test(group) && group !== 'Clips')
      .flatMap(([group, entries]) => entries.flatMap((clip, index) => isIdleFile(clip?.File) ? [] : [{ group, index }]))
    if (!clips.length) return false
    const choices = clips.length === 1 ? clips : clips.filter(clip => `${clip.group}:${clip.index}` !== live2d.lastClip)
    // Never let the previous gesture bleed into this one: back to the resting pose first.
    resetPose(model)
    const { group, index } = choices[Math.floor(Math.random() * choices.length)]
    live2d.lastClip = `${group}:${index}`
    live2d.gesture = false
    // The promise resolves when the motion has *started*; only then does the finish event belong to
    // this gesture (the queue is briefly empty between `resetPose` and the first frame).
    model.motion(group, index, window.PIXI.live2d.MotionPriority.FORCE)
      .then(started => { if (started) live2d.gesture = true })
      .catch(error => { report('warn', `Live2D motion failed: ${error.message}`); resetPose(model) })
    return true
  }

  // ---- sound and effects --------------------------------------------------

  function getAudioContext() {
    if (!audioContext) {
      const Ctor = window.AudioContext || window.webkitAudioContext
      if (!Ctor) return null
      try { audioContext = new Ctor() } catch { return null }
    }
    if (audioContext.state === 'suspended') audioContext.resume().catch(() => {})
    return audioContext
  }

  /** The "啵" (pop): a short rising chirp with a soft click on the attack. */
  function playPop(volume) {
    const context = getAudioContext()
    if (!context || volume <= 0) return
    const now = context.currentTime
    const level = clamp(volume, 0, 1)
    const osc = context.createOscillator()
    const gain = context.createGain()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(320, now)
    osc.frequency.exponentialRampToValueAtTime(1150, now + 0.045)
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.12)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.02, level * 0.9), now + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.17)
    osc.connect(gain)
    gain.connect(context.destination)
    osc.start(now)
    osc.stop(now + 0.19)
    const length = Math.floor(context.sampleRate * 0.018)
    const buffer = context.createBuffer(1, length, context.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length)
    const noise = context.createBufferSource()
    noise.buffer = buffer
    const noiseGain = context.createGain()
    noiseGain.gain.value = level * 0.22
    noise.connect(noiseGain)
    noiseGain.connect(context.destination)
    noise.start(now)
  }

  const clickMotions = [
    ['scale(1.14, .83)', 'scale(.95, 1.07)', 'scale(1.02, .98)'],
    ['scale(1.06, .92)', 'translateY(-14px)', 'scale(1.05, .96)'],
    ['rotate(-5deg)', 'rotate(4deg)', 'rotate(-2deg)'],
    ['translateX(7px) rotate(3deg)', 'translateX(-5px) rotate(-2deg)', 'translateX(2px)'],
  ]
  let lastClickMotion = -1
  let clickAnimation

  function clickEffect() {
    const choices = clickMotions.map((_, index) => index).filter(index => index !== lastClickMotion)
    lastClickMotion = choices[Math.floor(Math.random() * choices.length)]
    clickAnimation?.cancel()
    // Drop the leftover mid-air transform too, or a click during the wobble left her tilted.
    els.wrap.style.transform = 'translateX(-50%)'
    // Her rig's own motions take over when a model is loaded; the CSS wobble is the sprite fallback.
    if (!tapMotion() && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const frames = ['', ...clickMotions[lastClickMotion], ''].map(pose => ({ transform: `translateX(-50%) ${pose}` }))
      clickAnimation = els.wrap.animate(frames, { duration: 440, easing: 'ease-in-out' })
    }
    if (cfg && cfg.clickSound) playPop(Number(cfg.soundVolume) || 0)
  }

  // ---- speech queue -------------------------------------------------------

  // Set while a decoded clip drives the mouth from its own loudness (`voiceLevels`); the sine
  // fallback below only runs when no audio is available (SAPI, or a failed decode).
  let audioMouth = null

  function setTalking(value) {
    talking = value
    document.body.classList.toggle('talking', value)
    if (!value) mouthLevel = 0
    else {
      const started = performance.now()
      const flap = () => {
        if (!talking) return
        if (!audioMouth) {
          const phase = (performance.now() - started) / 105
          mouthLevel = 0.2 + 0.8 * Math.abs(Math.sin(phase)) * (0.6 + 0.4 * Math.sin(phase / 3.3) ** 2)
        }
        requestAnimationFrame(flap)
      }
      requestAnimationFrame(flap)
    }
  }

  // ---- bubbles ------------------------------------------------------------
  // Two independent windows owned by the native host: one over her head for what she says, one on her
  // chest for what the microphone heard. Without the host (plain browser) the page's own bubble is used.
  //
  // With `bubble.inWindow` the same two bubbles are drawn inside the pet window instead, so an
  // OBS Window Capture of `Fish with U` includes them. Speech grows upward from the head anchor
  // into the reserved strip (and may cover the top of the model when long); the voice bubble
  // stays centred on its chest anchor.

  const bubblesInWindow = () => !overlayWindow && !settingsWindow && !historyWindow && cfg?.bubble?.inWindow === true && !!bridge

  /** Reserved strip above the model in the current mode; 0 when bubbles stay native. */
  function bubbleHeadroomNow() {
    return bubblesInWindow() ? bubbleHeadroom(boxSize()) : 0
  }

  /** Place one in-window bubble from its settings anchor over the measured model box. */
  function placeInWindowBubble(kind) {
    const node = kind === 'voice' ? els.voiceBubble : els.bubble
    if (!node || node.classList.contains('hidden')) return
    node.classList.add('in-window')
    // Measure at the origin so `fit-content` sees the full window width while typing grows the line.
    node.style.left = '0px'
    node.style.top = '0px'
    const width = node.offsetWidth
    const height = node.offsetHeight
    if (!width) return
    const rect = els.wrap.getBoundingClientRect()
    const modelBox = live2d.box
      ? { left: rect.left + live2d.box.left, top: rect.top + live2d.box.top, width: live2d.box.width, height: live2d.box.height }
      : { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
    const place = (cfg.bubble && cfg.bubble[kind]) || {}
    const anchor = clamp(Number(place.anchor ?? (kind === 'voice' ? 0.64 : 0)), -0.5, 1.5)
    const placed = inWindowBubblePlacement({
      box: modelBox,
      anchor,
      offsetX: Number(place.offsetX) || 0,
      offsetY: (Number(place.offsetY) || 0) + (kind === 'speech' ? -4 : 0),
      width,
      height,
    })
    const left = clamp(placed.left, 0, Math.max(0, window.innerWidth - width))
    node.style.left = `${left}px`
    node.style.top = `${clampBubbleTop(placed.top, height, window.innerHeight)}px`
    node.style.transform = 'none'
  }

  /** Show/hide the in-window bubbles from what is currently on screen; used on mode switches. */
  function syncInWindowBubbles() {
    if (!bubblesInWindow()) return
    els.bubble.classList.add('in-window')
    els.voiceBubble.classList.add('in-window')
    if (shownBubbles.speech) {
      els.bubbleText.textContent = shownBubbles.speech
      els.bubble.classList.remove('hidden')
      placeInWindowBubble('speech')
    } else els.bubble.classList.add('hidden')
    if (shownBubbles.voice) {
      els.voiceBubbleText.textContent = shownBubbles.voice
      els.voiceBubble.classList.remove('hidden')
      placeInWindowBubble('voice')
    } else els.voiceBubble.classList.add('hidden')
  }

  function bubbleAnchor(kind) {
    const rect = els.wrap.getBoundingClientRect()
    const box = live2d.box
    const left = box ? rect.left + box.left : rect.left
    const top = box ? rect.top + box.top : rect.top
    const width = box ? box.width : rect.width
    const height = box ? box.height : rect.height
    // Each bubble has its own anchor: 0 sits above her head, 1 at her feet.
    const place = (cfg.bubble && cfg.bubble[kind]) || {}
    const anchor = clamp(Number(place.anchor ?? (kind === 'voice' ? 0.55 : 0)), -0.5, 1.5)
    return {
      x: left + width / 2 + (Number(place.offsetX) || 0),
      y: top + height * anchor + (Number(place.offsetY) || 0),
      above: anchor <= 0.02,
    }
  }

  const shownBubbles = { speech: '', voice: '', wave: false }

  // Every speech message as it starts to appear, oldest first; the history box renders the
  // same order, so the newest message ends up at the bottom. One entry per message, holding
  // the line before splitText cut it into bubbles. Session only: reloading the pet page
  // clears the list.
  const bubbleHistory = []
  // The history window's own copy, oldest first too, fed by the host's relays (see
  // onHostMessage); the pet page never renders from it.
  let historyViewEntries = []

  function recordBubbleHistory(text) {
    if (settingsWindow || historyWindow) return
    const entry = pushBubbleHistory(bubbleHistory, text, Date.now())
    if (!entry) return
    if (!els.history.classList.contains('hidden')) renderHistory(null, true)
    // Keep an open history window current without resending the whole list each message.
    if (bridge) sendHost({ t: 'history-entry', entry })
  }

  function hostBubble(kind, text, visible, wave) {
    if (!bridge) return false
    if (visible === false) shownBubbles[kind] = ''
    else {
      shownBubbles[kind] = text || ''
      if (kind === 'voice') shownBubbles.wave = wave === true
    }
    publishOverlayBubble(kind, text, visible, wave)
    if (bubblesInWindow()) {
      const node = kind === 'voice' ? els.voiceBubble : els.bubble
      const textNode = kind === 'voice' ? els.voiceBubbleText : els.bubbleText
      if (visible === false || !text) {
        node.classList.add('hidden')
        textNode.textContent = ''
      } else {
        node.classList.add('in-window')
        textNode.textContent = text
        node.classList.remove('hidden')
        requestAnimationFrame(() => placeInWindowBubble(kind))
      }
      lastHit = ''
      syncLayout()
      return true
    }
    const anchor = bubbleAnchor(kind)
    const style = cfg.bubble || {}
    // One bubble shows the whole line (it wraps); only this budget can stop it growing. The input
    // bubble has its own, much smaller budget: a transcript longer than a couple of sentences is
    // unreadable over her chest.
    const budget = kind === 'voice'
      ? clamp(Number(style.voice?.maxChars ?? 100) || 100, 20, 2000)
      : clamp(Number(style.maxChars) || 300, 40, 2000)
    return sendHost({
      t: 'bubble', kind, text: text || '', x: anchor.x, y: anchor.y, above: anchor.above,
      // Where inside the window, as a fraction: the host multiplies it by its own window size, so a
      // DPI or resolution mismatch cannot push the bubble away from her.
      kx: anchor.x / Math.max(1, window.innerWidth || 1),
      ky: anchor.y / Math.max(1, window.innerHeight || 1),
      visible: visible !== false,
      wave: wave === true,
      max: Math.round(budget),
      fontSize: Number(style.fontSize) || 13,
      color: style.color || '',
      background: style.background || '',
      fontFamily: style.fontFamily || '',
    })
  }

  let overlayPublishTimer = 0
  let overlayPublishPending = null

  /**
   * Mirror the bubble the desktop page is showing to the OBS overlay pages. The typewriter reveal
   * calls this on every step, so coalesce to at most one small loopback POST per ~50 ms.
   */
  function publishOverlayBubble(kind, text, visible, wave) {
    if (overlayWindow || !bridge) return
    overlayPublishPending = { kind, text: text || '', visible: visible !== false, wave: wave === true }
    if (overlayPublishTimer) return
    overlayPublishTimer = setTimeout(() => {
      overlayPublishTimer = 0
      const data = overlayPublishPending
      overlayPublishPending = null
      if (data) api('overlay-bubble', data).catch(() => {})
    }, 50)
  }

  function setBubbleText(text) {
    els.bubbleText.textContent = text
    hostBubble('speech', text)
  }

  let voiceBubbleTimer = null
  let voiceStatusTimer = null
  // While the editable transcript box is shown: { base, at, recording }.
  let voiceInput = null

  function insertAt(text, at, extra) {
    const pos = Math.max(0, Math.min(text.length, Number(at) || 0))
    return text.slice(0, pos) + extra + text.slice(pos)
  }

  function setVoiceStatus(text) {
    clearTimeout(voiceStatusTimer)
    if (text) { els.voiceStatus.textContent = text; els.voiceStatus.classList.remove('hidden') }
    else els.voiceStatus.classList.add('hidden')
  }

  function autoGrowVoiceInput() {
    const node = els.voiceInput
    node.style.height = 'auto'
    node.style.height = `${Math.min(96, Math.max(24, node.scrollHeight))}px`
  }

  function placeVoiceBubble() {
    autoGrowVoiceInput()
    if (els.voiceBubble.classList.contains('hidden')) return
    placeInWindowBubble('voice')
    syncLayout()
  }

  // Font-size / DPI / window-size changes re-wrap the text: grow the box again.
  window.addEventListener('resize', () => {
    if (!voiceInput) return
    autoGrowVoiceInput()
    requestAnimationFrame(() => placeVoiceBubble())
  })

  /** Read-only bubble text (listening / live partial / sending). Keeps any pending transcript state. */
  function showReadOnlyVoice(text) {
    clearTimeout(voiceBubbleTimer)
    els.voiceInput.classList.add('hidden')
    els.voiceBubbleText.classList.remove('hidden')
    els.voiceActions.classList.add('hidden')
    els.voiceStatus.classList.add('hidden')
    if (!bubblesInWindow() && bridge) els.voiceBubble.classList.add('hidden')
    if (!text) { hostBubble('voice', '', false); return }
    hostBubble('voice', text, true)
  }

  /** Mic-button continuation: keep the editable box and its buttons visible while recording. */
  function showRecordingVoiceInput() {
    clearTimeout(voiceBubbleTimer)
    els.voiceBubbleText.classList.add('hidden')
    els.voiceInput.classList.remove('hidden')
    els.voiceInput.readOnly = true
    els.voiceInput.value = voiceInput.base
    autoGrowVoiceInput()
    els.voiceSend.title = t('voiceSend')
    els.voiceSend.setAttribute('aria-label', t('voiceSend'))
    els.voiceSend.disabled = true
    els.voiceMic.title = t('voiceMic')
    els.voiceMic.setAttribute('aria-label', t('voiceMic'))
    els.voiceMic.classList.add('recording')
    els.voiceCancel.textContent = '✕'
    els.voiceCancel.title = t('voiceCancelSend')
    els.voiceCancel.setAttribute('aria-label', t('voiceCancelSend'))
    els.voiceActions.classList.remove('hidden')
    els.voiceBubble.classList.remove('hidden')
    setVoiceStatus('')
    if (bridge) sendHost({ t: 'focus', v: true })
    placeVoiceBubble()
    requestAnimationFrame(() => placeVoiceBubble())
    syncLayout()
  }

  /** Leave editable-input mode and restore the plain read-only text node. */
  function closeVoiceInput() {
    if (!voiceInput) return
    voiceInput = null
    els.voiceInput.classList.add('hidden')
    els.voiceInput.readOnly = false
    els.voiceBubbleText.classList.remove('hidden')
    els.voiceActions.classList.add('hidden')
    els.voiceMic.classList.remove('recording')
    els.voiceSend.disabled = false
    setVoiceStatus('')
    if (bridge && !panelOpen) sendHost({ t: 'focus', v: false })
  }

  /** The chest bubble: listening state and the transcript, never spoken and never queued as speech. */
  function showVoiceBubble(text, holdMs, wave) {
    clearTimeout(voiceBubbleTimer)
    closeVoiceInput()
    if (!bubblesInWindow() && bridge) els.voiceBubble.classList.add('hidden')
    if (!text) { hostBubble('voice', '', false); return }
    hostBubble('voice', text, true, wave)
    if (holdMs > 0) voiceBubbleTimer = setTimeout(() => hostBubble('voice', '', false), holdMs)
  }

  /** Show the final transcript in an editable box with Send / mic / cancel buttons (manualSend mode). */
  function openVoiceInput(text) {
    clearTimeout(voiceBubbleTimer)
    const base = String(text ?? '')
    voiceInput = { base, at: base.length, recording: false }
    els.voiceBubbleText.classList.add('hidden')
    els.voiceInput.classList.remove('hidden')
    els.voiceInput.readOnly = false
    els.voiceInput.value = base
    // Measure synchronously: a hidden/occluded window may throttle requestAnimationFrame.
    autoGrowVoiceInput()
    els.voiceSend.title = t('voiceSend')
    els.voiceSend.setAttribute('aria-label', t('voiceSend'))
    els.voiceSend.disabled = !base.trim()
    els.voiceMic.title = t('voiceMic')
    els.voiceMic.setAttribute('aria-label', t('voiceMic'))
    els.voiceMic.classList.remove('recording')
    els.voiceCancel.textContent = '✕'
    els.voiceCancel.title = t('voiceCancelSend')
    els.voiceCancel.setAttribute('aria-label', t('voiceCancelSend'))
    els.voiceActions.classList.remove('hidden')
    // Native bubble windows cannot carry buttons: draw this one in-page so it can.
    if (!bubblesInWindow() && bridge) sendHost({ t: 'bubble', kind: 'voice', text: '', visible: false })
    els.voiceBubble.classList.add('in-window')
    els.voiceBubble.classList.remove('hidden')
    els.voiceBubbleText.textContent = base
    publishOverlayBubble('voice', base, true)
    setVoiceStatus('')
    if (bridge) sendHost({ t: 'focus', v: true })
    placeVoiceBubble()
    requestAnimationFrame(() => {
      placeVoiceBubble()
      els.voiceInput.focus()
      try { els.voiceInput.setSelectionRange(base.length, base.length) } catch {}
    })
    syncLayout()
  }

  /** Finish a recording: insert the new text at the saved caret and show the editable box. */
  function finishVoiceInput(newText) {
    if (!voiceInput) return
    const base = voiceInput.base
    const at = voiceInput.at
    const extra = String(newText || '').trim()
    const merged = extra ? insertAt(base, at, extra) : base
    const caret = extra ? at + extra.length : Math.min(at, merged.length)
    voiceInput = { base: merged, at: caret, recording: false }
    els.voiceInput.classList.remove('hidden')
    els.voiceInput.readOnly = false
    els.voiceInput.value = merged
    autoGrowVoiceInput()
    els.voiceBubbleText.classList.add('hidden')
    els.voiceSend.title = t('voiceSend')
    els.voiceSend.setAttribute('aria-label', t('voiceSend'))
    els.voiceSend.disabled = !merged.trim()
    els.voiceMic.title = t('voiceMic')
    els.voiceMic.setAttribute('aria-label', t('voiceMic'))
    els.voiceMic.classList.remove('recording')
    els.voiceCancel.textContent = '✕'
    els.voiceCancel.title = t('voiceCancelSend')
    els.voiceCancel.setAttribute('aria-label', t('voiceCancelSend'))
    els.voiceActions.classList.remove('hidden')
    if (!bubblesInWindow() && bridge) sendHost({ t: 'bubble', kind: 'voice', text: '', visible: false })
    els.voiceBubble.classList.add('in-window')
    els.voiceBubbleText.textContent = merged
    setVoiceStatus('')
    if (bridge) sendHost({ t: 'focus', v: true })
    els.voiceBubble.classList.remove('hidden')
    publishOverlayBubble('voice', merged, true)
    placeVoiceBubble()
    requestAnimationFrame(() => {
      placeVoiceBubble()
      els.voiceInput.focus()
      try { els.voiceInput.setSelectionRange(caret, caret) } catch {}
    })
    syncLayout()
  }

  /** Restore the box (or fall back to a plain message) when recognition produced nothing / failed. */
  function failVoiceInput(kind) {
    const message = kind === 'failed' ? t('voiceFailed') : t('voiceEmpty')
    if (voiceInput) {
      if (voiceInput.base.trim()) {
        finishVoiceInput('')
        setVoiceStatus(message)
        voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 3000)
      } else {
        closeVoiceInput()
        showVoiceBubble(message, kind === 'failed' ? 3000 : 2500)
      }
    } else {
      showVoiceBubble(message, kind === 'failed' ? 3000 : 2500)
    }
  }

  els.voiceSend.addEventListener('click', async event => {
    event.stopPropagation()
    if (!voiceInput || voiceInput.recording) return
    const text = els.voiceInput.value.trim()
    if (!text) return
    closeVoiceInput()
    try {
      const result = await api('voice-text', { text })
      showVoiceResult(text, result)
    } catch (error) {
      report('warn', `voice send: ${error && error.message || error}`)
      showVoiceBubble(t('voiceFailed'), 3000)
    }
  })

  els.voiceCancel.addEventListener('click', event => {
    event.stopPropagation()
    if (!voiceInput) return
    const wasRecording = voiceInput.recording
    if (wasRecording && talk.active) { void cancelListening(); return }
    // Discard the recognized transcript: nothing is sent to the conversation.
    closeVoiceInput()
    showVoiceBubble(t('voiceCancelled'), 1500)
  })

  els.voiceMic.addEventListener('click', event => {
    event.stopPropagation()
    if (!voiceInput) return
    if (voiceInput.recording) {
      if (talk.active) void stopListening()
      else finishVoiceInput('')
      return
    }
    if (talk.active || talk.busy) return
    const base = els.voiceInput.value
    const caret = typeof els.voiceInput.selectionStart === 'number' ? els.voiceInput.selectionStart : base.length
    voiceInput.base = base
    voiceInput.at = Math.min(caret, base.length)
    voiceInput.recording = true
    talk.fromMic = true
    void startListening()
  })

  els.voiceInput.addEventListener('input', () => {
    if (!voiceInput) return
    voiceInput.base = els.voiceInput.value
    if (typeof els.voiceInput.selectionStart === 'number') voiceInput.at = els.voiceInput.selectionStart
    els.voiceSend.disabled = voiceInput.recording || !els.voiceInput.value.trim()
    autoGrowVoiceInput()
    if (els.voiceBubble.classList.contains('hidden')) return
    placeInWindowBubble('voice')
    syncLayout()
  })

  els.voiceInput.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return
    if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); els.voiceSend.click() }
    else if (event.key === 'Escape') { event.preventDefault(); els.voiceCancel.click() }
  })
  els.voiceInput.addEventListener('keyup', () => {
    if (voiceInput && typeof els.voiceInput.selectionStart === 'number') voiceInput.at = els.voiceInput.selectionStart
  })

  /** Peak level of one microphone buffer, as 0–1 for the input bubble's waveform. */
  function levelOf(buffer) {
    let peak = 0
    for (let i = 0; i < buffer.length; i += 8) {
      const value = Math.abs(buffer[i])
      if (value > peak) peak = value
    }
    return clamp(peak * 1.8, 0, 1)
  }

  function showBubble(text, remaining) {
    // The "还有 N 段" queue hint stays out of the visible bubble (and OBS captures):
    // the next chunk simply follows; the queue itself is still tracked internally.
    els.bubbleMore.classList.add('hidden')
    els.bubbleMore.textContent = ''
    els.bubble.title = t('clickHint')
    if (!bridge || bubblesInWindow()) els.bubble.classList.remove('hidden')
    setBubbleText(text)
    els.bubble.style.animation = 'none'
    void els.bubble.offsetWidth
    els.bubble.style.animation = ''
    lastHit = ''
    syncLayout()
  }

  function hideBubble() {
    reveal = null
    clearBody(true)
    hostBubble('speech', '', false)
    els.bubble.classList.add('hidden')
    lastHit = ''
    syncLayout()
  }

  function waitSpeech(id, timeoutMs) {
    return new Promise(resolve => {
      const finish = ok => { clearTimeout(timer); speechWaiters.delete(id); resolve(ok) }
      const timer = setTimeout(() => finish(false), timeoutMs)
      speechWaiters.set(id, finish)
    })
  }

  /** Wait for the native host to report that a clip has actually started sounding. */
  function waitSpeechStart(id, timeoutMs) {
    if (!bridge) return Promise.resolve(false)
    return new Promise(resolve => {
      const finish = ok => { clearTimeout(timer); speechStartWaiters.delete(id); resolve(ok === true) }
      const timer = setTimeout(() => finish(false), timeoutMs)
      speechStartWaiters.set(id, finish)
    })
  }

  /**
   * Loudness-normalise a decoded clip the way the Web Audio gain stage does, so the
   * host-played WAV sounds at the same level the page would have produced.
   */
  function hostClipGain(audioBuffer, volume) {
    let squares = 0
    let count = 0
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
      const data = audioBuffer.getChannelData(channel)
      for (let i = 0; i < data.length; i += 4) {
        const value = data[i]
        squares += value * value
        count++
      }
    }
    const rms = Math.sqrt(squares / Math.max(1, count))
    return clamp(rms > 1e-5 ? clamp(0.16 / rms, 1, 12) * volume : volume, 0, 12)
  }

  /**
   * Play a decoded clip through PetHost.exe and drive the mouth from its own envelope.
   * Returns null when the host path is unavailable or fails, so the caller can fall back
   * to Web Audio playback in the page.
   */
  async function playHostSpeech(audioBuffer, volume, { onProgress, onStart, signal } = {}) {
    if (!bridge) return null
    signal?.throwIfAborted()
    const channels = []
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) channels.push(audioBuffer.getChannelData(channel))
    channels.rate = audioBuffer.sampleRate
    const blob = wavFromSamples(channels, hostClipGain(audioBuffer, volume))
    let file
    try {
      file = await uploadHostAudio(blob, { token, signal })
    } catch {
      return null
    }

    const id = `h${++idCounter}`
    const mouth = voiceLevels(audioBuffer)
    mouth.startedAt = 0
    audioMouth = mouth
    const started = waitSpeechStart(id, 4000)
    const ended = waitSpeech(id, Math.max(8000, (audioBuffer.duration + 30) * 1000))
    const abort = () => {
      sendHost({ t: 'stop-audio' })
      if (audioMouth === mouth) { audioMouth = null; mouthLevel = 0 }
    }
    signal?.addEventListener('abort', abort, { once: true })
    let sent = false
    try {
      sent = sendHost({ t: 'play-audio', id, file })
      if (!sent) return null
      const began = await Promise.race([started, ended.then(() => false)])
      // If the host ended the clip instantly (bad file), let the fallback try instead of
      // silently swallowing the line; a real start means playback is under way.
      if (!began) {
        const ok = await ended
        if (ok !== true) return null
      }
      mouth.startedAt = performance.now()
      onStart?.()
      const tick = () => {
        if (audioMouth !== mouth) return
        const elapsed = performance.now() - mouth.startedAt
        onProgress?.(audioBuffer.duration, elapsed / 1000)
        const index = Math.floor(elapsed / mouth.stepMs)
        mouthLevel = index < mouth.frames.length ? mouth.frames[index] : 0
        requestAnimationFrame(tick)
      }
      tick()
      const ok = await ended
      if (signal && !signal.aborted && ok !== true) return null
      return audioBuffer.duration
    } catch (error) {
      if (signal?.aborted) throw error
      return null
    } finally {
      signal?.removeEventListener('abort', abort)
      if (audioMouth === mouth) { audioMouth = null; mouthLevel = 0 }
      if (!sent) { speechWaiters.delete(id); speechStartWaiters.delete(id) }
    }
  }

  /** Append one chunk's loudness envelope (33 ms RMS frames, normalised per chunk) to the mouth timeline. */
  function appendMouthFrames(mouth, samples, rate) {
    const step = Math.max(1, Math.round((rate * mouth.stepMs) / 1000))
    const count = Math.max(1, Math.ceil(samples.length / step))
    const frames = new Float32Array(count)
    for (let index = 0; index < count; index++) {
      const from = index * step
      const to = Math.min(from + step, samples.length)
      let sum = 0
      for (let i = from; i < to; i++) sum += samples[i] * samples[i]
      frames[index] = Math.sqrt(sum / Math.max(1, to - from))
    }
    const sorted = Float32Array.from(frames).sort()
    const loud = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0
    const floor = loud * 0.06
    for (let index = 0; index < count; index++) {
      frames[index] = loud > 1e-6 ? clamp((frames[index] - floor) / (loud - floor), 0, 1) : 0
    }
    const merged = new Float32Array(mouth.frames.length + count)
    merged.set(mouth.frames, 0)
    merged.set(frames, mouth.frames.length)
    mouth.frames = merged
  }

  function bytesToBase64(bytes) {
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + chunk)))
    }
    return btoa(binary)
  }

  /**
   * Stream a MiniMax PCM response through PetHost's waveOut player: each chunk is
   * loudness-scaled here, then queued on the host so sound starts before synthesis
   * finishes and is owned by PetHost.exe (OBS window audio capture records it).
   * Returns null when the host stream cannot start so the caller can fall back.
   */
  async function playHostStreamingSpeech(prepared, volume, { onProgress, onStart, signal } = {}) {
    if (!prepared?.response) return playHttpSpeech(prepared, volume, { onProgress, onStart, signal })
    if (!bridge) return null
    signal?.throwIfAborted()
    const { response, rate } = prepared
    const id = `hs${++idCounter}`
    const decoder = createPcm16Decoder()
    const mouth = { frames: new Float32Array(0), stepMs: 33, startedAt: 0 }
    audioMouth = mouth
    const started = waitSpeechStart(id, 6000)
    const ended = waitSpeech(id, 600000)
    const abort = () => { sendHost({ t: 'stop-audio' }) }
    signal?.addEventListener('abort', abort, { once: true })
    let sent = false
    let totalSamples = 0
    const tick = () => {
      if (audioMouth !== mouth) return
      const elapsed = performance.now() - mouth.startedAt
      const index = Math.floor(elapsed / mouth.stepMs)
      mouthLevel = index < mouth.frames.length ? mouth.frames[index] : 0
      onProgress?.(totalSamples / rate, elapsed / 1000)
      requestAnimationFrame(tick)
    }
    try {
      sent = sendHost({ t: 'audio-stream-open', id, rate, channels: 1 })
      if (!sent) return null
      // Start the mouth clock (and the reveal cues) when the host reports the first sound.
      started.then(began => {
        if (!began || audioMouth !== mouth) return
        mouth.startedAt = performance.now()
        onStart?.()
        tick()
      })
      const reader = response.body?.getReader()
      if (!reader) throw new Error('audio stream unavailable')
      for (;;) {
        const { value, done } = await reader.read()
        signal?.throwIfAborted()
        if (done) break
        const samples = decoder.push(value)
        if (!samples.length) continue
        let squares = 0
        for (let i = 0; i < samples.length; i++) squares += samples[i] * samples[i]
        const rms = Math.sqrt(squares / samples.length)
        const gain = clamp((rms > 1e-5 ? clamp(0.16 / rms, 1, 12) : 1) * volume, 0, 12)
        const pcm = new Uint8Array(samples.length * 2)
        const view = new DataView(pcm.buffer)
        const denom = Math.tanh(1.6)
        for (let i = 0; i < samples.length; i++) {
          const shaped = Math.tanh(samples[i] * gain * 1.6) / denom
          view.setInt16(i * 2, Math.round(Math.max(-1, Math.min(1, shaped)) * 32767), true)
        }
        appendMouthFrames(mouth, samples, rate)
        totalSamples += samples.length
        sendHost({ t: 'audio-stream-chunk', id, pcm: bytesToBase64(pcm) })
      }
      sendHost({ t: 'audio-stream-end', id })
      const began = await started
      if (!began) return null
      const ok = await ended
      if (signal && !signal.aborted && ok !== true) return null
      return totalSamples / rate
    } catch (error) {
      if (signal?.aborted) throw error
      return null
    } finally {
      signal?.removeEventListener('abort', abort)
      if (audioMouth === mouth) { audioMouth = null; mouthLevel = 0 }
      if (!sent) { speechWaiters.delete(id); speechStartWaiters.delete(id) }
      if (sent) sendHost({ t: 'stop-audio' })
    }
  }

  async function speakChunk(chunk, playback = {}) {
    const tts = cfg.tts || {}
    // What the voice reads may differ from what the bubble shows: `speech` keeps the sound markers
    // ((喷嚏), <#0.4#>) that the plugin strips out of the displayed text.
    const spoken = spokenText(chunk)
    // Voice volume is its own gain, up to a 2× boost; it is not tied to the click-sound slider.
    const volume = clamp(Number(tts.volume) ?? 0.8, 0, 2)
    if (tts.mode === 'sapi') {
      const id = `s${++idCounter}`
      const done = waitSpeech(id, Math.max(8000, spoken.length * 600))
      if (!sendHost({ t: 'speak', id, text: spoken, voice: tts.voice || '', rate: Number(tts.rate) || 1, volume })) {
        speechWaiters.get(id)?.(false)
        return { seconds: 0 }
      }
      setTalking(true)
      playback.onStart?.()
      const cancelWait = () => speechWaiters.get(id)?.(false)
      playback.signal?.addEventListener('abort', cancelWait, { once: true })
      try { await done }
      finally {
        playback.signal?.removeEventListener('abort', cancelWait)
        if (!playback.signal?.aborted) setTalking(false)
      }
      return { seconds: 0 }
    }
    if (usesHttpSpeech(tts)) {
      try {
        if (tts.mode === 'minimax' && tts.stream === true) {
          const voiceKey = speechVoiceKey(tts)
          let prepared = null
          try {
            const cached = playback.signal ? await speechLookahead.take(chunk, voiceKey, playback.signal) : null
            playback.signal?.throwIfAborted()
            prepared = cached ?? await openStreamingSpeech(chunk, playback.signal)
            playback.signal?.throwIfAborted()
            if (playback.signal && voiceKey === speechVoiceKey(cfg.tts)) speechLookahead.prime(playback.next, voiceKey)
            const options = {
              ...playback,
              onStart: (subtitles) => { setTalking(true); playback.onStart?.(subtitles ?? prepared.subtitles) },
            }
            let seconds
            if (bridge) {
              seconds = await playHostStreamingSpeech(prepared, volume, options)
            } else {
              seconds = await playStreamingSpeech(prepared, volume, options)
            }
            if (seconds !== null) return { seconds: Number(seconds) || 0 }
            throw new Error('stream playback did not start')
          } catch (streamError) {
            if (playback.signal?.aborted) throw streamError
            report('warn', `stream tts fallback: ${streamError && streamError.message || streamError}`)
            const fallback = await prepareHttpSpeech(chunk, playback.signal)
            playback.signal?.throwIfAborted()
            const seconds = await playHttpSpeech(fallback, volume, {
              ...playback,
              onStart: () => { setTalking(true); playback.onStart?.(fallback.subtitles) },
            })
            return { seconds: Number(seconds) || 0 }
          }
        }
        const voiceKey = speechVoiceKey(tts)
        const cached = playback.signal ? await speechLookahead.take(chunk, voiceKey, playback.signal) : null
        playback.signal?.throwIfAborted()
        const prepared = cached ?? await prepareHttpSpeech(chunk, playback.signal)
        playback.signal?.throwIfAborted()
        // Prepare at most one continuation, independently of the bubble lead-time setting.
        if (playback.signal && voiceKey === speechVoiceKey(cfg.tts)) speechLookahead.prime(playback.next, voiceKey)
        const seconds = await playHttpSpeech(prepared, volume, {
          ...playback,
          onStart: () => { setTalking(true); playback.onStart?.(prepared.subtitles) },
        })
        return { seconds: Number(seconds) || 0 }
      } catch (error) {
        if (!playback.signal?.aborted) report('warn', `tts: ${error && error.message || error}`)
        return { seconds: 0 }
      } finally {
        if (!playback.signal?.aborted) setTalking(false)
      }
    }
  }

  /** Soft-knee curve so a boosted signal stays loud without harsh digital clipping. */
  function softClipCurve(amount) {
    const samples = 1024
    const curve = new Float32Array(samples)
    for (let i = 0; i < samples; i++) {
      const x = (i * 2) / (samples - 1) - 1
      curve[i] = Math.tanh(x * amount) / Math.tanh(amount)
    }
    return curve
  }

  const spokenText = chunk => chunk.speech || chunk.text
  const usesHttpSpeech = tts => tts.mode === 'http' || tts.mode === 'minimax'
  const speechVoiceKey = tts => JSON.stringify(tts)
  // Prepare the next segment the same way the current one is played: a MiniMax stream is opened
  // early (its chunks wait in the response) and a plain HTTP clip is fetched as before.
  const speechLookahead = createSpeechLookahead((chunk, signal) => {
    const current = cfg?.tts || {}
    return current.mode === 'minimax' && current.stream === true
      ? openStreamingSpeech(chunk, signal)
      : prepareHttpSpeech(chunk, signal)
  })

  /** Word timestamps the Host fetched alongside a MiniMax clip, when subtitles are on. */
  function subtitleWordsFromHeader(response) {
    try {
      const raw = response.headers?.get?.('x-subtitle-words')
      if (!raw) return undefined
      const base64 = raw.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (raw.length % 4)) % 4)
      const words = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(base64), char => char.charCodeAt(0))))
      return Array.isArray(words) && words.length ? words : undefined
    } catch { return undefined }
  }

  async function prepareHttpSpeech(chunk, signal) {
    const text = spokenText(chunk)
    const { emotion } = chunk
    const response = await fetch(`api/tts?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      // `emotion` is a per-line tone for MiniMax; without it the plugin's configured tone applies.
      body: JSON.stringify({ text, ...(emotion ? { emotion } : {}), stream: false }),
      credentials: 'same-origin', signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const buffer = await response.arrayBuffer()
    const subtitles = subtitleWordsFromHeader(response)
    signal?.throwIfAborted()
    const context = getAudioContext()
    if (!context) return { buffer, subtitles }
    const audioBuffer = await context.decodeAudioData(buffer)
    signal?.throwIfAborted()
    return { audioBuffer, context, subtitles }
  }

  async function playHttpSpeech({ buffer, audioBuffer, context }, volume, { onProgress, onStart, signal } = {}) {
    signal?.throwIfAborted()
    if (!context) {
      // No WebAudio: fall back to the element, which cannot exceed its own gain.
      const url = URL.createObjectURL(new Blob([buffer], { type: 'audio/mpeg' }))
      const audio = new Audio(url)
      const progress = () => onProgress?.(audio.duration, audio.currentTime)
      let abort
      try {
        await new Promise((resolve, reject) => {
          abort = () => { audio.pause(); reject(signal.reason) }
          signal?.addEventListener('abort', abort, { once: true })
          audio.volume = Math.min(1, volume)
          let started = false
          audio.onplaying = () => {
            if (!started) { started = true; onStart?.() }
            progress()
          }
          audio.ontimeupdate = progress
          audio.onended = () => resolve()
          audio.onerror = () => reject(new Error('audio playback failed'))
          const play = audio.play()
          if (play && play.catch) play.catch(() => reject(new Error('audio playback failed')))
        })
      } finally {
        signal?.removeEventListener('abort', abort)
        audio.onplaying = audio.ontimeupdate = audio.onended = audio.onerror = null
        URL.revokeObjectURL(url)
      }
      return
    }

    // A quiet decoded clip still plays at the configured loudness.
    let peak = 0
    let squares = 0
    let count = 0
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) {
      const data = audioBuffer.getChannelData(channel)
      for (let i = 0; i < data.length; i += 4) {
        const value = data[i]
        const magnitude = Math.abs(value)
        if (magnitude > peak) peak = magnitude
        squares += value * value
        count++
      }
    }
    const rms = Math.sqrt(squares / Math.max(1, count))
    const normalise = rms > 1e-5 ? clamp(0.16 / rms, 1, 12) : 1
    const gainValue = clamp(normalise * volume, 0, 12)

    // Prefer the native host: OBS then captures the pet window's own process audio.
    // Any failure (no bridge, upload error, host playback error) falls back to Web Audio.
    const hostSeconds = await playHostSpeech(audioBuffer, volume, { onProgress, onStart, signal }).catch(() => null)
    if (hostSeconds !== null) return hostSeconds
    signal?.throwIfAborted()

    const source = context.createBufferSource()
    source.buffer = audioBuffer
    const gain = context.createGain()
    gain.gain.value = gainValue
    const shaper = context.createWaveShaper()
    shaper.curve = softClipCurve(1.6)
    shaper.oversample = '2x'
    source.connect(gain)
    gain.connect(shaper)
    shaper.connect(context.destination)

    // The mouth follows the clip's own envelope: 33 ms of RMS, scaled against this clip's loud parts
    // (95th percentile), so a quiet recording opens the mouth as far as a loud one. The animated sine
    // fallback in `setTalking` stays out of the way while `audioMouth` is set.
    const mouth = voiceLevels(audioBuffer)
    mouth.startedAt = 0
    audioMouth = mouth
    const tick = () => {
      if (audioMouth !== mouth) return
      const elapsed = (context.currentTime - mouth.startedAt) * 1000
      onProgress?.(audioBuffer.duration, elapsed / 1000)
      const index = Math.floor(Math.max(0, elapsed) / mouth.stepMs)
      mouthLevel = index < mouth.frames.length ? mouth.frames[index] : 0
      requestAnimationFrame(tick)
    }
    let abort
    try {
      await new Promise((resolve, reject) => {
        source.onended = () => resolve()
        abort = () => {
          try { source.stop() } catch { /* source already ended */ }
          reject(signal.reason)
        }
        signal?.addEventListener('abort', abort, { once: true })
        try {
          source.start()
          mouth.startedAt = context.currentTime
          onStart?.()
          tick()
        } catch (error) { reject(error) }
      })
    } finally {
      signal?.removeEventListener('abort', abort)
      if (audioMouth === mouth) {
        audioMouth = null
        mouthLevel = 0
      }
      try { source.disconnect(); gain.disconnect(); shaper.disconnect() } catch {}
    }
    report('info', `voice gain=${gainValue.toFixed(2)} rms=${rms.toFixed(3)} peak=${peak.toFixed(2)} frames=${mouth.frames.length}`)
    return audioBuffer.duration
  }

  /** Open the Host's MiniMax audio stream; this resolves before the whole clip has arrived. */
  async function openStreamingSpeech(chunk, signal) {
    const text = spokenText(chunk)
    const { emotion } = chunk
    const response = await fetch(`api/tts?token=${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, ...(emotion ? { emotion } : {}), stream: true }),
      credentials: 'same-origin', signal,
    })
    if (!response.ok) {
      const payload = await response.json().catch(() => null)
      throw new Error(payload?.error || `HTTP ${response.status}`)
    }
    const type = String(response.headers.get('content-type') || '')
    if (!/audio\/pcm/i.test(type)) {
      // An older Host (or a deployment that ignored streaming) answers with one complete clip.
      const buffer = await response.arrayBuffer()
      signal?.throwIfAborted()
      const subtitles = subtitleWordsFromHeader(response)
      const context = getAudioContext()
      if (!context) return { buffer, subtitles }
      const audioBuffer = await context.decodeAudioData(buffer)
      signal?.throwIfAborted()
      return { audioBuffer, context, subtitles }
    }
    return { response, rate: Number(response.headers.get('x-audio-sample-rate')) || 32000 }
  }

  /**
   * Play a PCM16 mono stream while it is still being synthesized: every received chunk becomes a
   * scheduled AudioBuffer, and the mouth follows chunks that are actually sounding. Resolves after
   * the last scheduled buffer ends.
   */
  async function playStreamingSpeech(prepared, volume, playback = {}) {
    // A complete clip from the fallback path is played by the existing decoded-clip player.
    if (!prepared?.response) return playHttpSpeech(prepared, volume, playback)
    const { response, rate } = prepared
    const { onProgress, onStart, signal } = playback
    signal?.throwIfAborted()
    const context = getAudioContext()
    if (!context) return playStreamingFallback(response, rate, volume, { onProgress, onStart, signal })

    const output = context.createWaveShaper()
    output.curve = softClipCurve(1.6)
    output.oversample = '2x'
    output.connect(context.destination)

    const decoder = createPcm16Decoder()
    const sources = new Set()
    const mouth = { entries: [], stepMs: 33 }
    audioMouth = mouth
    let reader = null
    let started = false
    let startAt = 0
    let cursor = 0
    let played = 0
    let streamDone = false
    let finishResolve
    const finished = new Promise(resolve => { finishResolve = resolve })
    const checkFinished = () => { if (streamDone && sources.size === 0) finishResolve() }
    const stopSources = () => {
      for (const item of sources) {
        item.source.onended = null
        try { item.source.stop() } catch { /* already ended */ }
        try { item.source.disconnect(); item.gain.disconnect() } catch {}
      }
      sources.clear()
    }
    const onAbort = () => {
      stopSources()
      // A prefetched response is no longer tied to this playback's signal; cancel its reader too.
      try { reader?.cancel() } catch { /* already closed */ }
      finishResolve()
    }
    if (signal) {
      signal.throwIfAborted()
      signal.addEventListener('abort', onAbort, { once: true })
    }
    const tick = () => {
      if (audioMouth !== mouth) return
      const now = context.currentTime
      let level = 0
      for (let index = mouth.entries.length - 1; index >= 0; index--) {
        const entry = mouth.entries[index]
        if (now < entry.start) continue
        const frame = Math.floor(((now - entry.start) * 1000) / entry.stepMs)
        if (frame < entry.frames.length) level = entry.frames[frame]
        break
      }
      mouthLevel = level
      if (started) onProgress?.(played, now - startAt)
      requestAnimationFrame(tick)
    }
    try {
      reader = response.body?.getReader()
      if (!reader) throw new Error('audio stream unavailable')
      tick()
      for (;;) {
        const { value, done } = await reader.read()
        signal?.throwIfAborted()
        if (done) break
        const samples = decoder.push(value)
        if (!samples.length) continue
        const buffer = context.createBuffer(1, samples.length, rate)
        buffer.copyToChannel(samples, 0)
        let squares = 0
        for (let index = 0; index < samples.length; index++) squares += samples[index] * samples[index]
        const rms = Math.sqrt(squares / samples.length)
        const normalise = rms > 1e-5 ? clamp(0.16 / rms, 1, 12) : 1
        const gain = context.createGain()
        gain.gain.value = clamp(normalise * volume, 0, 12)
        gain.connect(output)
        const source = context.createBufferSource()
        source.buffer = buffer
        source.connect(gain)
        const now = context.currentTime
        if (!started) {
          startAt = now + 0.03
          cursor = startAt
          started = true
          onStart?.()
        } else if (cursor < now + 0.01) {
          // The stream arrived slower than real time: start the new chunk slightly ahead.
          cursor = now + 0.03
        }
        const item = { source, gain }
        mouth.entries.push({ ...voiceLevels(buffer), start: cursor })
        source.onended = () => {
          sources.delete(item)
          try { source.disconnect(); gain.disconnect() } catch {}
          checkFinished()
        }
        sources.add(item)
        source.start(cursor)
        cursor += buffer.duration
        played += buffer.duration
      }
      streamDone = true
      checkFinished()
      await finished
      signal?.throwIfAborted()
      return played
    } finally {
      signal?.removeEventListener('abort', onAbort)
      try { await reader?.cancel() } catch { /* already closed */ }
      stopSources()
      if (audioMouth === mouth) { audioMouth = null; mouthLevel = 0 }
      try { output.disconnect() } catch {}
    }
  }

  /** No WebAudio: collect the PCM stream and play it as one WAV element (no partial playback). */
  async function playStreamingFallback(response, rate, volume, { onProgress, onStart, signal } = {}) {
    signal?.throwIfAborted()
    const reader = response.body?.getReader()
    if (!reader) throw new Error('audio stream unavailable')
    const parts = []
    let length = 0
    const onAbort = () => { try { reader.cancel() } catch { /* already closed */ } }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      for (;;) {
        const { value, done } = await reader.read()
        signal?.throwIfAborted()
        if (done) break
        parts.push(value)
        length += value.length
      }
    } finally {
      signal?.removeEventListener('abort', onAbort)
      try { await reader.cancel() } catch { /* already closed */ }
    }
    if (!length) return 0
    const pcm = new Uint8Array(length)
    let offset = 0
    for (const part of parts) { pcm.set(part, offset); offset += part.length }
    const url = URL.createObjectURL(encodePcmWav(pcm, rate))
    const audio = new Audio(url)
    const progress = () => onProgress?.(audio.duration, audio.currentTime)
    let abort
    try {
      await new Promise((resolve, reject) => {
        abort = () => { audio.pause(); reject(signal.reason) }
        signal?.addEventListener('abort', abort, { once: true })
        audio.volume = Math.min(1, volume)
        let started = false
        audio.onplaying = () => {
          if (!started) { started = true; onStart?.() }
          progress()
        }
        audio.ontimeupdate = progress
        audio.onended = () => resolve()
        audio.onerror = () => reject(new Error('audio playback failed'))
        const play = audio.play()
        if (play && play.catch) play.catch(() => reject(new Error('audio playback failed')))
      })
    } finally {
      signal?.removeEventListener('abort', abort)
      audio.onplaying = audio.ontimeupdate = audio.onended = audio.onerror = null
      URL.revokeObjectURL(url)
    }
    return Number.isFinite(audio.duration) ? audio.duration : length / 2 / rate
  }

  /** One RMS value per `stepMs` of mono-mixed audio, normalised by the clip's 95th percentile. */
  function voiceLevels(audioBuffer, stepMs = 33) {
    const rate = audioBuffer.sampleRate
    const step = Math.max(1, Math.round((rate * stepMs) / 1000))
    const length = Math.max(1, Math.ceil(audioBuffer.length / step))
    const channels = []
    for (let channel = 0; channel < audioBuffer.numberOfChannels; channel++) channels.push(audioBuffer.getChannelData(channel))
    const frames = new Float32Array(length)
    for (let index = 0; index < length; index++) {
      const from = index * step
      const to = Math.min(from + step, audioBuffer.length)
      let sum = 0
      for (let i = from; i < to; i++) {
        let value = 0
        for (const data of channels) value += data[i]
        value /= channels.length
        sum += value * value
      }
      frames[index] = Math.sqrt(sum / Math.max(1, to - from))
    }
    const sorted = Float32Array.from(frames).sort()
    const loud = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0
    const floor = loud * 0.06
    for (let index = 0; index < frames.length; index++) {
      frames[index] = loud > 1e-6 ? clamp((frames[index] - floor) / (loud - floor), 0, 1) : 0
    }
    return { frames, stepMs }
  }

  function chunkDuration(text) {
    const perChar = clamp(Number(cfg.bubbleMsPerChar) || 120, 40, 600)
    const min = clamp(Number(cfg.bubbleMinMs) || 1400, 400, 20000)
    return Math.max(min, [...text].length * perChar)
  }

  /** The line's pacing: per-character dwell plus punctuation pauses, from the shared timeline module. */
  function timelineFor(text) {
    const charMs = clamp(Number(cfg?.bubbleMsPerChar) || 120, 40, 600)
    if (window.PetTimeline) return window.PetTimeline.build(text, { charMs })
    return { plain: text, steps: [], duration: chunkDuration(text) }
  }

  // One reveal at a time: the rAF loop stops as soon as `reveal` no longer points at its state.
  let reveal = null

  function startReveal(model, cues, { previewRemaining = null, deferCues = false, hideTrailingPunctuation = false, historyText = null } = {}) {
    const state = createBubbleReveal({
      model, cues, deferCues, hideTrailingPunctuation, started: performance.now(),
      shownAt: window.PetTimeline?.shownAt ?? (line => [...line.plain].length),
    })
    reveal = state
    let waitingForFirstCharacter = previewRemaining !== null
    let recorded = false
    let framePending = false
    const schedule = () => {
      if (!framePending) { framePending = true; requestAnimationFrame(tick) }
    }
    function tick() {
      framePending = false
      if (reveal !== state) return
      const { text, due, pending } = state.frame(performance.now())
      if (waitingForFirstCharacter) {
        // The native bubble hides on an empty string. Keep the old bubble until the first character.
        if (text) {
          waitingForFirstCharacter = false
          showBubble(text, previewRemaining)
        }
      } else if (text !== null) setBubbleText(text)
      // Record the message once its first characters are actually on screen, not the partial
      // text of that frame; a segment replaced before showing never gets recorded. Only the
      // message's first segment carries `historyText`: the history lists the whole message
      // once, not each of the bubbles it was split into.
      if (!recorded && text) {
        recorded = true
        if (historyText) recordBubbleHistory(historyText)
      }
      for (const cue of due) runCue(cue.tokens, cue.hold, cue.explicitHold === true)
      if (pending) schedule()
    }
    state.beginCues = () => { state.activateCues(performance.now()); schedule() }
    schedule()
    return state
  }

  const preventsBubbleInterrupt = () => cfg?.bubble?.speech?.preventInterrupt === true

  function enqueue(batch) {
    const { chunks, replace } = prepareSpeechBatch(batch, {
      preventInterrupt: preventsBubbleInterrupt(),
      busy: current !== null,
    })
    if (!chunks.length) return
    if (replace) clearQueue()
    const batchKey = {}
    const hideTrailingPunctuation = chunks.length > 1
    // `batch.text` is the message before splitText cut it into bubbles; only the first segment
    // carries it (later segments record nothing), so a split message appears once in the
    // history. Local lines have no batch text: the line itself is the whole message.
    const message = messageHistoryText(batch, chunks)
    queue.push(...chunks.map((chunk, index) => ({
      ...chunk,
      batch: batchKey,
      messageAction: typeof batch?.action === 'string' ? batch.action : '',
      hideTrailingPunctuation,
      historyText: index === 0 ? message : null,
    })))
    if (!current) void advance()
  }

  async function advance() {
    const preview = queuedPreview
    queuedPreview = null
    const chunk = queue.shift()
    if (!chunk) { current = null; currentPlayback = null; clearMessageAction(true); hideBubble(); return }
    current = chunk
    setMessageAction(chunk.batch, chunk.messageAction)
    const playback = currentPlayback = new AbortController()
    const { signal } = playback
    const continuing = preview?.chunk === chunk
    const parsed = continuing ? preview.parsed : parseCues(chunk.text)
    const model = continuing ? preview.model : timelineFor(parsed.display)
    // What the history entry shows: the message itself, with the body cues the bubble turns
    // into gestures stripped out. Null on the later segments of a split message.
    const historyText = chunk.historyText ? parseCues(chunk.historyText).display : null
    if (!continuing) showBubble('', queue.length)
    const state = continuing ? preview.state : startReveal(model, parsed.cues, {
      hideTrailingPunctuation: chunk.hideTrailingPunctuation,
      historyText,
    })
    const minMs = clamp(Number(cfg?.bubbleMinMs) || 1400, 400, 20000)
    const leadSeconds = clamp(Number(cfg?.bubble?.speech?.leadSeconds) || 0, 0, 2)
    // Speech overrun guard: once the bubble text is fully shown, lingering audio only gets a
    // grace period (configurable, default 5s; 0 = cut at once) before this line is cut and the
    // next one starts — a clip must not hold the bubble hostage long after its own text ended.
    const overrunRaw = Number(cfg?.bubble?.speech?.overrunSeconds)
    const overrunMs = clamp(Number.isFinite(overrunRaw) ? overrunRaw * 1000 : 5000, 0, 60000)
    let speechStartedAt = 0
    let textDoneAt = 0
    let speechTimedOut = false
    let overrunWatch = setInterval(() => {
      if (signal.aborted || speechTimedOut) { clearInterval(overrunWatch); overrunWatch = null; return }
      if (state.done && !textDoneAt) textDoneAt = performance.now()
      if (!textDoneAt) return
      if (!isSpeechOverrun({ doneAt: textDoneAt, speechStartedAt: speechStartedAt || null, now: performance.now(), graceMs: overrunMs })) return
      speechTimedOut = true
      clearInterval(overrunWatch); overrunWatch = null
      report('info', `voice overrun: text complete and speech still playing after ${overrunMs}ms grace; cutting to the next line`)
      sendHost({ t: 'stop-speech' })
      playback.abort()
    }, 200)
    const stopOverrunWatch = () => { if (overrunWatch) { clearInterval(overrunWatch); overrunWatch = null } }
    const onProgress = (duration, elapsed) => {
      if (signal.aborted || queuedPreview) return
      const next = nextSpeechSegment(chunk, queue[0])
      const readable = state.done && performance.now() - state.started >= Math.max(minMs, model.duration)
      if (!next || !isBubbleLeadWindow(leadSeconds, duration, elapsed, readable)) return
      const nextParsed = parseCues(next.text)
      const nextModel = timelineFor(nextParsed.display)
      if (!nextModel.plain) return
      queuedPreview = {
        chunk: next, parsed: nextParsed, model: nextModel,
        state: startReveal(nextModel, nextParsed.cues, {
          previewRemaining: queue.length - 1, deferCues: true,
          hideTrailingPunctuation: next.hideTrailingPunctuation,
          // A preview is always a later segment of the same message: it records no history.
          historyText: next.historyText ? parseCues(next.historyText).display : null,
        }),
      }
    }
    let speech = null
    const next = nextSpeechSegment(chunk, queue[0])
    try {
      speech = await speakChunk(chunk, {
        signal, next,
        onStart: (subtitles) => {
          if (!speechStartedAt) speechStartedAt = performance.now()
          if (continuing) state.beginCues()
          // Real word timings, when requested: stretch this reveal onto the audio (never rewind).
          if (subtitles && reveal === state) {
            const applied = subtitleSteps(model, subtitles, speechStartedAt - state.started)
            if (applied) { model.steps = applied.steps; model.duration = applied.duration }
          }
        },
        onProgress: leadSeconds > 0 ? onProgress : undefined,
      })
    }
    catch (error) { if (!signal.aborted) report('warn', error) }
    stopOverrunWatch()
    if (signal.aborted && !speechTimedOut) return
    if (continuing) state.beginCues() // Also release cues when synthesis is turned off or fails.
    if (speechTimedOut) {
      // The overrun guard already stopped the host voice and aborted the clip: go straight to
      // the next line instead of waiting out this bubble's minimum display time.
      setTalking(false)
      if (reveal === state && !state.done) {
        state.done = true
        setBubbleText(state.finalText)
      }
      if (current === chunk) void advance()
      return
    }
    const seconds = Number(speech && speech.seconds) || 0
    // Even a preview never starts speaking before the current clip has ended.
    const target = Math.max(model.duration, seconds * 1000, minMs)
    const elapsed = performance.now() - state.started
    if (target > elapsed) await new Promise(resolve => setTimeout(resolve, target - elapsed))
    if (signal.aborted) return
    if (reveal === state && !state.done) {
      state.done = true
      setBubbleText(state.finalText)
    }
    // A continuation can use the prepared clip as soon as this segment is finished.
    // Keep the original tail pause between separate messages.
    if (seconds > 0 && !next) await new Promise(resolve => setTimeout(resolve, 350))
    if (!signal.aborted && current === chunk) void advance()
  }

  function clearQueue() {
    speechLookahead.cancel()
    currentPlayback?.abort()
    currentPlayback = null
    queuedPreview = null
    queue = []
    current = null
    clearMessageAction(true)
    sendHost({ t: 'stop-speech' })
    setTalking(false)
    hideBubble()
  }

  /**
   * End the message that is on screen right now: the rest of its segments, the clip that is playing
   * and the continuation already prepared. A message that is still waiting behind it — the queue can
   * hold one, with interruption protection on or when the request did not ask to interrupt — plays
   * next; `clearQueue` is the one that drops those too.
   */
  function skipMessage() {
    if (!current) return
    const batch = current.batch
    speechLookahead.cancel()
    currentPlayback?.abort()
    currentPlayback = null
    queuedPreview = null
    queue = dropSpeechBatch(queue, batch)
    clearMessageAction(true)
    sendHost({ t: 'stop-speech' })
    setTalking(false)
    current = null
    void advance()
  }

  els.bubble.addEventListener('click', () => {
    if (!current) return
    // Skip the playing segment, not its already visible preview.
    currentPlayback?.abort()
    currentPlayback = null
    sendHost({ t: 'stop-speech' })
    setTalking(false)
    current = null
    advance()
  })

  // ---- press to talk ------------------------------------------------------
  // Hold her for `voice.holdMs`, speak, release. The clip is converted to the
  // canonical 16 kHz mono PCM16 WAV the Host recogniser requires and posted to
  // `api/voice`, which answers with the transcript (and, unless disabled, sends
  // it to the conversation as the user's next message).

  const talk = { hold: null, active: false, busy: false, posed: false, chunks: [], stream: null, context: null, source: null, node: null, rate: 48000, settle: 0, ring: null, metered: 0, generation: 0, request: null, asr: null, fromMic: false }

  function setListening(value) {
    // The native host draws the chest bubble, so the DOM pill would be a second "listening" bubble.
    if (bridge) {
      if (talk.ring) talk.ring.style.display = 'none'
      return
    }
    if (!talk.ring) {
      talk.ring = document.createElement('div')
      Object.assign(talk.ring.style, {
        position: 'absolute', left: '50%', top: '10px', transform: 'translateX(-50%)',
        padding: '3px 10px', borderRadius: '999px', background: 'rgba(18,22,36,.72)', color: '#fff',
        font: '12px/1.5 "Microsoft YaHei UI", sans-serif', letterSpacing: '1px', pointerEvents: 'none',
        zIndex: '4', whiteSpace: 'nowrap',
      })
      try { talk.ring.animate([{ opacity: 0.55 }, { opacity: 1 }, { opacity: 0.55 }], { duration: 1200, iterations: Infinity }) } catch {}
      els.wrap.appendChild(talk.ring)
    }
    talk.ring.textContent = t('listening')
    talk.ring.style.display = value ? 'block' : 'none'
  }

  function scheduleTalk() {
    cancelTalk()
    if (cfg?.voice?.enabled === false) return
    const wait = clamp(Number(cfg?.voice?.holdMs ?? 400), 200, 1500)
    talk.hold = setTimeout(() => {
      talk.hold = null
      if (press && press.moved) return
      void startListening()
    }, wait)
  }

  function cancelTalk() {
    if (talk.hold) { clearTimeout(talk.hold); talk.hold = null }
  }

  // ---- audio input --------------------------------------------------------
  // Which microphone is recorded. Default is whatever Windows calls default, which on some machines
  // is a stereo-mix/loopback device — that records the game instead of the player.

  async function audioInputs() {
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.enumerateDevices !== 'function') return []
    try {
      const devices = await navigator.mediaDevices.enumerateDevices()
      return devices.filter(device => device.kind === 'audioinput')
    } catch { return [] }
  }

  function audioConstraints(extra, ignoreDevice) {
    const audio = { channelCount: 1, echoCancellation: true, noiseSuppression: true, ...(extra || {}) }
    const id = ignoreDevice ? '' : String(cfg?.voice?.deviceId ?? '').trim()
    // `exact` fails loudly instead of silently falling back to another microphone.
    if (id) audio.deviceId = { exact: id }
    return { audio }
  }

  /** Open the chosen microphone; a device that vanished falls back to the system default. */
  async function openMicrophone(extra) {
    try {
      return await navigator.mediaDevices.getUserMedia(audioConstraints(extra))
    } catch (error) {
      if (!String(cfg?.voice?.deviceId ?? '').trim()) throw error
      report('warn', `microphone ${cfg.voice.deviceId}: ${error && error.message || error}`)
      return await navigator.mediaDevices.getUserMedia(audioConstraints(extra, true))
    }
  }

  /** Whether the current recognition mode streams audio while the user is still holding. */
  function asrStreamingEnabled() {
    return cfg?.voice?.asrMode === 'qwen-realtime'
  }

  /** Send whatever 16 kHz samples are buffered for this streaming session as one PCM16 chunk. */
  function queueAsrChunk(session) {
    if (!session.buffer.length) return
    const all = flatten(session.buffer)
    session.buffer = []
    session.buffered = 0
    if (!all.length) return
    const pcm = new Uint8Array(all.length * 2)
    const view = new DataView(pcm.buffer)
    for (let i = 0; i < all.length; i++) {
      const sample = Math.max(-1, Math.min(1, all[i]))
      view.setInt16(i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    }
    const b64 = bytesToBase64(pcm)
    session.chain = session.chain
      .then(() => api('asr-stream-chunk', { id: session.id, pcm: b64 }))
      .catch(error => { report('warn', `asr chunk: ${error && error.message || error}`) })
  }

  /** Open a Qwen realtime ASR session for this recording; on failure the batch path stays available. */
  async function openAsrStream() {
    if (!asrStreamingEnabled()) return
    const id = `asr-${Date.now().toString(36)}-${++idCounter}`
    const session = { id, ready: false, buffer: [], buffered: 0, chain: Promise.resolve() }
    talk.asr = session
    try {
      await api('asr-stream-open', { id })
      if (talk.asr !== session || !talk.active) { api('asr-stream-cancel', { id }).catch(() => {}); return }
      session.ready = true
    } catch (error) {
      if (talk.asr === session) talk.asr = null
      report('warn', `asr stream open: ${error && error.message || error}`)
    }
  }

  /** Off switch for voice input while she is speaking (wait until the speech finishes). */
  function speechBlocksInput() {
    return cfg?.voice?.allowWhileTalking === false && talking
  }

  /** Pause/resume her playback while the microphone records (voice.muteWhileInput). */
  function setPlaybackMuted(muted) {
    if (bridge) sendHost({ t: 'mute-audio', v: !!muted })
  }

  async function startListening() {
    if (talk.active || talk.busy || (!press && !talk.fromMic) || (press && press.moved)) return
    if (speechBlocksInput()) {
      talk.fromMic = false
      if (voiceInput) { finishVoiceInput(''); setVoiceStatus(t('micWaitForSpeech')); voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 3500) }
      else showVoiceBubble(t('micWaitForSpeech'), 3500)
      return
    }
    try {
      const stream = await openMicrophone({ autoGainControl: true })
      // The press may have ended while the permission dialog was up.
      if ((!press && !talk.fromMic) || (press && press.moved) || speechBlocksInput()) {
        stream.getTracks().forEach(track => track.stop())
        talk.fromMic = false
        if (voiceInput && voiceInput.recording) {
          finishVoiceInput('')
          if (speechBlocksInput()) { setVoiceStatus(t('micWaitForSpeech')); voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 3500) }
        } else if (speechBlocksInput()) showVoiceBubble(t('micWaitForSpeech'), 3500)
        return
      }
      const context = new (window.AudioContext || window.webkitAudioContext)()
      await context.resume()
      const source = context.createMediaStreamSource(stream)
      const node = context.createScriptProcessor(4096, 1, 1)
      talk.chunks = []
      node.onaudioprocess = event => {
        // "Bubble prevent-interrupt" is about output queuing only: it must never stop the user
        // from speaking while she is talking. Record even while `talking` is true.
        if (!talk.active || speechBlocksInput()) return
        const buffer = event.inputBuffer.getChannelData(0)
        talk.chunks.push(new Float32Array(buffer))
        // Mic-button dictation ends on its own: after speech, 1.2 s of silence (or 8 s with no
        // speech at all, 30 s max) stops the recording; the buttons are hidden while listening.
        if (talk.fromMic && !(voiceInput && voiceInput.inline)) {
          let sum = 0
          for (let i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i]
          const rms = Math.sqrt(sum / buffer.length)
          const nowVad = performance.now()
          if (!talk.vadStart) { talk.vadStart = nowVad; talk.vadSpeech = false; talk.vadSilenceSince = 0 }
          if (rms > 0.012) { talk.vadSpeech = true; talk.vadSilenceSince = 0 }
          else if (talk.vadSpeech) {
            if (!talk.vadSilenceSince) talk.vadSilenceSince = nowVad
            else if (nowVad - talk.vadSilenceSince > 1200) { void stopListening(); return }
          }
          if (!talk.vadSpeech && nowVad - talk.vadStart > 8000) { void stopListening(); return }
          if (nowVad - talk.vadStart > 30000) { void stopListening(); return }
        }
        if (talk.asr && talk.asr.ready) {
          const samples16 = resample(new Float32Array(buffer), talk.rate, 16000)
          talk.asr.buffer.push(samples16)
          talk.asr.buffered += samples16.length
          if (talk.asr.buffered >= 3200) queueAsrChunk(talk.asr)
        }
        // Drive the waveform in the input bubble; ~20 reports a second is plenty for bars.
        const now = performance.now()
        if (bridge && now - talk.metered > 50) {
          talk.metered = now
          sendHost({ t: 'voice-level', v: levelOf(buffer) })
        }
      }
      source.connect(node)
      node.connect(context.destination)
      talk.active = true
      if (cfg?.voice?.muteWhileInput !== false) setPlaybackMuted(true)
      talk.stream = stream
      talk.context = context
      talk.source = source
      talk.node = node
      talk.rate = context.sampleRate || 48000
      talk.asr = null
      if (asrStreamingEnabled()) void openAsrStream()
      setListening(true)
      talk.vadStart = 0; talk.vadSpeech = false; talk.vadSilenceSince = 0
      // Manual-send mode: while recording only the read-only bubble is shown; the editable box
      // with its buttons appears once recognition finishes. Keep the edited text as the base.
      if (cfg?.voice?.manualSend === true) {
        const fromMic = talk.fromMic === true && voiceInput !== null
        const edited = voiceInput ? els.voiceInput.value : ''
        const caret = voiceInput && typeof els.voiceInput.selectionStart === 'number' ? els.voiceInput.selectionStart : edited.length
        voiceInput = { base: edited, at: Math.min(caret, edited.length), recording: true, inline: fromMic }
        if (fromMic) showRecordingVoiceInput()
        else showReadOnlyVoice(t('listening'))
      } else {
        // The chest bubble stays for the whole recording and is only replaced by the transcript.
        showVoiceBubble(t('listening'))
      }
      playCue()
    } catch (error) {
      report('warn', `microphone: ${error && error.message || error}`)
      talk.fromMic = false
      if (voiceInput && voiceInput.recording) {
        finishVoiceInput('')
        setVoiceStatus(t('voiceNoMic'))
        voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 3000)
      } else showVoiceBubble(t('voiceNoMic'), 3000)
    }
  }

  function showLocal(text) {
    if (text) enqueue({ chunks: [{ id: `local-${++idCounter}`, text }] })
  }

  /** The line she says the moment listening starts, by a held press or by her wake word. */
  function cueText() {
    return String(cfg?.voice?.cue ?? '').trim()
  }

  function playCue() {
    const cue = cueText()
    if (!cue) return
    enqueue({ interrupt: true, listeningCue: true, chunks: [{ id: `cue-${++idCounter}`, text: cue }] })
  }

  function flatten(chunks) {
    let length = 0
    for (const chunk of chunks) length += chunk.length
    const out = new Float32Array(length)
    let offset = 0
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length }
    return out
  }

  /** Linear resample; the recogniser only accepts 16 kHz. */
  function resample(input, from, to) {
    if (!input.length || from === to) return input
    const ratio = from / to
    const length = Math.max(1, Math.round(input.length / ratio))
    const out = new Float32Array(length)
    for (let index = 0; index < length; index++) {
      const position = index * ratio
      const base = Math.floor(position)
      const next = Math.min(base + 1, input.length - 1)
      const weight = position - base
      out[index] = input[base] * (1 - weight) + input[next] * weight
    }
    return out
  }

  function encodeWav(samples, rate) {
    const buffer = new ArrayBuffer(44 + samples.length * 2)
    const view = new DataView(buffer)
    const text = (offset, value) => { for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index)) }
    text(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); text(8, 'WAVE')
    text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true)
    text(36, 'data'); view.setUint32(40, samples.length * 2, true)
    let offset = 44
    for (let index = 0; index < samples.length; index++, offset += 2) {
      const sample = Math.max(-1, Math.min(1, samples[index]))
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true)
    }
    return new Blob([buffer], { type: 'audio/wav' })
  }

  function showVoiceResult(text, result) {
    const line = result?.submitted ? text
      : result?.code === 'web-selection-unavailable' ? `${t('voiceTargetWebUnavailable')}：${text}`
      : `${text}（${result?.reason || t('voiceNotSent')}）`
    showVoiceBubble(line, 6000)
  }

  async function stopListening() {
    if (!talk.active) return
    // Take `busy` first: the listening pose is held while either flag is set, so the lean must not
    // drop in the gap between closing the microphone and starting the request.
    talk.busy = true
    talk.active = false
    talk.fromMic = false
    setPlaybackMuted(false)
    // A tap-to-cancel bumps the generation and aborts the controller: every await below
    // re-checks it, so a cancelled clip can neither be recognised nor shown.
    const generation = ++talk.generation
    const controller = new AbortController()
    talk.request = controller
    setListening(false)
    const rate = talk.rate
    try { talk.node?.disconnect(); talk.source?.disconnect() } catch { /* already gone */ }
    try { talk.stream?.getTracks().forEach(track => track.stop()) } catch { /* already gone */ }
    try { await talk.context?.close() } catch { /* already gone */ }
    const chunks = talk.chunks
    talk.chunks = []
    const stream = talk.asr
    talk.asr = null
    try {
      if (generation !== talk.generation) return
      const samples = flatten(chunks)
      if (samples.length < rate * 0.25) {
        if (stream) api('asr-stream-cancel', { id: stream.id }).catch(() => {})
        failVoiceInput('empty'); return
      }
      // Browser noise suppression lets mouse clicks through, and the recogniser turns a clip
      // of silence-plus-click into a lone "嗯": gate it here so click-only clips never upload
      // and edge clicks (press/release) are cut from clips that do contain speech.
      const gated = gateSpeechSamples(samples, rate)
      if (!gated.speechMs) {
        if (stream) api('asr-stream-cancel', { id: stream.id }).catch(() => {})
        failVoiceInput('empty'); return
      }
      const manual = voiceInput !== null
      const inline = manual && voiceInput.inline === true
      if (stream && stream.ready) {
        try {
          if (manual) { if (inline) setVoiceStatus(t('voiceSending')); else showReadOnlyVoice(t('voiceSending')) } else showVoiceBubble(t('voiceSending'))
          queueAsrChunk(stream)
          await stream.chain
          const result = await api('asr-stream-end', { id: stream.id })
          if (generation !== talk.generation) return
          const text = String(result?.text || '').trim()
          if (!text) { failVoiceInput('empty'); return }
          if (manual) { finishVoiceInput(text); return }
          if (cfg?.voice?.manualSend === true) { openVoiceInput(text); return }
          const submitted = await api('voice-text', { text })
          if (generation !== talk.generation) return
          showVoiceResult(text, submitted)
          return
        } catch (error) {
          report('warn', `asr stream end: ${error && error.message || error}`)
          api('asr-stream-cancel', { id: stream.id }).catch(() => {})
          // fall through to batch recognition with the recorded clip
        }
      } else if (stream) {
        api('asr-stream-cancel', { id: stream.id }).catch(() => {})
      }
      if (manual) { if (inline) setVoiceStatus(t('voiceSending')); else showReadOnlyVoice(t('voiceSending')) } else showVoiceBubble(t('voiceSending'))
      const wav = encodeWav(resample(gated.samples, rate, 16000), 16000)
      const response = await fetch('api/voice', {
        method: 'POST', body: wav, credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' }, signal: requestSignal(controller, 70000),
      })
      const result = await response.json().catch(() => null)
      if (generation !== talk.generation) return
      if (!response.ok) throw new Error(result?.error || `HTTP ${response.status}`)
      if (!result?.text) { failVoiceInput('empty'); return }
      if (manual) { finishVoiceInput(result.text); return }
      if (cfg?.voice?.manualSend === true) { openVoiceInput(result.text); return }
      // The transcript belongs to the chest bubble only: not spoken, not queued as her speech.
      showVoiceResult(result.text, result)
    } catch (error) {
      if (generation !== talk.generation) return
      report('warn', `voice: ${error && error.message || error}`)
      failVoiceInput('failed')
    } finally {
      if (talk.request === controller) talk.request = null
      if (generation === talk.generation) {
        talk.busy = false
        // Nothing to recognise, a failed request or a normal transcript: the listening pose goes back to
        // idle in every one of those cases.
        releaseListeningPose()
      }
    }
  }

  /** Throw a held recording away: no recognition, nothing sent. The release that follows
   *  finds `active` already false, so it cannot turn into a send. */
  async function cancelListening() {
    if (!talk.active) return
    talk.generation += 1
    talk.active = false
    setPlaybackMuted(false)
    if (talk.asr) { const id = talk.asr.id; talk.asr = null; api('asr-stream-cancel', { id }).catch(() => {}) }
    setListening(false)
    try { talk.node?.disconnect(); talk.source?.disconnect() } catch { /* already gone */ }
    try { talk.stream?.getTracks().forEach(track => track.stop()) } catch { /* already gone */ }
    try { await talk.context?.close() } catch { /* already gone */ }
    talk.chunks = []
    talk.busy = false
    talk.fromMic = false
    releaseListeningPose()
    if (voiceInput) {
      if (voiceInput.base.trim()) {
        finishVoiceInput('')
        setVoiceStatus(t('voiceCancelled'))
        voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 1800)
      } else {
        closeVoiceInput()
        showVoiceBubble(t('voiceCancelled'), 1800)
      }
    } else showVoiceBubble(t('voiceCancelled'), 1800)
  }

  // ---- experimental wake word --------------------------------------------
  // The local recogniser checks each 2.6 s batch with a short lead-in from the preceding batch.
  // After a hit, only fresh audio is recognised so the command is not submitted twice.
  const wake = { active: false, starting: false, generation: 0, stream: null, context: null, source: null, node: null, chunks: [], tail: null, utterance: null, searchKey: '', timer: null, rate: 48000, busy: false, collectUntil: 0, parts: [], request: null, submitting: false }

  function wakePhrase() { return String(cfg?.voice?.wakePhrase ?? '').trim() }

  /** The wake word is opt-in: with the switch off the microphone stays closed. */
  function wakeOn() { return cfg?.voice?.wakeEnabled === true }

  function wakeStandalone() { return cfg?.voice?.wakeStandalone === true }

  function wakeSearchKey() { return JSON.stringify([wakePhrase(), cfg?.voice?.wakePinyin === true, wakeStandalone()]) }

  /** How long a wake turn waits for a sentence worth sending before it closes (default 3 s). */
  function wakeIdle() {
    return clamp(Number(cfg?.voice?.wakeIdleMs) || 3000, 500, 15000)
  }

  /** A transcript with nothing but punctuation or a cough is not worth sending anywhere. */
  function useful(text) {
    return /[\p{L}\p{N}]/u.test(String(text ?? ''))
  }

  async function startWake() {
    if (!wakeOn() || !wakePhrase() || wake.active || wake.starting) return
    wake.starting = true
    let stream, context
    try {
      stream = await openMicrophone()
      context = new (window.AudioContext || window.webkitAudioContext)()
      await context.resume()
      if (!wakeOn() || !wakePhrase()) return
      const source = context.createMediaStreamSource(stream)
      const node = context.createScriptProcessor(4096, 1, 1)
      // Never record her own voice: the cue she answers with ("我在听，你说吧") would otherwise be
      // transcribed and end up in the sentence sent to the conversation.
      node.onaudioprocess = event => {
        if (!wake.active || wake.node !== node) return
        if (talking || talk.active || talk.busy) {
          wake.tail = null
          wake.utterance?.reset()
          if (talking && wake.collectUntil) wake.collectUntil = Date.now() + wakeIdle()
          if (!wake.collectUntil) wake.chunks = []
          return
        }
        const input = event.inputBuffer.getChannelData(0)
        if (!wake.collectUntil && wakeStandalone()) {
          // Keep tracking boundaries during recognition, but do not queue stale utterances.
          wake.utterance.push(input, samples => {
            if (!wake.busy) void wakeCycle(samples)
          })
          return
        }
        wake.chunks.push(new Float32Array(input))
      }
      source.connect(node)
      node.connect(context.destination)
      wake.active = true
      wake.stream = stream
      wake.context = context
      wake.source = source
      wake.node = node
      wake.rate = context.sampleRate || 48000
      wake.utterance = createWakeUtterance(wake.rate)
      wake.chunks = []
      wake.tail = null
      wake.timer = setInterval(() => { void wakeCycle() }, WAKE_WINDOW_MS)
    } catch (error) {
      report('warn', `wake word: ${error && error.message || error}`)
    } finally {
      wake.starting = false
      if (!wake.active) {
        stream?.getTracks().forEach(track => track.stop())
        context?.close().catch(() => {})
      }
    }
  }

  function stopWake() {
    if (!wake.active) return
    wake.active = false
    wake.generation += 1
    wake.busy = false
    wake.submitting = false
    try { wake.request?.abort() } catch { /* already gone */ }
    wake.request = null
    wake.tail = null
    wake.utterance = null
    clearInterval(wake.timer)
    wake.timer = null
    try { wake.node?.disconnect(); wake.source?.disconnect() } catch { /* already gone */ }
    try { wake.stream?.getTracks().forEach(track => track.stop()) } catch { /* already gone */ }
    try { wake.context?.close() } catch { /* already gone */ }
    wake.chunks = []
    wake.parts = []
    wake.collectUntil = 0
    setListening(false)
    releaseListeningPose()
    showVoiceBubble('')
  }

  /** Cancel the current wake-word turn only: collected audio and any in-flight cycle are
   *  dropped, but wake-word detection stays armed for the next attempt. */
  function cancelWakeTurn() {
    wake.generation += 1
    wake.busy = false
    wake.submitting = false
    try { wake.request?.abort() } catch { /* already gone */ }
    wake.request = null
    wake.collectUntil = 0
    wake.parts = []
    wake.chunks = []
    wake.tail = null
    wake.utterance?.reset()
    setListening(false)
    releaseListeningPose()
    showVoiceBubble(t('voiceCancelled'), 1800)
  }

  function syncWake() {
    if (overlayWindow) return   // the overlay is display only: never open the microphone
    const wanted = wakeOn() && wakePhrase()
    const searchKey = wakeSearchKey()
    if (searchKey !== wake.searchKey) {
      wake.searchKey = searchKey
      wake.generation += 1
      wake.busy = false
      wake.tail = null
      wake.chunks = []
      wake.utterance?.reset()
    }
    if (wanted && !wake.active) void startWake()
    else if (!wanted && wake.active) stopWake()
  }

  async function wakeCycle(utterance) {
    if (!wakeOn() || !wakePhrase() || !wake.active || wake.busy || talk.active || talk.busy) return
    const searching = !wake.collectUntil
    const standalone = searching && wakeStandalone()
    if (standalone && !utterance) return
    // Don't let her own spoken cue consume the response window.
    if (talking) {
      if (wake.collectUntil) wake.collectUntil = Date.now() + wakeIdle()
      return
    }
    const generation = wake.generation
    const fresh = standalone ? utterance : flatten(wake.chunks)
    wake.chunks = []
    const { samples, tail } = wakeWindow(fresh, wake.tail, wake.rate, searching && !standalone)
    wake.tail = tail
    wake.busy = true
    const controller = new AbortController()
    wake.request = controller
    try {
      if (!standalone && fresh.length < wake.rate * 0.8) return
      const response = await fetch('api/wake', {
        method: 'POST', body: encodeWav(resample(samples, wake.rate, 16000), 16000), credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' }, signal: requestSignal(controller, 30000),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const result = await response.json()
      if (generation !== wake.generation || (standalone && (talking || talk.active || talk.busy))) return
      const text = String(result?.text ?? '').trim()
      if (!text) return
      if (searching) {
        const match = result?.match
        if (!match || (standalone && match.standalone !== true)) return
        // Only the non-standalone mode can carry a command from the wake window into the turn.
        wake.tail = null
        wake.utterance?.reset()
        if (standalone) wake.chunks = []
        wake.parts = !standalone && useful(match.after) ? [match.after] : []
        wake.collectUntil = Date.now() + wakeIdle()
        setListening(true)
        showVoiceBubble(t('listening'))
        playCue()
        return
      }
      const command = wakeStandalone() ? text : (result?.match?.stripped ?? text)
      if (useful(command)) {
        wake.parts.push(command)
        wake.collectUntil = Date.now() + wakeIdle()
      }
    } catch (error) {
      // A cancelled cycle (tap-to-cancel bumped the generation) is not a failure to log.
      if (generation !== wake.generation) return
      report('warn', `wake cycle: ${error && error.message || error}`)
    } finally {
      if (wake.request === controller) wake.request = null
      if (generation === wake.generation) wake.busy = false
      if (generation === wake.generation && wake.collectUntil && Date.now() >= wake.collectUntil) {
        wake.collectUntil = 0
        wake.utterance?.reset()
        setListening(false)
        // The wake-word turn is over too: drop the lean and go back to the idle animation.
        releaseListeningPose()
        const said = wake.parts.join('，').trim()
        wake.parts = []
        // Nothing worth sending arrived (a cough, a door, the tail of her own cue): leave quietly
        // instead of hanging on, and never keep the "listening" bubble on her chest.
        if (said) void submitSpoken(said)
        else showVoiceBubble('', 0)
      }
    }
  }

  async function submitSpoken(text) {
    if (cfg?.voice?.manualSend === true) { openVoiceInput(text); return }
    const generation = wake.generation
    const controller = new AbortController()
    wake.request = controller
    wake.submitting = true
    try {
      const response = await fetch('api/voice-text', {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text }), signal: controller.signal,
      })
      const result = await response.json().catch(() => null)
      if (generation !== wake.generation) return
      showVoiceResult(text, result)
    } catch (error) {
      if (generation !== wake.generation) return
      report('warn', `wake submit: ${error && error.message || error}`)
    } finally {
      if (wake.request === controller) wake.request = null
      if (generation === wake.generation) wake.submitting = false
    }
  }

  // ---- drag and click -----------------------------------------------------
  // The window host performs the drag natively: it captures the mouse and moves
  // the window by the cursor's physical displacement. The page only reports the
  // press and reacts to the result, so the window cannot drift.

  let press = null
  // Set when a second pointer cancelled a held recording: the release of the first
  // pointer must not then read as a fresh click (pop) on top of the cancellation.
  let suppressClick = false

  els.wrap.addEventListener('pointerdown', event => {
    // A second finger landing while the first still holds her for push-to-talk: the held
    // pointer cannot click again, so this is the tap that cancels the recording.
    if (press && event.pointerId !== press.id && talk.active && cancelOnClickEnabled(cfg?.voice)) {
      suppressClick = true
      void cancelListening()
      return
    }
    if (event.button !== 0 || !event.isPrimary || press || !cfg || panelOpen) return
    suppressClick = false
    // A finger arrives as a pointer with a different type: the host cannot follow the mouse cursor
    // for it, so it gets the raw screen coordinates and the page drives the movement.
    const touch = event.pointerType !== 'mouse'
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, touch }
    els.wrap.classList.add('dragging')
    if (bridge) sendHost({ t: 'drag-start', touch, x: event.screenX, y: event.screenY })
    // Holding still starts listening; moving first cancels it and drags instead.
    scheduleTalk()
  })

  window.addEventListener('pointermove', event => {
    if (!press) return
    if (press.touch && bridge) sendHost({ t: 'drag-move', x: event.screenX, y: event.screenY })
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) <= DRAG_THRESHOLD) return
    press.moved = true
    cancelTalk()
    // Only a still press is push-to-talk: once it turns into a drag, drop any recording it began.
    if (talk.active && !talk.fromMic) void cancelListening()
  })

  function releasePress() {
    press = null
    els.wrap.classList.remove('dragging')
  }

  /**
   * One tap on the pet while speech is in flight cancels that input instead of the
   * usual click pop: the recording is discarded, recognition is aborted (and the
   * Host drops the transcript), or the wake-word turn is thrown away. Returns
   * whether anything was cancelled. The held recording is not reachable this way —
   * its pointer is still down — the second-pointer path in `pointerdown` owns it.
   */
  function cancelVoiceInput() {
    const target = voiceCancelTarget({
      talkActive: talk.active,
      talkBusy: talk.busy,
      wakeCollecting: wake.collectUntil > 0,
      wakeSubmitting: wake.submitting,
    })
    if (!target) return false
    if (target === 'talk-hold') { void cancelListening(); return true }
    if (target === 'talk') {
      talk.generation += 1
      try { talk.request?.abort() } catch { /* already gone */ }
      talk.request = null
      talk.busy = false
      releaseListeningPose()
      if (voiceInput) {
        if (voiceInput.base.trim()) {
          finishVoiceInput('')
          setVoiceStatus(t('voiceCancelled'))
          voiceStatusTimer = setTimeout(() => setVoiceStatus(''), 1800)
        } else {
          closeVoiceInput()
          showVoiceBubble(t('voiceCancelled'), 1800)
        }
      } else showVoiceBubble(t('voiceCancelled'), 1800)
      return true
    }
    cancelWakeTurn()
    return true
  }

  function petClicked() {
    if (suppressClick) { suppressClick = false; return }
    if (cancelOnClickEnabled(cfg?.voice) && cancelVoiceInput()) return
    clickEffect()
    api('click', {}).catch(() => {})
  }

  // The host ends a mouse drag on WM_LBUTTONUP, but a touch that lands on the WebView2 never reaches
  // the window procedure, so the page has to say when the finger is lifted.
  function endTouchDrag() {
    if (!press || !press.touch) return false
    if (bridge) sendHost({ t: 'drag-end' })
    releasePress()
    cancelTalk()
    if (talk.active) { void stopListening(); return true }
    return false
  }

  // Without the native host (plain browser) a click is a press that did not move.
  window.addEventListener('pointerup', event => {
    if (!press || event.pointerId !== press.id) return
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_THRESHOLD
    if (endTouchDrag()) return
    if (bridge) return
    releasePress()
    cancelTalk()
    if (talk.active) { void stopListening(); return }
    if (!moved) petClicked()
  })
  window.addEventListener('pointercancel', event => {
    if (!endTouchDrag()) releasePress()
  })

  // ---- touch mask ---------------------------------------------------------
  // Windows only applies the per-pixel alpha of a layered window to the mouse; touch and pen are
  // routed by the window geometry. The host therefore clips the window to a coarse mask of the
  // pixels she actually covers. Any non-zero alpha keeps the whole cell, so nothing visible is cut.

  const maskCanvas = document.createElement('canvas')
  let maskBusy = false
  let maskKey = ''
  let touchMaskOn = true
  // Sixteen nearest samples per cell. A smoothed downscale *averages* alpha, so a thin tail or an
  // antenna falls under the threshold and the cell is dropped; a single sample per cell instead
  // lands in the gap between two strands. Any opaque subsample keeps the cell.
  const MASK_COLS = 64
  const MASK_SUB = 4

  // The region is window geometry, so the host owns it: switching the clip off has to be said out
  // loud, otherwise the last shape stays applied and the page cannot undo it from the DOM side.
  function syncTouchMask() {
    if (overlayWindow) return   // the overlay has no native window region to clip
    const wanted = cfg?.live2d?.touchMask !== false
    if (wanted === touchMaskOn) return
    touchMaskOn = wanted
    maskKey = ''
    sendHost({ t: 'touch-mask', v: wanted })
  }

  function sampleTouchMask() {
    const app = live2d.app
    if (!app || !app.view || maskBusy || panelOpen) return
    // The switch turns the region off; touch then blocks the transparent corners again.
    if (!touchMaskOn || cfg?.live2d?.touchMask === false) return
    const cols = MASK_COLS
    const rows = Math.max(16, Math.round((cols * (window.innerHeight || 1)) / Math.max(1, window.innerWidth || 1)))
    maskBusy = true
    try {
      const fineCols = cols * MASK_SUB
      const fineRows = rows * MASK_SUB
      maskCanvas.width = fineCols
      maskCanvas.height = fineRows
      const context = maskCanvas.getContext('2d', { willReadFrequently: true })
      context.clearRect(0, 0, fineCols, fineRows)
      context.imageSmoothingEnabled = false
      context.drawImage(app.view, 0, 0, fineCols, fineRows)
      const data = context.getImageData(0, 0, fineCols, fineRows).data
      const cells = new Array(cols * rows)
      let any = false
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          let on = 0
          for (let sy = 0; sy < MASK_SUB && !on; sy++) {
            const base = ((row * MASK_SUB + sy) * fineCols + col * MASK_SUB) * 4 + 3
            for (let sx = 0; sx < MASK_SUB; sx++) {
              if (data[base + sx * 4] > 1) { on = 1; break }
            }
          }
          cells[row * cols + col] = on
          if (on) any = true
        }
      }
      // The canvas only covers the pet box, not the whole window, so the host needs its rectangle:
      // spreading the mask over the full window shifted the region and cut the tail.
      const rect = app.view.getBoundingClientRect()
      // An all-transparent sample means the buffer was already gone; keep the region that is in place.
      if (!any) return
      const message = { t: 'mask', x: rect.left, y: rect.top, w: rect.width, h: rect.height, cols, rows, cells: cells.join('') }
      // The host rebuilds its window region from this and every rebuild repaints the window, so an
      // unchanged mask must not be sent at all.
      const key = `${message.x}|${message.y}|${message.w}|${message.h}|${message.cols}|${message.rows}|${message.cells}`
      if (key === maskKey) return
      maskKey = key
      sendHost(message)
    } catch (error) {
      report('warn', `mask: ${error && error.message || error}`)
    } finally {
      maskBusy = false
    }
  }

  window.setInterval(() => { if (!overlayWindow) sampleTouchMask() }, 350)

  // ---- right-click menu ---------------------------------------------------

  function closeMenu() {
    if (els.menu.classList.contains('hidden')) return
    els.menu.classList.add('hidden')
    lastHit = ''
    syncLayout()
  }

  // ---- bubble history -------------------------------------------------------
  // A scroll box drawn in the pet window itself: the messages recorded this session, oldest
  // first so the newest sits at the bottom, each stamped with when it appeared. Its box joins
  // the hit regions (see computeHit) so the host delivers pointer and wheel input to it.

  // `entries` is oldest-first when given (the history window's copy); without it the pet
  // page's own list is rendered, also oldest first. `keepScroll` preserves the reading
  // position when a live entry is appended below, unless the reader is already at the bottom.
  function renderHistory(entries = null, keepScroll = false) {
    const list = entries || bubbleHistory
    const atBottom = els.historyList.scrollTop + els.historyList.clientHeight >= els.historyList.scrollHeight - 4
    const scrollTop = els.historyList.scrollTop
    els.historyTitle.textContent = t('history')
    els.historyClose.textContent = t('close')
    els.historyClose.setAttribute('aria-label', t('close'))
    if (!list.length) {
      els.historyList.replaceChildren(el('div', { class: 'history-empty', text: t('historyEmpty') }))
      return
    }
    const items = list.map(entry => el('div', { class: 'history-item' }, [
      el('span', { class: 'history-time', text: formatHistoryTime(entry.at) }),
      el('div', { class: 'history-text', text: entry.text }),
    ]))
    els.historyList.replaceChildren(...items)
    // Open at the newest message; a live message only pulls the view down when the reader had
    // already scrolled to the bottom, so someone reading older entries is not yanked away.
    els.historyList.scrollTop = keepScroll && !atBottom ? scrollTop : els.historyList.scrollHeight
  }

  function closeHistory() {
    if (historyWindow) { sendHost({ t: 'close-history' }); return }
    if (els.history.classList.contains('hidden')) return
    els.history.classList.add('hidden')
    lastHit = ''
    syncLayout()
  }

  function toggleHistory() {
    if (!els.history.classList.contains('hidden')) { closeHistory(); return }
    closeMenu()
    // With the native host the list lives in its own window, like settings; the in-window
    // box below is only the plain-browser fallback.
    if (bridge && !historyWindow) { sendHost({ t: 'open-history' }); return }
    renderHistory()
    els.history.classList.remove('hidden')
    els.historyClose.focus()
    lastHit = ''
    syncLayout()
  }

  let restartPending = false
  async function restartPet() {
    if (restartPending) return
    restartPending = true
    showVoiceBubble(t('restartStarting'))
    try {
      await api('restart', {})
      setTimeout(() => {
        restartPending = false
        showVoiceBubble('', 0)
      }, 5000)
    } catch (error) {
      restartPending = false
      showVoiceBubble(t('restartFailed', { e: error.message }), 6000)
    }
  }

  function openMenu(x, y) {
    closeHistory()
    report('info', 'Pet context menu opened')
    const items = [
      // Offered greyed out instead of appearing and disappearing between openings, so the list keeps
      // the same shape whether or not she is talking.
      { key: 'skipMessage', enabled: current !== null, run: skipMessage },
      { key: 'saySomething', run: () => { togglePanel(true); const input = els.panel.querySelector('[data-role="say"]'); if (input) input.focus() } },
      { key: 'history', run: () => toggleHistory() },
      { key: 'settings', run: () => togglePanel(true) },
      { key: 'hide', run: () => { sendHost({ t: 'hide' }); api('hidden', {}).catch(() => {}) } },
      { key: 'restart', run: () => void restartPet() },
      { key: 'quit', run: () => api('quit', {}).catch(() => {}) },
    ]
    const heading = el('span', { class: 'menu-voice-heading', text: t('menuVoiceTarget') })
    const target = el('span', { class: 'menu-voice-target', text: t('menuVoiceLoading') })
    const summary = el('div', { id: 'menu-voice-summary', class: 'menu-voice-summary', role: 'status' }, [heading, target])
    // Top-right cross that only closes the menu: with a shrunken pet the menu
    // covers the whole window, so clicking away or pressing Escape (the host
    // window never takes focus) may be the only way out until now.
    const closeButton = el('button', { class: 'menu-close', type: 'button', text: '✕', onclick: closeMenu })
    closeButton.setAttribute('aria-label', t('close'))
    closeButton.title = t('close')
    els.menu.replaceChildren(closeButton, summary)
    els.menu.setAttribute('aria-describedby', summary.id)
    const showDestination = result => {
      if (!summary.isConnected || els.menu.classList.contains('hidden')) return
      const fallback = { unavailable: 'menuVoiceUnavailable', disabled: 'menuVoiceDisabled' }
      heading.textContent = t(result?.wakeOnly ? 'menuVoiceWakeTarget' : 'menuVoiceTarget')
      target.textContent = result?.label || t(fallback[result?.status] || 'menuVoiceUnknown')
      target.title = target.textContent
    }
    api('voice-destination', {}).then(showDestination, () => showDestination(null))
    for (const item of items) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = t(item.key)
      button.setAttribute('role', 'menuitem')
      if (item.enabled === false) { button.disabled = true; button.setAttribute('aria-disabled', 'true') }
      button.addEventListener('click', () => { closeMenu(); item.run() })
      els.menu.appendChild(button)
    }
    els.menu.classList.remove('hidden')
    // A menu scrolled down last time must reopen at the top, where its cross is.
    els.menu.scrollTop = 0
    const width = els.menu.offsetWidth
    const height = els.menu.offsetHeight
    const left = clamp(x, 6, Math.max(6, window.innerWidth - width - 6))
    const top = clamp(y, 6, Math.max(6, window.innerHeight - height - 6))
    els.menu.style.left = `${left}px`
    els.menu.style.top = `${top}px`
    lastHit = ''
    syncLayout()
  }

  document.addEventListener('contextmenu', event => {
    if (panelOpen) return
    event.preventDefault()
    if (els.wrap.contains(event.target) || event.target === els.bubble || els.bubble.contains(event.target)) openMenu(event.clientX, event.clientY)
    else { closeMenu(); closeHistory() }
  })

  document.addEventListener('pointerdown', event => { if (!els.menu.contains(event.target)) closeMenu(); if (!els.history.contains(event.target)) closeHistory() }, true)
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { closeMenu(); closeHistory(); if (panelOpen) togglePanel(false) } })
  els.historyClose.addEventListener('click', () => closeHistory())

  // ---- settings panel -----------------------------------------------------

  function togglePanel(open) {
    if (open) closeHistory()
    if (!open) micMeter?.stop()
    if (bridge) {
      closeMenu()
      sendHost({ t: open ? 'open-settings' : 'close-settings' })
      return
    }
    panelOpen = open
    closeMenu()
    sendHost({ t: 'contextmenu', v: open })
    sendHost({ t: 'focus', v: open })
    if (open) {
      sendHost({ t: 'voices' })
      renderPanel()
      els.panel.classList.remove('hidden')
    } else {
      els.panel.classList.add('hidden')
      panelNote = null
    }
    lastHit = ''
    syncLayout()
  }

  async function save(patch, onError) {
    try {
      const next = await api('settings', { patch })
      applyState(next)
    } catch (error) {
      const message = t('saveFailed', { e: error.message })
      if (onError) onError(message)
      else panelNote = { kind: 'err', text: message }
      if (panelOpen) renderPanel()
    }
  }

  /**
   * Drag preview of the size slider. Her window belongs to the native host, so the page cannot resize
   * it: it asks the host, which applies each step with one SetWindowPos. Nothing is written here — the
   * release saves the number that ended up on screen.
   */
  function previewScale(next) {
    if (!cfg) return
    cfg.scale = clamp(Number(next) || 1, SCALE_MIN, scaleMax())
    if (settingsWindow) {
      // The dialog is its own window, so it asks for her window directly.
      const box = desiredBox()
      sendHost({ t: 'resize', w: box, h: box })
      return
    }
    requestWindowSize()
    layoutPet()
  }

  function pickFolder(title) {
    return new Promise(resolve => {
      const id = `f${++idCounter}`
      const timer = setTimeout(() => { folderWaiters.delete(id); resolve(null) }, 180000)
      folderWaiters.set(id, path => { clearTimeout(timer); resolve(path) })
      if (!sendHost({ t: 'pick-folder', id, title })) { clearTimeout(timer); folderWaiters.delete(id); resolve(null) }
    })
  }

  function el(tag, props = {}, children = []) {
    const node = document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (key === 'class') node.className = value
      else if (key === 'text') node.textContent = value
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
      else if (key === 'dataset') Object.assign(node.dataset, value)
      else if (value === true) node.setAttribute(key, '')
      else if (value !== false && value !== undefined && value !== null) node.setAttribute(key, String(value))
    }
    for (const child of children) if (child) node.appendChild(child)
    return node
  }

  function describeSetting(label, input, description) {
    input.id ||= `setting-${++idCounter}`
    label.htmlFor = input.id
    label.replaceChildren(el('span', { class: 'setting-help', text: label.textContent, title: description }))
    const hint = el('span', { id: `${input.id}-hint`, text: description, hidden: true })
    input.setAttribute('aria-describedby', hint.id)
    return hint
  }

  function row(label, control, description) {
    const name = el('label', { text: label })
    if (!description) return el('div', { class: 'row' }, [name, control])
    const input = control.matches('input, select') ? control : control.querySelector('input, select')
    // A control with no input/select inside (e.g. a button group) has nowhere to hang
    // the hint: render the plain row instead of throwing and blanking the whole panel.
    if (!input) return el('div', { class: 'row' }, [name, control])
    return el('div', { class: 'row' }, [name, control, describeSetting(name, input, description)])
  }

  /**
   * A slider that previews every movement (`onPreview`, optional) and commits the settled value
   * (`onChange`). Most settings are only worth saving on release, but the size of the pet has to be
   * seen while the thumb is being dragged — there is nothing else to look at.
   */
  function range(value, min, max, step, onChange, onPreview) {
    const decimals = String(step).split('.')[1]?.length ?? 0
    const numeric = Number(value)
    // The stored value can be outside the range the screen allows (an old, oversized setting), and a
    // range input would silently clamp the thumb while the number next to it kept the old value.
    const start = clamp(Number.isFinite(numeric) ? numeric : Number(min), Number(min), Number(max))
    // One listener for each event, attached once: `onchange` in the attributes *and* an
    // addEventListener below made every release save twice and rebuild the panel twice.
    const input = el('input', { type: 'range', min, max, step, value: start })
    const output = el('output', { class: 'value', text: format(start) })
    let held = false
    function format(number) {
      const digits = decimals > 0 && Number(step) >= 0.1 ? 1 : decimals
      return digits > 0 ? number.toFixed(digits) : String(Math.round(number))
    }
    function preview(next) {
      output.textContent = format(next)
      if (onPreview) onPreview(next)
    }
    function commit(next) {
      preview(next)
      onChange(next)
    }
    // While the thumb is held the panel must not be rebuilt: the save that follows a release comes
    // back as a state broadcast, and replacing the element mid-drag drops the drag.
    function release() {
      if (!held) return
      held = false
      heldRanges.delete(release)
    }
    input.addEventListener('pointerdown', () => { if (!held) { held = true; heldRanges.add(release) } })
    input.addEventListener('input', () => preview(Number(input.value)))
    // `change` is the commit, for a released thumb and for a keyboard change alike.
    input.addEventListener('change', () => { commit(Number(input.value)); release() })
    return el('span', { class: 'slider' }, [input, output])
  }

  function checkbox(value, onChange) {
    return el('input', { type: 'checkbox', onchange: event => onChange(event.target.checked) })
  }

  function textField(value, onChange, placeholder) {
    return el('input', { type: 'text', value: value || '', placeholder: placeholder || '', onchange: event => onChange(event.target.value.trim()) })
  }

  function colorField(value, onChange, fallback = DEFAULT_OUTLINE_COLOR) {
    const initial = parseHexColor(value, fallback).hex
    const picker = el('input', { type: 'color', value: initial })
    const text = el('input', { type: 'text', value: initial, placeholder: fallback })
    picker.addEventListener('change', () => {
      const next = parseHexColor(picker.value, fallback).hex
      text.value = next
      onChange(next)
    })
    text.addEventListener('change', () => {
      const next = parseHexColor(text.value, fallback).hex
      picker.value = next
      text.value = next
      onChange(next)
    })
    return el('span', { class: 'color-control' }, [picker, text])
  }

  function select(options, value, onChange) {
    const node = el('select', { onchange: event => onChange(event.target.value) })
    for (const option of options) {
      const item = el('option', { value: option.value, text: option.label })
      if (option.value === value) item.selected = true
      node.appendChild(item)
    }
    return node
  }

  function credentialControls(provider) {
    const zh = cfg.language !== 'en'
    const label = (chinese, english) => zh ? chinese : english
    const input = el('input', { type: 'password', autocomplete: 'off', 'aria-label': 'API Key' })
    const status = el('p', { class: 'note err', role: 'alert', hidden: true })
    const state = el('span', { class: 'key-state', 'aria-live': 'polite' })
    const saveKey = el('button', { type: 'button', text: label('保存密钥', 'Save key') })
    const removeKey = el('button', { type: 'button', text: label('删除密钥', 'Remove key') })
    const retry = el('button', { type: 'button', text: label('重新检查', 'Check again'), hidden: true })
    const removeNote = el('p', { class: 'note', hidden: true, text: label('删除也会移除此服务在旧版中保存的密钥。', 'Removing the key also removes any key saved for this provider in the previous version.') })
    function present(result) {
      state.textContent = result.source === 'legacy' ? label('沿用旧版密钥', 'Using previous version’s key')
        : result.configured ? label('已保存', 'Saved') : label('未设置', 'Not set')
      input.placeholder = result.configured ? label('输入新密钥可替换', 'Type a new key to replace it') : ''
      input.disabled = saveKey.disabled = !result.writable
      removeNote.hidden = removeKey.disabled = !result.writable || !result.configured
    }
    async function update(action) {
      const secret = input.value
      input.value = ''
      input.disabled = saveKey.disabled = removeKey.disabled = true
      status.hidden = retry.hidden = removeNote.hidden = true
      state.textContent = label('检查中…', 'Checking…')
      try {
        present(await api('tts-credential', { provider, action, ...(action === 'set' ? { secret } : {}) }))
      } catch {
        if (action !== 'status') {
          try {
            present(await api('tts-credential', { provider, action: 'status' }))
            status.textContent = label('无法完成密钥操作，请重试。', 'Could not complete the key operation. Try again.')
            status.hidden = false
            return
          } catch { /* Status is also unavailable. */ }
        }
        state.textContent = label('状态不可用', 'Status unavailable')
        retry.hidden = false
      }
    }
    saveKey.addEventListener('click', () => { if (input.value.trim()) void update('set') })
    removeKey.addEventListener('click', () => void update('remove'))
    retry.addEventListener('click', () => void update('status'))
    void update('status')
    input.id = 'tts-api-key'
    return el('div', { class: 'field' }, [el('label', { for: input.id }, [el('span', { text: 'API Key' }), state]), input,
      el('div', { class: 'btns' }, [saveKey, removeKey, retry]), removeNote, status])
  }

  // The panel is split into tabs: ten headings down one scroll column made every setting hard to
  // find. `panelTab` survives a re-render, so saving a value does not jump back to the first tab.
  let panelTab = 'look'
  // The collapsible "思考中...." group keeps its state across panel re-renders, like the tab.
  let thinkingSettingsOpen = false
  let selectedPreview = null
  let micMeter
  window.addEventListener('pagehide', () => micMeter?.stop())
  const tabTitles = { look: 'tabLook', bubble: 'tabBubble', sound: 'tabSound', model: 'tabModel', actions: 'tabActions', voice: 'tabVoice', api: 'tabApi' }
  const ACTION_LABELS_ZH = {
    neutral: '默认', happy: '开心', sad: '难过', angry: '生气', surprised: '惊讶',
    fearful: '害怕', disgusted: '嫌弃', shy: '害羞', idea: '灵光一闪', proud: '得意',
    grievance: '委屈', thinking: '思考', love: '喜欢', greet: '打招呼', sleepy: '困倦',
  }
  const ACTION_LABELS_EN = {
    neutral: 'Neutral', happy: 'Happy', sad: 'Sad', angry: 'Angry', surprised: 'Surprised',
    fearful: 'Fearful', disgusted: 'Disgusted', shy: 'Shy', idea: 'Idea', proud: 'Proud',
    grievance: 'Pout', thinking: 'Thinking', love: 'Love', greet: 'Greet', sleepy: 'Sleepy',
  }

  // The panel is swapped in only once built, so a throw mid-build would leave it
  // blank (or frozen) with no trace: keep the last good render and log instead.
  function renderPanel() {
    try { renderPanelInner() } catch (error) { report('error', `settings panel: ${error && error.message || error}`) }
  }

  function renderPanelInner() {
    if (!cfg || !panelOpen) return
    // A slider is held right now: the DOM it lives in must not be replaced underneath the pointer,
    // and the value on its way back from the host would restart the drag.
    if (heldRanges.size > 0) return
    micMeter?.stop()
    const body = el('div', { id: 'panel-body' })
    const header = el('header', {}, [
      el('span', { text: t('title') }),
      el('button', { type: 'button', text: t('close'), onclick: () => togglePanel(false) }),
    ])
    // Every setting goes into exactly one category panel; `push` appends to whichever is current.
    const panels = new Map()
    const order = []
    let target = body
    const push = node => target.appendChild(node)
    const section = (key, title) => {
      let panel = panels.get(key)
      if (!panel) {
        panel = el('div', { class: 'tab-panel', dataset: { tab: key } })
        panels.set(key, panel)
        order.push(key)
        body.appendChild(panel)
      }
      target = panel
      if (title) panel.appendChild(el('h3', { text: title }))
      return panel
    }

    // Appearance
    section('look', t('sAppearance'))
    // The upper end is the largest size this screen can actually show; the old fixed 5.0 offered
    // most of its travel for sizes the window was clamped away from.
    push(row(t('scale'), range(cfg.scale, SCALE_MIN, scaleMax(), SCALE_STEP, value => save({ scale: value }), previewScale)))
    push(row(t('opacity'), range(cfg.opacity, 0.2, 1, 0.05, value => save({ opacity: value }))))
    const topmostBox = checkbox(cfg.topmost, value => save({ topmost: value })); topmostBox.checked = !!cfg.topmost
    push(row(t('topmost'), topmostBox))
    const clickBox = checkbox(cfg.clickThrough, value => save({ clickThrough: value })); clickBox.checked = !!cfg.clickThrough
    push(row(t('clickThrough'), clickBox))
    const offscreenBox = checkbox(cfg.allowOffscreen, value => save({ allowOffscreen: value })); offscreenBox.checked = !!cfg.allowOffscreen
    push(row(t('allowOffscreen'), offscreenBox))
    const obsCaptureBox = checkbox(cfg.obsCapture === true, value => save({ obsCapture: value }))
    obsCaptureBox.checked = cfg.obsCapture === true
    push(row(t('obsCapture'), obsCaptureBox, t('obsCaptureNote')))
    const inWindowBox = checkbox(cfg.bubble?.inWindow === true, value => {
      if (value) save({ bubble: { inWindow: true }, obsCapture: true })
      else save({ bubble: { inWindow: false } })
    })
    inWindowBox.checked = cfg.bubble?.inWindow === true
    push(row(t('bubbleInWindow'), inWindowBox, t('bubbleInWindowNote')))
    // OBS browser-source overlay: display-only page showing the pet, bubbles and transcripts.
    push(el('div', { class: 'note', text: t('overlayNote') }))
    push(el('div', { class: 'btns' }, [el('button', {
      type: 'button', text: t('overlayCopy'),
      onclick: async () => {
        try {
          const result = await api('overlay-url', {})
          const copied = await copyTextToClipboard(result?.url, { bridge })
          overlayCopyNote = copied ? t('overlayCopied') : t('overlayCopyFailed')
        } catch { overlayCopyNote = t('overlayCopyFailed') }
        if (panelOpen) renderPanel()
      },
    })]))
    if (overlayCopyNote) push(el('div', { class: 'note', role: 'status', text: overlayCopyNote }))

    // Bubble
    section('bubble', t('sBubble'))
    push(row(t('bubbleMaxChars'), el('input', { type: 'number', min: 8, max: 120, value: cfg.bubbleMaxChars, onchange: event => save({ bubbleMaxChars: Number(event.target.value) }) })))
    push(row(t('bubbleMsPerChar'), el('input', { type: 'number', min: 40, max: 600, step: 10, value: cfg.bubbleMsPerChar, onchange: event => save({ bubbleMsPerChar: Number(event.target.value) }) })))
    const bubble = cfg.bubble || {}
    // Output (her speech) and input (the microphone transcript) are placed independently.
    const speechPlace = bubble.speech || {}
    const voicePlace = bubble.voice || {}
    section('bubble', t('sBubbleOut'))
    const preventInterrupt = checkbox(speechPlace.preventInterrupt === true, value => {
      bubbleProtectionError = ''
      void save({ bubble: { speech: { preventInterrupt: value } } }, message => { bubbleProtectionError = message })
    })
    preventInterrupt.checked = speechPlace.preventInterrupt === true
    push(row(t('preventBubbleInterrupt'), preventInterrupt, t('preventBubbleInterruptNote')))
    if (bubbleProtectionError) push(el('div', { class: 'note err', role: 'alert', text: bubbleProtectionError }))
    const leadAvailable = Number.isFinite(speechPlace.leadSeconds)
    const leadPending = bubbleLeadSave.pending
    const leadSlider = range(leadPending ?? (leadAvailable ? speechPlace.leadSeconds : 0), 0, 2, 0.1, async value => {
      if (!Number.isFinite(cfg?.bubble?.speech?.leadSeconds) || bubbleLeadSave.pending !== null) return
      const refocus = document.activeElement?.dataset.leadSlider === 'true'
      bubbleLeadSave.pending = value
      bubbleLeadSave.error = ''
      // Release the drag's render guard before repainting the disabled state.
      queueMicrotask(renderPanel)
      try {
        const next = await api('settings', { patch: { bubble: { speech: { leadSeconds: value } } } })
        bubbleLeadSave.pending = null
        const confirmed = next?.config?.bubble?.speech?.leadSeconds
        if (!Number.isFinite(confirmed)) bubbleLeadSave.error = 'bubbleLeadNeedsReload'
        else if (Math.abs(confirmed - value) > 1e-9) bubbleLeadSave.error = 'bubbleLeadNotSaved'
        if (next?.config) applyState(next)
      } catch {
        bubbleLeadSave.pending = null
        bubbleLeadSave.error = 'bubbleLeadNotSaved'
      } finally {
        if (panelOpen && panelTab === 'bubble') {
          renderPanel()
          if (refocus && document.activeElement === document.body) els.panel.querySelector('[data-lead-slider]')?.focus({ preventScroll: true })
        }
      }
    })
    const leadInput = leadSlider.querySelector('input')
    leadInput.dataset.leadSlider = 'true'
    leadInput.disabled = !leadAvailable || leadPending !== null
    if (!leadAvailable && leadPending === null) leadSlider.querySelector('output').textContent = '—'
    push(row(t('bubbleLeadSeconds'), leadSlider, leadAvailable ? t('bubbleLeadNote') : t('bubbleLeadNeedsReload')))
    if (leadPending === null && leadAvailable && bubbleLeadSave.error) {
      push(el('div', { class: 'note err', role: 'alert', text: t(bubbleLeadSave.error) }))
    }
    push(row(t('bubbleOverrunSeconds'), range(speechPlace.overrunSeconds ?? 5, 0, 60, 0.5, value => save({ bubble: { speech: { overrunSeconds: value } } })), t('bubbleOverrunNote')))
    push(row(t('bubbleAnchor'), range(speechPlace.anchor ?? 0, -0.5, 1.5, 0.01, value => save({ bubble: { speech: { anchor: value } } })), t('bubbleAnchorNote')))
    push(row(t('bubbleOffsetX'), range(speechPlace.offsetX ?? 0, -400, 400, 1, value => save({ bubble: { speech: { offsetX: value } } }))))
    push(row(t('bubbleOffsetY'), range(speechPlace.offsetY ?? 0, -400, 400, 1, value => save({ bubble: { speech: { offsetY: value } } }))))
    section('bubble', t('sBubbleIn'))
    push(row(t('bubbleAnchor'), range(voicePlace.anchor ?? 0.64, -0.5, 1.5, 0.01, value => save({ bubble: { voice: { anchor: value } } })), t('bubbleAnchorNote')))
    push(row(t('bubbleOffsetX'), range(voicePlace.offsetX ?? 0, -400, 400, 1, value => save({ bubble: { voice: { offsetX: value } } }))))
    push(row(t('bubbleOffsetY'), range(voicePlace.offsetY ?? 0, -400, 400, 1, value => save({ bubble: { voice: { offsetY: value } } }))))
    push(row(t('bubbleVoiceMaxChars'), el('input', { type: 'number', min: 20, max: 2000, value: voicePlace.maxChars ?? 300, onchange: event => save({ bubble: { voice: { maxChars: Number(event.target.value) } } }) })))
    push(row(t('bubbleFontSize'), range(bubble.fontSize ?? 14, 9, 32, 0.5, value => save({ bubble: { fontSize: value } }))))
    const fonts = [
      { value: '', label: t('fontDefault') },
      { value: '"Microsoft YaHei UI", "Microsoft YaHei", sans-serif', label: '微软雅黑' },
      { value: '"SimSun", "宋体", serif', label: '宋体' },
      { value: '"KaiTi", "楷体", serif', label: '楷体' },
      { value: '"Microsoft JhengHei UI", sans-serif', label: '微软正黑' },
      { value: 'Consolas, "Courier New", monospace', label: 'Consolas' },
    ]
    push(row(t('bubbleFont'), select(fonts, bubble.fontFamily || '', value => save({ bubble: { fontFamily: value } }))))
    push(row(t('bubbleColor'), textField(bubble.color, value => save({ bubble: { color: value } }), '#1c2333')))
    push(row(t('bubbleBg'), textField(bubble.background, value => save({ bubble: { background: value } }), '#ffffff 或 rgba(...)')))

    // Sound
    section('sound', t('sSound'))
    const soundBox = checkbox(cfg.clickSound, value => save({ clickSound: value })); soundBox.checked = !!cfg.clickSound
    push(row(t('clickSound'), soundBox))
    push(row(t('soundVolume'), range(cfg.soundVolume, 0, 1, 0.05, value => { save({ soundVolume: value }); playPop(value) })))

    // Voice
    const tts = cfg.tts || {}
    section('sound', t('sVoice'))
    push(row(t('ttsMode'), select([
      { value: 'off', label: t('ttsOff') }, { value: 'sapi', label: t('ttsSapi') }, { value: 'http', label: t('ttsHttp') },
      { value: 'minimax', label: 'MiniMax' }, { value: 'azure', label: 'Azure Speech' },
    ], tts.mode, value => save({ tts: { mode: value } }))))
    const cloudVoice = tts.mode === 'minimax' || tts.mode === 'azure'
    if (cloudVoice) push(credentialControls(tts.mode))
    if (tts.mode === 'sapi') {
      const voices = [{ value: '', label: t('ttsDefaultVoice') }, ...(state.voices || []).map(voice => ({ value: voice.name, label: `${voice.name} (${voice.culture})` }))]
      push(row(t('ttsVoice'), select(voices, tts.voice || '', value => save({ tts: { voice: value } }))))
    }
    if (tts.mode === 'minimax') {
      const voiceOptions = [
        ['female-shaonv', '少女音 female-shaonv'],
        ['Chinese (Mandarin)_Sweet_Lady', '甜美女声 Sweet_Lady'],
        ['Chinese (Mandarin)_Warm_Girl', '温柔女声 Warm_Girl'],
        ['Chinese (Mandarin)_Soft_Girl', '轻软女声 Soft_Girl'],
      ]
      push(row(t('ttsVoiceId'), select(
        [{ value: '', label: t('ttsDefaultVoice') }, ...voiceOptions.map(([value, label]) => ({ value, label }))],
        tts.voice || '',
        value => save({ tts: { voice: value } }),
      )))
      // MiniMax model preset: Turbo by default, HD for the higher-quality finish. A model
      // name typed in before this switch existed stays selectable so nothing silently changes.
      const minimaxModel = !tts.model || tts.model === 'tts-1' ? 'speech-2.8-turbo' : tts.model
      const minimaxModels = [
        { value: 'speech-2.8-turbo', label: 'speech-2.8-turbo' },
        { value: 'speech-2.8-hd', label: 'speech-2.8-hd' },
      ]
      if (!minimaxModels.some(option => option.value === minimaxModel)) minimaxModels.push({ value: minimaxModel, label: minimaxModel })
      push(row(t('ttsModel'), select(minimaxModels, minimaxModel, value => save({ tts: { model: value } }))))
      // HD-only advanced parameters: pitch, the voice-effect sliders, quality text
      // normalization and word timestamps. Turbo keeps the plain request body.
      if (minimaxModel.endsWith('-hd')) {
        push(row(t('ttsPitch'), range(tts.pitch ?? 0, -12, 12, 1, value => save({ tts: { pitch: value } })), t('ttsPitchNote')))
        push(row(t('ttsModifyPitch'), range(tts.modifyPitch ?? 0, -100, 100, 1, value => save({ tts: { modifyPitch: value } })), t('ttsModifyNote')))
        push(row(t('ttsModifyIntensity'), range(tts.modifyIntensity ?? 0, -100, 100, 1, value => save({ tts: { modifyIntensity: value } })), t('ttsModifyNote')))
        push(row(t('ttsModifyTimbre'), range(tts.modifyTimbre ?? 0, -100, 100, 1, value => save({ tts: { modifyTimbre: value } })), t('ttsModifyNote')))
        const textNormBox = checkbox(tts.textNormQuality === true, value => save({ tts: { textNormQuality: value } }))
        textNormBox.checked = tts.textNormQuality === true
        push(row(t('ttsTextNorm'), textNormBox, t('ttsTextNormNote')))
        const subtitleBox = checkbox(tts.subtitle === true, value => save({ tts: { subtitle: value } }))
        subtitleBox.checked = tts.subtitle === true
        push(row(t('ttsSubtitle'), subtitleBox, t('ttsSubtitleNote')))
      }
      const streamBox = checkbox(tts.stream === true, value => save({ tts: { stream: value } }))
      streamBox.checked = tts.stream === true
      push(row(t('ttsStream'), streamBox, t('ttsStreamNote')))
      push(row(t('ttsGroupId'), textField(tts.groupId, value => save({ tts: { groupId: value } })), t('ttsGroupIdNote')))
      // MiniMax voices that support it take a tone per request; `pet_say` can override it per line.
      push(row(t('ttsEmotion'), select([
        { value: '', label: t('ttsEmotionDefault') },
        { value: 'happy', label: t('ttsEmotionHappy') },
        { value: 'sad', label: t('ttsEmotionSad') },
        { value: 'angry', label: t('ttsEmotionAngry') },
        { value: 'fearful', label: t('ttsEmotionFearful') },
        { value: 'disgusted', label: t('ttsEmotionDisgusted') },
        { value: 'surprised', label: t('ttsEmotionSurprised') },
        { value: 'calm', label: t('ttsEmotionCalm') },
      ], tts.emotion || '', value => save({ tts: { emotion: value } }))))
    }
    if (tts.mode === 'http') {
      push(el('div', { class: 'field' }, [el('label', { text: t('ttsUrl') }), textField(tts.url, value => save({ tts: { url: value } }), 'https://host/v1/audio/speech')]))
      push(row(t('ttsModel'), textField(tts.model, value => save({ tts: { model: value } }))))
      push(row(t('ttsVoiceId'), textField(tts.voice, value => save({ tts: { voice: value } }))))
      push(row(t('ttsKeyEnv'), textField(tts.apiKeyEnv, value => save({ tts: { apiKeyEnv: value } }))))
    }
    if (tts.mode !== 'off') {
      push(row(t('ttsRate'), range(tts.rate ?? 1, 0.5, 2, 0.05, value => save({ tts: { rate: value } }))))
      push(row(t('ttsVolume'), range(tts.volume ?? 1, 0, 4, 0.05, value => save({ tts: { volume: value } }))))
      const tryButton = el('button', { type: 'button', text: busy ? t('ttsTrying') : t('ttsTry'), onclick: async () => {
        busy = true; renderPanel()
        const sample = cfg.language === 'en' ? 'Hello, I am Fish with U.' : '你好，我是鱼你一起。'
        ttsTestNote = ''
        try {
          if (preventsBubbleInterrupt()) {
            await api('say', { text: sample })
            ttsTestNote = t('ttsQueued')
          } else await speakChunk({ text: sample })
        } catch (error) { ttsTestNote = t('ttsFailed', { e: error.message }) }
        busy = false; renderPanel()
      } })
      tryButton.disabled = busy || tts.mode === 'azure'
      push(el('div', { class: 'btns' }, [tryButton]))
      if (ttsTestNote) push(el('div', { class: 'note', role: 'status', text: ttsTestNote }))
    }

    // Live2D
    const info = state.status && state.status.live2d ? state.status.live2d : {}
    const l2d = cfg.live2d || {}
    section('model', t('sLive2d'))
    let statusText = panelNote && typeof panelNote === 'object' ? panelNote.text : panelNote
    // The settings window never renders the model itself, so the status comes
    // from the server's resolved paths rather than this page's local renderer.
    if (!statusText) statusText = live2d.error ? `${t('live2dNone')} (${live2d.error})` : (info.model ? t('loaded', { name: info.modelName || '' }) : t('live2dNone'))
    push(el('div', { class: `note${live2d.error ? ' err' : ''}`, text: statusText }))
    if (!info.core) push(el('div', { class: 'note warn', text: t('live2dNeedCore') }))
    if (info.core && !info.modelUrl) push(el('div', { class: 'note warn', text: t('live2dNeedModel') }))
    if (info.notice) push(el('div', { class: 'note', text: t('live2dNotice') }))

    const agree = el('label', { class: 'inline' })
    const agreeBox = checkbox(l2d.accepted, value => save({ live2d: { accepted: value } }))
    agreeBox.checked = !!l2d.accepted
    const link = (label, url) => el('a', { href: '#', text: label, onclick: event => { event.preventDefault(); sendHost({ t: 'open-url', url }) } })
    agree.appendChild(agreeBox)
    agree.appendChild(el('span', { text: `${t('live2dAgree')} ` }))
    agree.appendChild(link(t('live2dLicense'), 'https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html'))
    agree.appendChild(el('span', { text: ' ' }))
    agree.appendChild(link(t('live2dSample'), 'https://www.live2d.com/eula/live2d-sample-model-terms_en.html'))
    push(agree)

    const samples = Array.isArray(info.samples) ? info.samples : []
    let sampleKey = samples.length > 0 ? samples[0].key : ''
    const sampleSelect = select(samples.map(sample => ({ value: sample.key, label: sample.label })), sampleKey, value => { sampleKey = value })
    if (samples.length > 0) push(row(t('live2dSamplePick'), sampleSelect))
    const act = async (what, extra) => {
      busy = true; panelNote = t('live2dWorking'); renderPanel()
      try {
        const result = await api('live2d', { action: what, ...extra })
        panelNote = result && result.message ? result.message : null
        if (result && result.state) applyState(result.state)
      } catch (error) { panelNote = { kind: 'err', text: t('downloadFailed', { e: error.message }) } }
      busy = false; renderPanel()
    }
    const buttons = el('div', { class: 'btns' })
    const add = (label, handler, primary) => { const button = el('button', { type: 'button', text: label, onclick: handler }); button.disabled = busy || (primary && !l2d.accepted); buttons.appendChild(button) }
    add(t('live2dDownloadCore'), () => act('download-core'), true)
    if (samples.length > 0) add(t('live2dDownloadModel'), () => act('download-model', { key: sampleKey }), true)
    add(t('live2dPickModel'), async () => { const path = await pickFolder(t('pickModelTitle')); if (path) act('use-model', { path }) })
    add(t('live2dPickCore'), async () => { const path = await pickFolder(t('pickCoreTitle')); if (path) act('use-core', { path }) })
    add(t('live2dClear'), () => act('clear'))
    push(buttons)
    push(row(t('live2dScale'), range(l2d.scale ?? 1, 0.5, 2, 0.05, value => save({ live2d: { scale: value } }))))
    push(row(t('live2dOffsetY'), range(l2d.offsetY ?? 0, -0.5, 0.5, 0.02, value => save({ live2d: { offsetY: value } }))))
    const maskBox = checkbox(l2d.touchMask !== false, value => save({ live2d: { touchMask: value } }))
    maskBox.checked = l2d.touchMask !== false
    push(row(t('touchMask'), maskBox, t('touchMaskNote')))
    const dynamicBox = checkbox(l2d.dynamicResolution !== false, value => save({ live2d: { dynamicResolution: value } }))
    dynamicBox.checked = l2d.dynamicResolution !== false
    push(row(t('dynamicResolution'), dynamicBox, t('dynamicResolutionNote')))
    const outlineStyle = normalizeOutlineStyle(l2d)
    const outlineBox = checkbox(outlineStyle.enabled, value => save({ live2d: { outlineEnabled: value } }))
    outlineBox.checked = outlineStyle.enabled
    push(row(t('live2dOutlineEnabled'), outlineBox, t('live2dOutlineEnabledNote')))
    const outlineWidthRow = range(outlineStyle.width ?? DEFAULT_OUTLINE_WIDTH, OUTLINE_WIDTH_MIN, OUTLINE_WIDTH_MAX, 0.5, value => save({ live2d: { outlineWidth: value } }))
    const outlineColorRow = colorField(outlineStyle.color, value => save({ live2d: { outlineColor: value } }), DEFAULT_OUTLINE_COLOR)
    const outlineFields = el('fieldset', { class: 'collapse-body', disabled: !outlineStyle.enabled }, [
      row(t('live2dOutlineWidth'), outlineWidthRow),
      row(t('live2dOutlineColor'), outlineColorRow),
    ])
    push(outlineFields)
    const autoActionBox = checkbox(l2d.autoActionFromEmotion === true, value => save({ live2d: { autoActionFromEmotion: value } }))
    autoActionBox.checked = l2d.autoActionFromEmotion === true
    push(row(t('autoActionFromEmotion'), autoActionBox, t('autoActionFromEmotionNote')))
    const profileInfo = info.profile || null
    const supportedCount = Array.isArray(profileInfo?.supportedActions) ? profileInfo.supportedActions.length : 0
    const profileSummary = profileInfo && profileInfo.source !== 'generic'
      ? t('live2dProfileLoaded', { name: profileInfo.name || profileInfo.id, n: supportedCount })
      : t('live2dProfileGeneric', { n: supportedCount })
    push(row(t('live2dProfile'), el('div', { class: 'note', style: 'margin:0', text: profileSummary })))
    push(row(t('live2dProfilePath'), textField(l2d.profilePath || '', value => save({ live2d: { profilePath: value.trim() } }), 'pet-profile.json'), t('live2dProfilePathNote')))
    // Dynamic switches declared by the active profile; hidden when the profile defines none.
    const toggles = Array.isArray(profileInfo?.toggles) ? profileInfo.toggles : []
    if (toggles.length > 0) {
      section('model', t('outfitSwitches'))
      const isEn = (cfg.language || 'zh') === 'en'
      const setToggle = async (toggleId, value) => {
        try {
          const result = await api('live2d', { action: 'set-toggle', profileId: profileInfo.id, id: toggleId, value })
          if (result && result.state) applyState(result.state)
        } catch (error) {
          panelNote = { kind: 'err', text: t('saveFailed', { e: error.message }) }
          renderPanel()
        }
      }
      for (const toggle of toggles) {
        const label = isEn ? (toggle.labelEn || toggle.label) : toggle.label
        const note = isEn ? (toggle.noteEn || toggle.note || '') : (toggle.note || '')
        const currentValue = resolveToggleValue(profileInfo, toggle, { profileState: info.profileState, legacyLive2d: l2d })
        if (toggle.type === 'enum' && Array.isArray(toggle.options)) {
          const btns = toggle.options.map(option => {
            const selected = currentValue === option.value
            const button = el('button', {
              type: 'button',
              class: selected ? 'primary' : '',
              text: isEn ? (option.labelEn || option.label) : option.label,
              onclick: () => { if (!selected) void setToggle(toggle.id, option.value) },
            })
            button.setAttribute('aria-pressed', String(selected))
            return button
          })
          push(row(label, el('div', { class: 'btns', style: 'margin:0' }, btns), note || undefined))
        } else {
          const box = checkbox(currentValue === true, value => { void setToggle(toggle.id, value) })
          box.checked = currentValue === true
          push(row(label, box, note || undefined))
        }
      }
    }

    // Physics
    const physics = cfg.physics || {}
    section('model', t('sPhysics'))
    push(row(t('physSway'), range(physics.swayAmount ?? 0, 0, 30, 0.5, value => save({ physics: { swayAmount: value } }))))
    push(row(t('physStiffness'), range(physics.swayStiffness ?? 100, 40, 260, 5, value => save({ physics: { swayStiffness: value } }))))
    push(row(t('physDamping'), range(physics.swayDamping ?? 9, 4, 30, 1, value => save({ physics: { swayDamping: value } }))))
    push(row(t('physBreath'), range(physics.breath ?? 3.9, 0, 6, 0.1, value => save({ physics: { breath: value } }))))
    push(row(t('physDrift'), range(physics.idleSway ?? 0.4, 0, 3, 0.1, value => save({ physics: { idleSway: value } }))))
    push(row(t('physGaze'), range(physics.gaze ?? 0.4, 0, 6, 0.1, value => save({ physics: { gaze: value } }))))
    push(row(t('physHeadFollow'), range(physics.headFollow ?? 4.4, 0, 6, 0.1, value => save({ physics: { headFollow: value } }))))
    push(row(t('physMouth'), range(physics.mouthAmp ?? 0.65, 0, 1, 0.05, value => save({ physics: { mouthAmp: value } }))))
    const windOn = physics.windEnabled === true
    const windBox = checkbox(windOn, value => save({ physics: { windEnabled: value } }))
    windBox.checked = windOn
    push(row(t('physWindEnabled'), windBox, t('physWindEnabledNote')))
    push(el('fieldset', { class: 'collapse-body', disabled: !windOn }, [
      row(t('physWindDirection'), select([
        { value: 'right', label: t('physWindRight') },
        { value: 'left', label: t('physWindLeft') },
      ], physics.windDirection === 'left' ? 'left' : 'right', value => save({ physics: { windDirection: value } }))),
      row(t('physWindStrength'), range(physics.windStrength ?? 0.35, 0, 1.5, 0.05, value => save({ physics: { windStrength: value } }))),
      row(t('physWindGust'), range(physics.windGust ?? 0.5, 0, 1, 0.05, value => save({ physics: { windGust: value } }))),
      row(t('physWindFrequency'), range(physics.windFrequency ?? 1, 0.2, 3, 0.1, value => save({ physics: { windFrequency: value } }))),
    ]))

    // Actions preview page
    section('actions', t('sActions'))
    if (!info.model) {
      push(el('div', { class: 'note', text: t('actionsNeedModel') }))
    } else {
      const actionButtons = []
      const isSelected = (kind, key) => selectedPreview && selectedPreview.kind === kind && selectedPreview.key === key
      const triggerPreview = (payload, key) => {
        selectedPreview = payload.kind === 'reset' ? null : { kind: payload.kind, key }
        for (const entry of actionButtons) {
          const active = isSelected(entry.kind, entry.key)
          entry.node.classList.toggle('active', active)
          entry.node.setAttribute('aria-pressed', String(active))
        }
        api('preview-action', payload).catch(() => {})
      }
      push(el('div', { class: 'action-head' }, [
        el('div', { class: 'note', style: 'margin:0', text: t('actionsNote') }),
        el('button', { type: 'button', text: t('actionsReset'), onclick: () => triggerPreview({ kind: 'reset' }, '') }),
      ]))
      const transitionBox = checkbox(l2d.motionTransition === true, value => save({ live2d: { motionTransition: value } }))
      transitionBox.checked = l2d.motionTransition === true
      push(row(t('motionTransition'), transitionBox, t('motionTransitionNote')))
      const motions = Array.isArray(info.motions) ? info.motions : []
      push(el('h3', { text: t('actionsMotions') }))
      if (motions.length === 0) {
        push(el('div', { class: 'note', text: t('actionsEmpty') }))
      } else {
        const motionGrid = el('div', { class: 'action-grid' })
        for (const motion of motions) {
          const active = isSelected('motion', motion.file)
          const btn = el('button', {
            type: 'button',
            class: active ? 'action-btn active' : 'action-btn',
            text: motion.name,
            title: motion.file,
            onclick: () => triggerPreview({ kind: 'motion', file: motion.file, isIdle: motion.isIdle === true }, motion.file),
          })
          btn.setAttribute('aria-pressed', String(active))
          actionButtons.push({ kind: 'motion', key: motion.file, node: btn })
          motionGrid.appendChild(btn)
        }
        push(motionGrid)
      }
      const actionMap = profileInfo?.actions && typeof profileInfo.actions === 'object' ? profileInfo.actions : {}
      const actionIds = Object.keys(actionMap)
      if (actionIds.length > 0) {
        const isEn = (cfg.language || 'zh') === 'en'
        const labels = isEn ? ACTION_LABELS_EN : ACTION_LABELS_ZH
        push(el('h3', { text: t('actionsPresets') }))
        const presetGrid = el('div', { class: 'action-grid' })
        for (const id of actionIds) {
          const active = isSelected('action', id)
          const btn = el('button', {
            type: 'button',
            class: active ? 'action-btn active' : 'action-btn',
            text: labels[id] || id,
            title: id,
            onclick: () => triggerPreview({ kind: 'action', id }, id),
          })
          btn.setAttribute('aria-pressed', String(active))
          actionButtons.push({ kind: 'action', key: id, node: btn })
          presetGrid.appendChild(btn)
        }
        push(presetGrid)
      }
    }

    // Speech input
    section('voice', t('sVoiceInput'))
    const voice = cfg.voice || {}
    const holdBox = checkbox(voice.enabled !== false, value => save({ voice: { enabled: value } }))
    holdBox.checked = voice.enabled !== false
    push(row(t('voiceEnabled'), holdBox))
    const cancelOnClickBox = checkbox(cancelOnClickEnabled(voice), value => save({ voice: { cancelOnClick: value } }))
    cancelOnClickBox.checked = cancelOnClickEnabled(voice)
    push(row(t('voiceCancelOnClick'), cancelOnClickBox, t('voiceCancelOnClickNote')))
    const chosenTarget = voice.target || ''
    const webSelectionTarget = '@web-selected'
    const targetId = `setting-${++idCounter}`
    const targetSelect = el('select', {
      id: targetId, 'aria-describedby': `${targetId}-hint`,
      onchange: event => save({ voice: { target: event.target.value } }),
    })
    const targetOption = (value, label) => el('option', { value, text: label })
    const showTargets = (sessions = [], loaded = false) => {
      const options = [targetOption('', t('voiceTargetAuto')), targetOption(webSelectionTarget, t('voiceTargetWeb'))]
      for (const session of sessions) {
        const name = session.label || session.id
        options.push(targetOption(session.id, session.active ? `● ${name}` : name))
      }
      // Preserve a saved fixed target if its label is not available or the session has closed.
      if (chosenTarget && !options.some(option => option.value === chosenTarget)) {
        options.push(targetOption(chosenTarget, loaded ? t('voiceTargetMissing') : chosenTarget))
      }
      targetSelect.replaceChildren(...options)
      targetSelect.value = chosenTarget
    }
    showTargets()
    targetSelect.disabled = true
    push(el('div', { class: 'row' }, [el('label', { for: targetId, text: t('voiceTarget') }), targetSelect]))
    push(el('p', { id: `${targetId}-hint`, class: 'note', text: t('voiceTargetNote') }))
    // "思考中...." appearance, folded away until asked for. The group header carries the
    // on/off switch so toggling never needs expanding; expanding is only about looks.
    // Sliders save on release, which re-renders the panel — `thinkingSettingsOpen`
    // (declared with the tabs) keeps the group open across that rebuild.
    const thinkingCfg = voice.thinking || {}
    const thinkingBodyId = 'thinking-settings-body'
    const thinkingToggle = el('button', {
      type: 'button', class: 'collapse-toggle',
      'aria-expanded': thinkingSettingsOpen ? 'true' : 'false', 'aria-controls': thinkingBodyId,
      text: t('thinkingSettings'),
    })
    const thinkingBox = checkbox(voice.showThinking !== false, value => save({ voice: { showThinking: value } }))
    thinkingBox.checked = voice.showThinking !== false
    thinkingBox.setAttribute('aria-label', t('voiceShowThinking'))
    thinkingBox.title = t('voiceShowThinking')
    const thinkingRows = [
      el('p', { class: 'note', text: t('voiceShowThinkingNote') }),
      row(t('thinkingText'), textField(thinkingCfg.text, value => save({ voice: { thinking: { text: value } } }), t('thinking')), t('thinkingTextNote')),
      row(t('permissionText'), textField(thinkingCfg.permissionText, value => save({ voice: { thinking: { permissionText: value } } }), t('permission')), t('permissionTextNote')),
      row(t('bubbleAnchor'), range(thinkingCfg.anchor ?? 0.42, -0.5, 1.5, 0.01, value => save({ voice: { thinking: { anchor: value } } })), t('bubbleAnchorNote')),
      row(t('bubbleOffsetX'), range(thinkingCfg.offsetX ?? 0, -400, 400, 1, value => save({ voice: { thinking: { offsetX: value } } }))),
      row(t('thinkingOffsetY'), range(thinkingCfg.offsetY ?? 0, -400, 400, 1, value => save({ voice: { thinking: { offsetY: value } } }))),
      row(t('thinkingFontSize'), range(thinkingCfg.fontSize ?? 0, 0, 64, 0.5, value => save({ voice: { thinking: { fontSize: value } } })), t('thinkingFontSizeNote')),
      row(t('bubbleFont'), select(fonts, thinkingCfg.fontFamily || '', value => save({ voice: { thinking: { fontFamily: value } } }))),
      row(t('bubbleColor'), textField(thinkingCfg.color, value => save({ voice: { thinking: { color: value } } }), '#1c2333')),
      row(t('thinkingOutline'), range(thinkingCfg.outlineWidth ?? 3, 0, 12, 0.5, value => save({ voice: { thinking: { outlineWidth: value } } })), t('thinkingOutlineNote')),
      row(t('thinkingOutlineColor'), textField(thinkingCfg.outlineColor, value => save({ voice: { thinking: { outlineColor: value } } }), '#ffffff'), t('thinkingOutlineColorNote')),
    ]
    const thinkingBody = el('fieldset', {
      id: thinkingBodyId, class: thinkingSettingsOpen ? 'collapse-body' : 'collapse-body hidden',
      disabled: voice.showThinking === false,
    }, thinkingRows)
    thinkingToggle.addEventListener('click', () => {
      thinkingSettingsOpen = !thinkingSettingsOpen
      thinkingToggle.setAttribute('aria-expanded', String(thinkingSettingsOpen))
      thinkingBody.classList.toggle('hidden', !thinkingSettingsOpen)
    })
    push(el('div', { class: 'row collapse-head' }, [thinkingToggle, thinkingBox]))
    push(thinkingBody)
    api('sessions', {}).then(result => {
      if (!panelOpen || !targetSelect.isConnected) return
      if (Array.isArray(result?.sessions)) showTargets(result.sessions, true)
      targetSelect.disabled = false
    }).catch(() => { targetSelect.disabled = false })
    // Which microphone is recorded. Empty means whatever Windows calls default, which on some
    // machines is a loopback device and records the game instead of the player.
    const deviceSelect = el('select', { onchange: event => {
      micMeter.stop()
      levelButton.disabled = true
      void save({ voice: { deviceId: event.target.value } }).finally(() => { levelButton.disabled = false })
    } })
    const deviceOption = (value, label, selected) => {
      const node = el('option', { value, text: label })
      if (selected) node.selected = true
      return node
    }
    const chosenDevice = String(voice.deviceId || '')
    deviceSelect.appendChild(deviceOption('', t('voiceDeviceAuto'), !chosenDevice))
    if (chosenDevice) deviceSelect.appendChild(deviceOption(chosenDevice, t('voiceDeviceMissing'), true))
    deviceSelect.disabled = true
    push(row(t('voiceDevice'), deviceSelect, t('voiceDeviceNote')))
    const deviceStatus = el('div', { class: 'note', text: t('voiceDeviceHidden'), hidden: true })
    push(deviceStatus)
    const levelId = `setting-${++idCounter}`
    const levelBar = el('meter', { id: levelId, min: 0, max: 1, value: 0 })
    const levelStatus = el('div', { role: 'status', class: 'mic-level-status', text: t('micIdle') })
    const levelButton = el('button', { type: 'button', text: t('micTest'), disabled: true })
    let lastMeterStatus = 'idle'
    micMeter = createMicMeter({
      open: () => navigator.mediaDevices.getUserMedia(audioConstraints({ autoGainControl: true })),
      createContext: () => new (window.AudioContext || window.webkitAudioContext)(),
      requestFrame: fn => requestAnimationFrame(fn), cancelFrame: id => cancelAnimationFrame(id),
      update(status, value) {
        levelBar.value = value
        if (status === lastMeterStatus) return
        lastMeterStatus = status
        levelButton.textContent = t(status === 'starting' || status === 'running' ? 'micStop' : 'micTest')
        levelStatus.textContent = t({ idle: 'micIdle', starting: 'micStarting', running: 'micRunning', error: 'micError' }[status])
        if (status === 'running') void refreshDevices()
      },
    })
    const panelMeter = micMeter
    levelButton.addEventListener('click', () => {
      if (panelMeter.active) panelMeter.stop()
      else void panelMeter.start()
    })
    push(el('div', { class: 'mic-level' }, [
      el('label', { for: levelId, text: t('micLevel') }), levelBar,
      el('div', { class: 'btns' }, [levelButton]), levelStatus,
    ]))
    async function refreshDevices() {
      const devices = await audioInputs()
      if (!panelOpen || !deviceSelect.isConnected) return
      const options = [deviceOption('', t('voiceDeviceAuto'), !chosenDevice)]
      devices.forEach((device, index) => {
        const name = device.label || `${t('voiceDeviceN')} ${index + 1}`
        options.push(deviceOption(device.deviceId, name, device.deviceId === chosenDevice))
      })
      if (chosenDevice && !options.some(option => option.value === chosenDevice)) options.push(deviceOption(chosenDevice, t('voiceDeviceMissing'), true))
      deviceSelect.replaceChildren(...options)
      deviceSelect.disabled = false
      levelButton.disabled = false
      // Chromium hides device labels until the origin has been allowed to use the microphone once.
      deviceStatus.hidden = !(devices.length && devices.every(device => !device.label))
    }
    void refreshDevices()
    // Where a transcript comes from: the Host's own speech service, or your own endpoint.
    const asrSelect = el('select', { onchange: event => save({ voice: { asrMode: event.target.value } }) })
    for (const [value, label] of [['dsh', t('asrDsh')], ['deepseek', t('asrDeepseek')], ['qwen', t('asrQwen')], ['qwen-realtime', t('asrQwenRealtime')], ['http', t('asrHttp')]]) {
      const option = el('option', { value, text: label })
      if ((voice.asrMode || 'dsh') === value) option.selected = true
      asrSelect.appendChild(option)
    }
    push(row(t('asrMode'), asrSelect))
    // The recognition key itself never goes into settings.json: it is saved in the DSH credential
    // store (shared by the HTTP and Qwen modes), and a named env var takes priority in HTTP mode.
    const pushAsrKeyField = () => {
      const asrKeyInput = el('input', { type: 'password', placeholder: 'sk-…', autocomplete: 'off' })
      const asrKeyStatus = el('div', { class: 'note', text: '' })
      const presentAsr = result => {
        if (!result) { asrKeyStatus.textContent = t('asrKeyStatusUnknown'); return }
        asrKeyStatus.textContent = result.configured
          ? t('asrKeySaved')
          : (result.writable === false ? t('asrKeyReadOnly') : t('asrKeyMissing'))
      }
      const callAsr = async payload => {
        try { presentAsr(await api('asr-credential', payload)) } catch { presentAsr(null) }
      }
      const saveAsrKey = el('button', { type: 'button', text: t('asrKeySave'), onclick: () => {
        const secret = asrKeyInput.value.trim()
        if (!secret) return
        asrKeyInput.value = ''
        void callAsr({ action: 'set', secret })
      } })
      const clearAsrKey = el('button', { type: 'button', text: t('asrKeyClear'), onclick: () => void callAsr({ action: 'remove' }) })
      push(el('div', { class: 'field' }, [
        el('label', { text: t('asrKey') }),
        el('div', { class: 'inline' }, [asrKeyInput, saveAsrKey, clearAsrKey]),
      ]))
      push(asrKeyStatus)
      void callAsr({ action: 'status' })
    }
    if (voice.asrMode === 'deepseek') {
      // The built-in preset needs no fields of its own: the endpoint is fixed and the key comes from
      // DSH's DEEPSEEK_API_KEY reference at recognition time. The panel only reports whether that
      // reference currently resolves — the value itself never reaches the page.
      push(el('div', { class: 'note', text: t('asrDeepseekNote') }))
      const asrDeepseekStatus = el('div', { class: 'note', text: '' })
      push(asrDeepseekStatus)
      void api('asr-deepseek-status', {}).then(result => {
        asrDeepseekStatus.textContent = result?.configured ? t('asrDeepseekFound') : t('asrDeepseekMissing')
      }).catch(() => { asrDeepseekStatus.textContent = t('asrDeepseekMissing') })
    }
    if (voice.asrMode === 'qwen') {
      // The built-in Qwen preset fixes the gateway address; only the model name and the key are
      // panel settings here. The key field is the same credential record the HTTP mode uses.
      push(el('div', { class: 'note', text: t('asrQwenNote') }))
      push(row(t('asrModel'), textField(voice.qwenAsrModel, value => save({ voice: { qwenAsrModel: value } }), 'qwen3-asr-flash')))
      pushAsrKeyField()
    }
    if (voice.asrMode === 'qwen-realtime') {
      push(el('div', { class: 'note', text: t('asrQwenRealtimeNote') }))
      pushAsrKeyField()
    }
    if (voice.asrMode === 'http') {
      const asrUrlName = el('label', { text: t('asrUrl') })
      const asrUrlInput = textField(voice.asrUrl, value => save({ voice: { asrUrl: value } }), 'https://host/v1/audio/transcriptions')
      const asrUrlHelp = describeSetting(asrUrlName, asrUrlInput, t('asrNote'))
      push(el('div', { class: 'field' }, [asrUrlName, asrUrlInput, asrUrlHelp]))
      push(row(t('asrModel'), textField(voice.asrModel, value => save({ voice: { asrModel: value } }), t('asrModelHint'))))
      push(row(t('asrKeyEnv'), textField(voice.asrApiKeyEnv, value => save({ voice: { asrApiKeyEnv: value } }), 'OPENAI_API_KEY')))
      pushAsrKeyField()
    }
    const manualSendBox = checkbox(voice.manualSend === true, value => save({ voice: { manualSend: value } }))
    manualSendBox.checked = voice.manualSend === true
    push(row(t('voiceManualSend'), manualSendBox, t('voiceManualSendNote')))
    const allowWhileTalkingBox = checkbox(voice.allowWhileTalking !== false, value => save({ voice: { allowWhileTalking: value } }))
    allowWhileTalkingBox.checked = voice.allowWhileTalking !== false
    push(row(t('voiceAllowWhileTalking'), allowWhileTalkingBox, t('voiceAllowWhileTalkingNote')))
    const muteWhileInputBox = checkbox(voice.muteWhileInput !== false, value => save({ voice: { muteWhileInput: value } }))
    muteWhileInputBox.checked = voice.muteWhileInput !== false
    push(row(t('voiceMuteWhileInput'), muteWhileInputBox, t('voiceMuteWhileInputNote')))
    const wakeBox = checkbox(voice.wakeEnabled === true, value => save({ voice: { wakeEnabled: value } }))
    wakeBox.checked = voice.wakeEnabled === true
    push(row(t('voiceWakeEnabled'), wakeBox))
    push(row(t('voiceWake'), textField(voice.wakePhrase || '', value => save({ voice: { wakePhrase: value } }), '大肥鱼'), t('voiceWakeNote')))
    const pinyinBox = checkbox(voice.wakePinyin === true, value => save({ voice: { wakePinyin: value } }))
    pinyinBox.checked = voice.wakePinyin === true
    push(row(t('voiceWakePinyin'), pinyinBox, t('voiceWakePinyinNote')))
    const standaloneBox = checkbox(voice.wakeStandalone === true, value => save({ voice: { wakeStandalone: value } }))
    standaloneBox.checked = voice.wakeStandalone === true
    push(row(t('voiceWakeStandalone'), standaloneBox, t('voiceWakeStandaloneNote')))
    // Only the wake word uses this wait: a held press ends when the finger lifts.
    push(row(t('voiceWakeIdle'), range(voice.wakeIdleMs ?? 3000, 1000, 15000, 250, value => save({ voice: { wakeIdleMs: value } })), t('voiceWakeIdleNote')))
    push(row(t('voiceCue'), textField(voice.cue ?? '我在听，你说吧', value => save({ voice: { cue: value } }), '我在听，你说吧')))
    // What the last transcript actually did. The two delivery paths behave differently in the chat
    // window, so this line is the quickest way to tell which one ran.
    const voiceLogs = Array.isArray(state.status && state.status.logs) ? state.status.logs : []
    const lastSend = [...voiceLogs].reverse().find(line => /voice: (sent|prompt)/.test(line))
    push(el('div', { class: 'note', text: lastSend ? `${t('voiceLastSend')} ${lastSend.replace(/^\S+\s+\w+\s+/, '')}` : t('voiceLastSendNone') }))

    // Interface
    section('api', t('sApi'))
    push(el('div', { class: 'note', text: t('apiNote') }))
    const sayInput = el('input', { type: 'text', dataset: { role: 'say' }, placeholder: t('saySomething') })
    sayInput.addEventListener('keydown', event => {
      if (event.key !== 'Enter' || !sayInput.value.trim()) return
      api('say', { text: sayInput.value.trim(), interrupt: true }).catch(() => {})
      sayInput.value = ''
    })
    push(el('div', { class: 'field' }, [sayInput]))

    const foot = el('div', { id: 'panel-foot' }, [
      el('button', { type: 'button', text: t('resetPosition'), onclick: () => api('reset-position', {}).catch(() => {}) }),
      el('button', { type: 'button', text: t('hide'), onclick: () => { togglePanel(false); sendHost({ t: 'hide' }); api('hidden', {}).catch(() => {}) } }),
      el('button', { type: 'button', class: 'primary', text: t('apply'), onclick: () => togglePanel(false) }),
    ])

    // One tab per category; only the selected panel is on screen.
    const tabs = el('div', { id: 'panel-tabs', role: 'tablist' })
    for (const key of order) {
      const button = el('button', { type: 'button', role: 'tab', dataset: { tab: key }, text: t(tabTitles[key] || key) })
      button.addEventListener('click', () => { selectTab(key); body.scrollTop = 0 })
      tabs.appendChild(button)
    }
    function selectTab(key) {
      if (key !== 'voice' && panelMeter.active) panelMeter.stop()
      panelTab = key
      for (const [name, panel] of panels) panel.hidden = name !== key
      for (const button of tabs.children) button.setAttribute('aria-selected', String(button.dataset.tab === key))
    }
    selectTab(panels.has(panelTab) ? panelTab : (order[0] || 'look'))

    const scrollTop = els.panel.querySelector('#panel-body')?.scrollTop ?? 0
    els.panel.replaceChildren(...(settingsWindow ? [tabs, body, foot] : [header, tabs, body, foot]))
    body.scrollTop = scrollTop
  }

  // ---- boot ---------------------------------------------------------------

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value))
  }

  // Eyes follow the pointer a little.
  document.addEventListener('pointermove', event => {
    const rect = els.wrap.getBoundingClientRect()
    const nx = clamp((event.clientX - (rect.left + rect.width / 2)) / (rect.width || 1), -1, 1)
    const ny = clamp((event.clientY - (rect.top + rect.height / 2)) / (rect.height || 1), -1, 1)
    els.sprite.style.setProperty('--look-x', nx.toFixed(3))
    els.sprite.style.setProperty('--look-y', ny.toFixed(3))
  })

  if (settingsWindow) {
    document.getElementById('stage').classList.add('hidden')
  } else if (historyWindow) {
    // The stage stays: #history is this window's whole content (see .history-view in the
    // CSS). No sprite or hello — the host relays the entries from the pet page, so ask for
    // the current list now, and again on focus in case the pet page was not up the first time.
    els.history.classList.remove('hidden')
    renderHistory(historyViewEntries)
    sendHost({ t: 'history-request' })
    window.addEventListener('focus', () => sendHost({ t: 'history-request' }))
  } else {
    mountSprite()
    sendHost({ t: 'contextmenu', v: false })
    if (bridge) sendHost({ t: 'mute-audio', v: false })
    window.addEventListener('beforeunload', () => { if (bridge) sendHost({ t: 'mute-audio', v: false }) })
    api('hello', {
      view: overlayWindow ? 'overlay' : 'pet',
      userAgent: navigator.userAgent,
      webgl: !!document.createElement('canvas').getContext('webgl'),
      viewport: `${window.innerWidth}x${window.innerHeight}@${window.devicePixelRatio}`,
    }).catch(() => {})
  }
  api('state').then(next => { applyState(next); layoutPet(); reportHostInfo() }).catch(error => report('error', `state: ${error.message}`))
  connectEvents()
})()
