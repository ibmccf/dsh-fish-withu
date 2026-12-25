# 外部调用语言 / Script language

给"别的程序让这只桌宠说话与做动作"用的一页说明。这里只写**已经实现并验证过**的语法和配置；
语气（`emotion`）和动作（`action`）已经**彻底分开**，模型专属参数与片段全部由可插拔的旁车 Profile 文件管理。

---

## 一、谁能调用

| 入口 | 签名 | 语气 `emotion` | 动作 `action` |
|---|---|---|---|
| Agent 工具 | `pet_say({ text, interrupt?, emotion?, action? })` | 支持（仅 TTS） | 支持（仅 Live2D，消息级） |
| 进程内服务 | `ctx.get('fishWithU')?.say(text, { interrupt?, emotion?, action? })` | 支持（仅 TTS） | 支持（仅 Live2D，消息级） |
| 斜杠命令 | `/desktop-pet <文字>` | 不支持（用配置默认值） | 用正文内的 `〔词〕` 触发 |
| 页面内部接口 | `POST /pet/api/say` / `POST /pet/api/tts`（loopback + 每次运行的 token） | 内部用 | 内部用 |

所有入口最终都走同一条管线：`plainText` 清掉 Markdown → 按标点切段 → 逐段进气泡、逐段送 TTS，整条消息共用消息级 `action`。

---

## 二、一句话由五部分组成

```
[语气参数 emotion] + [动作参数 action] + 正文 + (语气词) + <#停顿#>
```

### 1. 语气 `emotion`（只控制声音，不自动改脸）

```json
{ "text": "哼，又是你。", "emotion": "angry" }
```

可取值：`happy` `sad` `angry` `fearful` `disgusted` `surprised` `calm`。

- 只对 MiniMax 语音生效；`sapi` / `http` 模式会忽略它。
- 不传就使用设置里的 `tts.emotion`；那一项也为空时不发送 `emotion` 字段。
- **默认与动作完全分离**：设置 → 模型 → **「按语气自动联动表情」**（`live2d.autoActionFromEmotion`）默认**关闭**。
  - 关闭时：只传 `emotion` 不传 `action`，只会改变声音语气，不动模型表情。
  - 开启时：未传 `action` 会自动把 `emotion` 当作同名标准 `action` 触发；同时传了 `action` 时以 `action` 为准。
- 模型要选对：`emotion` 在 `speech-2.8-*` / `speech-2.6-*` / `speech-02-*` / `speech-01-*` 上可用；
  默认模型 `speech-2.8-turbo` 同时支持语气词与 `emotion`（可在设置里切换 `speech-2.8-hd`）。
- 逐句覆盖：多段文本拆成多个气泡时，每一段 TTS 请求都带同一个 `emotion`。

### 2. 动作 `action`（只控制 Live2D，消息级保持）

```json
{ "text": "哼，才、才不是特意等你的！", "emotion": "angry", "action": "shy" }
```

- `action` 作用于**整条消息**（而非每个分段）：长文本拆成多个气泡时，动作在第一段开始时启动一次，保持到整条消息播完再平滑收回/播收尾片段。
- 即使关闭 TTS 或使用 `sapi` 语音，`action` 依然照常生效。
- 两者正交，可以自由组合出反差感（例如 `emotion: "angry"` + `action: "shy"`、`emotion: "calm"` + `action: "idea"`）。

#### 15 个标准动作词

外部接口统一使用英文 ID；正文 `〔...〕` 中英文 ID 和别名均可识别：

**基础情绪（8 个）**

| ID | 常用中文别名 | 默认退化（Profile 未配置时） |
|---|---|---|
| `neutral` | 平静 / 默认 / 恢复 / 收起 / `normal` / `calm` | —（回到待机） |
| `happy` | 高兴 / 开心 / 微笑 / 笑 | —（内置 `ParamMouthForm: 1`） |
| `sad` | 沮丧 / 难过 / 伤心 / 落泪 / 流泪 | —（内置 `ParamMouthForm: -1`） |
| `angry` | 生气 / 愤怒 / 黑脸 | —（内置 `ParamBrowLY/RY: -0.6`） |
| `surprised` | 震惊 / 惊讶 / 惊呆 | —（内置 `ParamMouthOpenY: 0.7`） |
| `fearful` | 害怕 / 恐惧 / 冷汗 | → `surprised` |
| `disgusted` | 嫌弃 / 无语 / 厌恶 | → `angry` |
| `shy` | 害羞 / 脸红 | → `happy` |

**互动反应（7 个）**

| ID | 常用中文别名 | 默认退化（Profile 未配置时） |
|---|---|---|
| `idea` | 灵光一现 / 灵机一动 / 想到 / 竖食指 | → `happy` |
| `proud` | 得意 / 骄傲 / 自豪 | → `happy` |
| `grievance` | 委屈 / 瘪嘴 | → `sad` |
| `thinking` | 困惑 / 思考 / 加载 / 疑惑 | → `neutral` |
| `love` | 心动 / 喜欢 / 爱心眼 / 爱 | → `happy` |
| `greet` | 打招呼 / 挥手 / 举手 / 你好 | → `happy` |
| `sleepy` | 困倦 / 犯困 / 困 / 哈欠 / 睡觉 | → `neutral`（内置 `ParamEyeLOpen/ROpen: 0.35`） |

解析顺序（**4 级兜底，永不报错**）：
1. 当前模型 Profile 的 `actions[id]` 精确匹配；
2. 沿显式 `fallback` 或上表默认退化链查找（自动防环）；
3. 若 `builtinFallback !== false`，尝试写标准 Cubism 参数（先经 `hasParameter()` 探测，模型没有就跳过）；
4. 仍无命中则静默跳过，不影响气泡与语音。

### 3. 语气词 `(…)`

写在句子里，和 MiniMax Studio 的「() 语气词」按钮是同一套东西，**接口只认英文标签**，中文名由插件在发送前自动翻译：

| 中文写法 | 实际发送 | 效果 |
|---|---|---|
| `(笑声)` `(大笑)` | `(laughs)` | 笑 |
| `(轻笑)` | `(chuckle)` | 轻笑 |
| `(咳嗽)` / `(清嗓子)` | `(coughs)` / `(clear-throat)` | 咳嗽 / 清嗓 |
| `(呻吟)` / `(叹气)` | `(groans)` / `(sighs)` | 呻吟 / 叹气 |
| `(呼吸)` `(正常换气)` `(换气)` | `(breath)` | 呼吸 |
| `(喘气)` / `(喘息)` / `(吸气)` / `(呼气)` | `(pant)` / `(gasps)` / `(inhale)` / `(exhale)` | 呼吸类 |
| `(喷嚏)` `(打喷嚏)` | `(sneezes)` | 打喷嚏 |
| `(哼)` / `(嗅)` / `(打嗝)` / `(咂嘴)` / `(哼歌)` | `(snorts)` / `(sniffs)` / `(burps)` / `(lip-smacking)` / `(humming)` | 其它 |

- **只有 `speech-2.8-hd` / `speech-2.8-turbo` 支持语气词**；其他模型上插件会自动删掉标签。
- 不在列表里的括号内容原样保留（如拼音注音 `(chu3li3)`）。
- 气泡里不显示语气词标签；若整段只剩标签会跳过该段。

### 4. 停顿 `<#秒数#>`

```text
等等嘛<#0.5#>我马上就来。
```

- 秒数范围 `0.01–99.99`，最多两位小数；常用 `0.25` / `0.5` / `1.0` / `1.5`。
- 必须夹在两段可发音文字之间，不能连着写两条；插件会自动把紧随标点的停顿并回前一句、去掉首尾落单停顿。
- 只在 TTS 里生效，不影响气泡逐字上屏节奏。

### 5. 正文

- Markdown 会先被 `plainText` 清成纯文本。
- 两个空行一定断开成两个气泡。

---

## 三、分段规则

1. 先按 `。 ！ ？ ；` 和换行切句，短句合并；单段上限 `bubbleMaxChars`（默认 28 字）。
2. 超长句子再按 `， 、 ： … —` 找切点，找不到就按长度硬切。
3. 切点落在 `(…)`、`<#…#>` 或 `〔…〕` 里面时会退到标记之前，避免截断标记。
4. 建议一句一个语气词、一处停顿，避免气泡过于拥挤。

---

## 四、示例

```jsonc
// 语气与动作分离：生气语气 + 害羞表情
{ "text": "哼！(喷嚏)才、才不是特意等你的。<#0.4#>再戳我就把气泡糊你一脸。", "emotion": "angry", "action": "shy" }

// 整句保持「灵光一现」（多段气泡只抬一次手，整条消息播完才放下）
{ "text": "等等，关于那个问题我突然想到了一个好办法，马上就能把它做出来！", "emotion": "happy", "action": "idea" }

// 正文内句中瞬时动作（可与消息级 action 叠加）
{ "text": "先平静地说一句。〔震惊:2〕哇！〔灵光一现〕我想起来了！", "emotion": "calm" }

// 从另一个插件调用
await ctx.get('fishWithU')?.say('我先去睡啦，明天见。', { emotion: 'calm', action: 'sleepy' })
```

---

## 五、句内身体语法 `〔词〕`

写在正文里的方括号指令：**气泡不显示、语音不朗读**，在逐字上屏走到该位置时触发，专门负责句中某个瞬间的表情/动作变化。

| 写法 | 含义 |
|---|---|
| `〔震惊〕` / `〔surprised〕` | 触发对应标准动作（时长取 Profile 的 `hold`，未设则默认 3.2 秒） |
| `〔灵光一现:5〕` | 显式指定保持秒数（0.2–60），优先级高于 Profile 的 `hold` |
| `〔害羞 灵光一现〕` | 同一个括号内写多个，空格、逗号或顿号分隔 |
| `〔-害羞〕` | 立刻收掉句内层中该动作对应的参数、表情或片段 |
| `〔恢复〕` / `〔收起〕` / `〔neutral〕` | 清空句内瞬时层，回落到消息级 `action` 或待机 |
| `〔ParamId=1〕` | 调试逃生口：直接写指定参数（先经 `hasParameter()` 探测） |

### 4 层合成顺序（每帧从低到高）

```text
0. 待机动画 / 物理 / 眨眼 / 视线
1. 消息级底色层（say 的 action，整条消息期间保持）
2. 句内瞬时层（正文 〔词〕，到期后自动回落到层 1）
3. 持续开关层（Profile 定义的 toggles，最外层保护，不会被动作误切掉）
```

- 同槽位（`slot`，如 `"hand"`）的新动作触发时，会先取消旧计时器并补播旧的 `closing` 片段，再播新的 `opening`。
- 句内瞬时层切换了 `.exp3.json` 表情时，到期后会自动恢复消息级底色层的表情；消息结束或被打断时清空并安全收回所有打开的手部片段。

---

## 六、为任意模型编写旁车 Profile（`*.pet.json` / `pet-profile.json`）

不修改原始 `*.model3.json`，通过独立 JSON 文件为模型声明动作目录、标准动作映射、聆听姿态、动态开关与物理通道。

### 查找优先级

1. 设置 → 模型 → **「配置文件路径（可选）」**（`live2d.profilePath`，支持文件或包含 `*.pet.json` / `pet-profile.json` 的目录）
2. 模型同目录下的 **`<模型名>.pet.json`** 或 **`pet-profile.json`**
3. 插件数据目录 `%USERPROFILE%\.dsh\desktop-pet\live2d\profiles\`（按文件名或 `match.modelNames` / `id` 匹配）
4. 内置配置目录 `assets/profiles/`（已自带 [dafeiyu.pet.json](../assets/profiles/dafeiyu.pet.json)）
5. **通用兜底**：找不到 Profile 时直接使用 `model3.json` 自带的 `Motions` / `Expressions` 和标准 `Param*` 参数，且设置面板自动隐藏「模型开关」区块。

修改 Profile 文件后，文件 `mtime` 会进入模型 URL 与服务端 `sceneCache` 的 key，刷新状态即可热重载生效。

### 精简示例（以 `.exp3.json` / `.motion3.json` 为主的普通模型）

```jsonc
{
  "version": 1,
  "id": "my-model",
  "name": "我的角色",
  "match": { "modelNames": ["my-model"] },
  "motions": {
    "dir": "motions",
    "idle": ["idle.motion3.json"]
  },
  "actions": {
    "happy": { "expression": "exp/happy.exp3.json" },
    "sad": { "expression": "exp/sad.exp3.json" },
    "idea": { "expression": "exp/idea.exp3.json", "motion": "motions/nod.motion3.json", "hold": 2.5 },
    "shy": { "fallback": "happy" }
  },
  "toggles": [
    { "id": "glasses", "label": "眼镜", "labelEn": "Glasses", "type": "boolean", "default": false, "on": { "ParamGlasses": 1 }, "off": { "ParamGlasses": 0 } }
  ]
}
```

### 字段速查

| 字段 | 说明 |
|---|---|
| `motions` | `dir`（相对模型目录，防越界）、`idle`（待机文件名列表）、`tap.reactions`（开合片段对合成规则：`id` / `opening` / `closing` / `hold` / `accents`） |
| `actions` | 键为 15 个标准动作 ID（或别名）；每项可组合 `params`、`expression`（`.exp3.json`）、`motion`（`.motion3.json`）、`clips`（`[opening, closing]`），以及 `slot`、`hold`（秒）、`fallback` |
| `poses.listening` | 按住说话时的姿态：`params`、`leanParam`、`leanSign` |
| `toggles` | 设置面板动态渲染的模型开关（支持 `boolean` 和 `enum`），开关状态按 `profileId` 隔离持久化在 `live2d\profile-state.json` |
| `physics` | `dragRoll`、`dragLean`、`idleSway`、`gaze`、`mouth`、`breath` 通道映射（默认用标准 `Param*`） |
| `layout` / `reset` / `builtinFallback` | 默认 `scale`/`offsetY`、`reset.restorePartOpacities`（默认 `true`）、是否允许标准参数兜底（默认 `true`） |

完整的大肥鱼参数与开合片段对示例可直接参考 [assets/profiles/dafeiyu.pet.json](../assets/profiles/dafeiyu.pet.json)。

---

## 七、排错

| 症状 | 可能原因 |
|---|---|
| 有气泡、没声音 | TTS 请求失败（看插件日志 `tts: …`），或该音色不支持当前模型 |
| 传了 `emotion` 却没表情变化 | 正常行为：「按语气自动联动表情」默认关闭；想联动请打开开关，或显式传 `action` |
| 传了 `action` 模型没反应 | 检查该模型的 Profile 是否配置了对应标准词；无 Profile 且模型缺少标准 `Param*` 通道时会静默跳过 |
| 换模型后仍显示旧的服装开关 | 确认新模型没有误匹配到旧 Profile，或在设置 → 模型 → **「动作配置」**查看当前加载的是哪个 Profile |
| 修改 `pet-profile.json` 没生效 | 检查 JSON 语法是否合法、文件是否放对目录或填写了 `配置文件路径` |
| 语气词被念出来 / 没效果 | 模型不是 `speech-2.8-*`（插件会删标签）；或中文语气词拼写不在上表 |
| 停顿没生效 | 停顿写在气泡首尾或连着两条——插件只在气泡内部保留停顿 |
