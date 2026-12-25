# 鱼你一起 · dsh-fish-withu

一只住在 DeepSeek Harness 窗口之外的桌面宠物：透明、置顶、可拖拽，会用气泡说话，也能听你按住说话。
默认是内置的蓝色小鱼；准备好 Live2D 的 Cubism Core 和模型后，可以换成你自己的角色。

> 仅支持 **Windows x64**。需要 .NET Framework 4.8、Microsoft Edge WebView2 Runtime，以及首次启动时
> 用来编译原生宿主的 .NET Framework 4.x 开发工具（`csc.exe`）。

**目录**：[功能](#功能) · [安装](#安装) · [用法](#用法) · [OBS](#在-obs-里叠加) · [语音](#语音输入与声音) · [其他插件](#给其他插件用) · [Live2D](#live2d-与素材) · [隐私](#数据与隐私) · [开发](#开发) · [许可](#许可与署名)

## 功能

- **气泡说话**：`/desktop-pet 你好`、`pet_say` 工具，或让模型自己调用。长文本按标点分段、排队播放；
  气泡窗独立于宠物窗口，她贴到屏幕边缘也不会被裁。
- **按住说话**：按住她约 0.4 秒进入倾听，松手后把录音交给语音识别，识别文本发送到选定的会话。
  录音或识别中点击她即可取消本次输入、丢弃录音不发送，触屏时按住录音再点一下（第二根手指）同样取消。
  静音或只有点击声的片段不会上传，只识别出「嗯」「啊」之类语气词的结果也不会发送。
- **思考中指示**：语音目的会话正在执行任务时，模型前方会显示波浪跳动的「思考中....」；
  会话等待权限申请时换成「!!申请权限!!」。文字、位置、字体、颜色等可在设置里修改，
  没有可发送的语音目的地时不显示。
- **唤醒词（实验性）**：设置里打开「常听唤醒词」后（默认关闭，关着时不开麦）可以用一句话叫醒她。
  支持按拼音匹配（不区分声调）与「仅单独说唤醒词时唤醒」；唤醒后先回一句再继续听，
  3 秒内没有可发送的内容就安静退出。
- **声音**：离线 Windows 系统语音，或 OpenAI 兼容 / MiniMax 的 HTTP 语音；嘴型跟随响度。
  MiniMax 支持逐句情绪、语气词与停顿，也能边合成边播、调整 HD 声音效果，详见[下文](#语音输入与声音)。
- **Live2D（可选）**：自带 MIT 渲染器；模型与 Cubism Core 按 Live2D 条款自行准备，默认不加载模型
  （模型与运行时路径为空），回落到内置小鱼。动作、表情、姿态、物理通道和模型开关均已改为**可插拔旁车 Profile**
  （`*.pet.json` / `pet-profile.json`）驱动：换其他模型时若无专属配置，会自动隐藏「模型开关」并回退到通用标准参数；
  设置 → 模型里有「按语气自动联动表情」（默认关）和「配置文件路径（可选）」。
  设置 → 模型里的「动态分辨率」（默认开）会让画布缓冲按显示大小分档缩放：
  缩小后延迟约 0.6 秒生效，放大立即恢复，纹理使用 mipmap 三线性过滤减少缩小时的闪烁。
- **语义动作与句内语法**：`pet_say` / `fishWithU.say()` 支持把语气（`emotion`）和动作（`action`，15 个标准词，消息级保持）分开传入；
  台词里也可以写 `〔震惊〕`、`〔灵光一现:5〕`、`〔恢复〕` 做句中瞬时动作，气泡和语音里都不出现。
  词表、兜底规则与 Profile 写法见 [docs/SCRIPT.md](docs/SCRIPT.md)。
- **桌面手感**：始终置顶、拖动、点击回弹和「啵」声、鼠标穿透、触控轮廓裁切、位置记忆。

## 安装

1. 确认 Windows x64、.NET Framework 4.8、Microsoft Edge WebView2 Runtime 已就绪；首次启动需要
   `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（.NET Framework 4.x Developer Pack 自带）。
2. 获取仓库：`git clone https://github.com/ibmccf/dsh-fish-withu.git`。
3. 在 DSH 里打开 **插件 → 添加插件**，选择该目录（含 `package.json`），或把它写进 profile 的 patch 层：

   ```yaml
   - insert:
       - id: fish-withu
         name: dsh-fish-withu
         config: {}
   ```

首次启动时，插件用 `csc.exe` 把 `helper/PetHost.cs` 编译成宿主程序，随后打开透明置顶窗口。

## 用法

| 操作 | 说明 |
|---|---|
| 左键拖动 | 移动她；轻点触发动作、回弹和音效 |
| 右键 | 菜单：跳过本次对话、气泡历史记录、设置、隐藏、重启桌宠、退出 |
| 按住她 | 进入倾听；松手后识别并发送。录音或识别中点击她可取消 |
| `/desktop-pet <文字>` | 让她说一句话 |
| `/desktop-pet restart` | 只重载鱼你一起插件，不重启 DSH，不影响当前会话；当前录音和播报会中断 |
| `/desktop-pet show / hide / clear / status / settings` | 显示 / 隐藏 / 清空队列 / 状态 / 打开设置 |
| `pet_say` 工具 | 模型或插件调用：`{"text":"你好","interrupt":false,"emotion":"happy","action":"greet"}`（`emotion` 只控语气、`action` 只控 Live2D 动作） |

- 右键菜单的「跳过本次对话」只结束正在显示的这一条消息和它的语音，排在后面的消息不受影响。
- 「气泡历史记录」是独立小窗，列出本次运行出现过的消息（最新在下，按完整消息记录而不是每段气泡），
  每条带时间、最多 1000 字，超长截断；重启桌宠后清空。
- 「语音发送到」可以指定固定会话，也可以选 **自动（最近在用的会话）** 或 **自动（最近选中的会话）**。
  后者跟随你在 DSH 桌面端 / 浏览器界面里点开的会话；找不到可用目标时不会改发给别的会话。
- 命令名和工具名沿用 `desktop-pet` / `pet_say`，旧配置和提示词继续可用。

## 在 OBS 里叠加

两种方式，任选其一。

### 浏览器源叠加（含说话气泡与识别文字，推荐）

1. 桌宠 **设置 → 外观** 里点 **「复制 OBS 叠加地址」**。
2. OBS 添加 **浏览器** 源，把地址粘到 URL 栏（宽高自定，例如 800×800）。
3. 在 OBS 里缩放、摆放即可。背景透明，页面上是桌宠、说话气泡、识别文字和「思考中....」，只显示、不发声、不能点。

- 叠加页地址是 `/pet/?view=overlay`：它跟着桌宠页广播的气泡状态走，文字与桌宠同步，不重新合成语音
  （声音仍由桌宠播放；OBS 需要声音时用桌面音频采集）。
- 地址里的端口和 token 每次启动 DSH 都会变，重启后重新复制一次即可。
- OBS 的浏览器源会再渲染一份 Live2D，有额外占用；勾选「不可见时关闭源」可以省资源。

### 窗口采集（只有桌宠本体）

1. 在桌宠的 **设置 → 外观** 里勾选「允许 OBS 窗口捕获」。
2. OBS 里添加 **窗口采集** 来源，窗口选 **`Fish with U`**（PetHost.exe）。
3. 把采集方式改成 **新版 (WGC)**，不要用「自动」或「旧版 (BitBlt)」：自动会挑 BitBlt，抓不到 WPF 透明分层窗口。
   OBS 28 及以上的 WGC 采集会保留窗口的透明通道，可以直接叠在别的来源上；按需裁剪窗口四周的透明边距。
4. 要在 OBS 里听到桌宠说话：给窗口来源开启**音频**（OBS 窗口采集的「捕获窗口音频」），
   或使用桌面音频采集。桌宠的 HTTP 语音由宿主进程播放，OBS 按窗口进程抓音即可收到；
   系统语音（SAPI）本来就是宿主进程发声，同样能抓到。
5. 在桌宠的 **设置 → 外观** 里勾选「气泡显示在窗口内」后，窗口上方会多出 30% 的预留条，
   说话气泡画在那条里（长气泡可向下盖住模型上半身）、语音识别气泡仍在胸口，
   两个气泡都在主窗口内，OBS 窗口采集（含 WGC）即可把模型、气泡和声音一起录到；
   不用加浏览器源，代价是窗口更高、需要把来源框拉大或裁剪到合适区域。

默认情况下，「气泡」和「语音识别文字」是独立的置顶窗口，不在 `Fish with U` 主窗口里，所以窗口采集只包含桌宠本体；
要连气泡一起采集，请勾选上面的「气泡显示在窗口内」，或改用浏览器源叠加。
这两个开关默认关闭；打开时桌宠不会因此在任务栏多出一个按钮（窗口仍由隐藏的 WPF owner 托管）。

## 语音输入与声音

### 识别方式

| 方式 | 说明 |
|---|---|
| **DSH 内置（默认）** | 本机 SenseVoice-Small 模型；唤醒词固定用这一项。 |
| **DSH 云端（DeepSeek ASR）** | 固定用 DeepSeek 官方 `https://api.deepseek.com/v1/tools/asr`，只发送录音文件，没有模型名与语种参数；密钥在识别时从 DSH 的 `DEEPSEEK_API_KEY` 引用解析，不用填写，找不到时会回落到之前保存的识别密钥。 |
| **千问 ASR** | 固定用千问网关的 chat 接口，音频以 `input_audio` 消息（base64 数据 URI）发送；默认模型 `qwen3-asr-flash`，可在面板修改。密钥保存在 DSH 凭据库，或读取 `DASHSCOPE_API_KEY`。 |
| **千问实时 ASR（流式）** | 用 `qwen3-asr-flash-realtime` 走 DashScope 实时 WebSocket（`wss://dashscope.aliyuncs.com/api-ws/v1/realtime`）：按住说话时按 16 kHz PCM 分片实时发送，胸口气泡显示增量文字（`text` + `stash`），松手后 commit + finish 取最终结果并提交；流式失败自动回退到整段千问识别。密钥同上（千问 key 或 `DASHSCOPE_API_KEY`）。 |
| **HTTP 接口** | OpenAI 兼容的 `/v1/audio/transcriptions`（multipart：`file` + `model` + `language`），自行填写地址、模型和密钥环境变量。 |

云端、千问与 HTTP 三种只用于「按住说话」；唤醒词固定走内置识别，普通模式约每 2.6 秒识别一次。
默认允许在桌宠播报时进行语音输入；设置里关闭「播报时允许语音输入」后，会等播报结束再录音（扬声器外放、麦克风会收到她声音时建议关闭）。
「语音输入时静音播报」（默认开）：录音期间暂停她的播报（waveOut 流、整段 WAV 与 SAPI 语音都支持），松手/取消后恢复。
打开「语音识别后手动发送」后，识别完成的文字显示在胸口的可编辑输入框里，下方有「发送」、🎤 和「✕」三个按钮：可直接改字；点 🎤 续录时输入框和按钮保持显示（🎤 变红，再点一次结束），实时文字预览在输入框里；按住桌宠重新说话时只显示只读气泡，说完再回到输入框；新内容插入到光标处（保留已有修改）；点发送才提交到会话，点取消则丢弃。
API Key 直接填在设置里时存入 DSH 凭据库，不会写进 `settings.json`。

### 声音（TTS）

- **系统语音**：离线，使用 Windows 的语音。
- **HTTP**：OpenAI 兼容的语音接口。
- **MiniMax**：支持情绪（`happy` `sad` `angry` `fearful` `disgusted` `surprised` `calm`，
  可在设置里选默认值，`pet_say` 可按条覆盖）、语气词 `(笑声)` 与停顿 `<#0.5#>`；
  写法见[外部调用语言](docs/SCRIPT.md)。模型可在 `speech-2.8-turbo`（默认）与 `speech-2.8-hd` 间切换。
  - 打开「流式生成（边合成边播）」后，文字仍按段一次提交，PCM 音频分片到达就开始播放；
    流式时不发送 HD 声音效果、字幕对齐和高质量归一化。
    桌宠窗口内流式语音由宿主进程（waveOut）边收边播，OBS 窗口音频采集同样能收到。
  - HD 模型可调音高（-12..12 半音）和声音效果（低沉 / 明亮、柔和 / 力量、磁性 / 清脆）；
    还可以打开字幕时间戳（气泡文字跟随语音）与高质量文本归一化，这两项仅 HD 非流式生效。

### 气泡显示

- **气泡防打断**（默认开）：新说话请求依次排队，即使请求要求立即替换；`/desktop-pet clear` 仍可清空。
- **提前切换时间**（0–2 秒，默认 0.1，0 为关闭）：HTTP / MiniMax 播放同一条长消息时，可在前一泡完整显示且达到
  最短停留后，提前开始下一泡的逐字显示；语音不截断、不重叠。系统语音不提前。
- **文字完语音超时**（默认 5 秒）：气泡文字全部显示后，语音超过该秒数还没结束就切到下一句；
  0 表示文字显示完立即切换。

## 给其他插件用

同一 Host 进程里的其他 DSH 插件可以用 `ctx.get('fishWithU')` 拿到这只宠物，服务随插件卸载一起注销：

| 方法 | 说明 |
|---|---|
| `say(text, { interrupt, emotion, action })` | 在气泡里说话；`emotion` 是逐行音色（仅 MiniMax 生效），`action` 是整条消息的 Live2D 标准动作（15 词，见 [docs/SCRIPT.md](docs/SCRIPT.md)），长文本按标点拆分排队，返回 `{ shown, chunks, dropped }` |
| `clear()` | 清空气泡队列 |
| `status()` | `{ config, status }`：配置、窗口是否运行、页面是否就绪、Live2D 与语音信息（`status.thinking` 是语音目的地会话是否忙碌） |
| `thinking()` | `{ active, sessionId, permission }`：语音预计发送到的会话此刻是否正在执行任务、是否卡在权限申请上 |
| `start()` / `show()` / `hide()` | 启动窗口 / 显示 / 隐藏 |
| `openSettings()` | 打开宠物自己的设置面板 |

`dsh-game-companion`（肥鱼实况）的 `petBackend=fish-withu` 就是这样把陪看气泡送过来的——不走回环 HTTP，
也不外借它的一次性 token。

## Live2D 与素材

本仓库**不包含** Live2D Cubism SDK、Cubism Core、任何 `.model3.json` / `.moc3` 模型或角色素材。

- 在 **设置 → Live2D** 里，先阅读并同意 Live2D 的条款，再让插件从 Live2D 官方站点下载 Cubism Core
  （`live2dcubismcore.min.js`）和官方示例模型；也可以指向你自己合法持有的文件。
- 模型与角色设定有各自的许可。以「大肥鱼」为例：角色/模型的权利归其作者（神宫凉子，
  B 站 BV1KmxY66EZ3），**不要随本仓库二次分发**。
- `assets/vendor/` 里随包分发的是 MIT 许可的 `pixi.js` 与 `pixi-live2d-display`（第三方渲染器，
  **不是** Live2D SDK）；完整清单与边界见 [NOTICE](NOTICE)。
- 想给其他模型定制动作、表情（`.exp3.json` / `.motion3.json`）、聆听姿态或动态开关，只需在模型同目录放一份
  `pet-profile.json`（或 `<模型名>.pet.json`），或在设置 → 模型里指定路径；格式与内置示例
  [assets/profiles/dafeiyu.pet.json](assets/profiles/dafeiyu.pet.json) 见 [docs/SCRIPT.md](docs/SCRIPT.md)。

## 数据与隐私

插件的数据目录是 `%USERPROFILE%\.dsh\desktop-pet`（设置了 `DSH_HOME` 时是 `$DSH_HOME\desktop-pet`）：

| 内容 | 位置 |
|---|---|
| 设置（大小、气泡、TTS、Live2D 路径等） | `settings.json` |
| 窗口位置 | `position.json` |
| 下载的 Cubism Core / 模型 | `live2d\` |
| 自定义模型动作配置（可选） | `live2d\profiles\` |
| 各模型的动态开关状态 | `live2d\profile-state.json` |
| WebView2 缓存 | `webview2\` |

- **麦克风**：按住说话、启用唤醒词或主动点击「测试麦克风」时才会打开。测试只在本机显示输入响度，
  不保存或发送音频；结束测试时释放该测试的麦克风占用。
- **语音识别**：默认交给 DSH 的语音识别服务（内置模式通常是本机 SenseVoice-Small 模型）。
  选择 DeepSeek / 千问 / HTTP 识别时，录音会发送到你选择的对应接口。
- **TTS**：离线系统语音不出本机；HTTP / MiniMax 模式会把气泡文字发到你配置的端点。
  API Key 从环境变量或 DSH 凭据库读取，不写进仓库。
- **气泡历史**只保存在内存里，重启桌宠即清空；**没有遥测、没有自动更新、没有云端账号**。
  除了你主动触发的下载、语音和 TTS 端点，插件只和本机 loopback 通信。

## 目录结构

```
index.js              Host：工具、命令、窗口生命周期、语音输入、给其他插件的 fishWithU 服务
lib/                  配置、loopback 服务、Live2D 资源与 Profile 加载、原生宿主构建、凭据与语音处理
assets/               桌宠页面（pet.js / pet-actions.js / pet.css / …）、profiles/ 示例与 MIT 渲染器
helper/PetHost.cs     WPF + WebView2 原生宿主（首次启动编译）
test/                 纯函数与回归测试（node --test）
docs/SCRIPT.md        外部调用语言：语气、标准动作、语气词、停顿、句内语法与 Profile 配置
locale/               中英文名称与描述
NOTICE                第三方许可、Live2D 边界与参考项目
```

## 开发

- 无前端构建步骤；`assets/` 直接由 loopback 服务器提供。
- 原生宿主在插件启动时按源码内容哈希编译到数据目录；改 `helper/PetHost.cs` 后需要重载插件
  （不是只重启桌宠窗口）才会重新编译。
- 测试：在仓库根目录运行 `node --test`。
- 调试可用环境变量：`PET_DEBUG=1`（宿主输出窗口/气泡几何日志）、`PET_SOFTWARE=1`（软件渲染）、
  `PET_NOSTYLES=1`（跳过扩展样式，诊断用）。

## 已知限制

- 仅 Windows；Linux / macOS 没有原生宿主。
- 没有 WebView2 Runtime 时窗口无法创建。
- 多显示器且缩放比例不同时，气泡按宠物所在显示器的物理像素定位；极端跨屏时仍可能被夹回该屏。
- 唤醒词是实验功能：常听会占用麦克风，误唤醒率取决于环境。

## 许可与署名

本项目代码以 [MIT](LICENSE) 发布。第三方组件、Live2D 的边界，以及参考过思路但没有复制代码的
项目，都列在 [NOTICE](NOTICE)：

- 随包分发：Microsoft WebView2 SDK（BSD-style）、pixi.js（MIT）、pixi-live2d-display（MIT）、pinyin-pro（MIT）。
- 不随包分发：Live2D Cubism SDK / Cubism Core、Live2D 模型与角色素材。
- 思路参考（未复制代码、台词、音频或素材）：
  [Rockau/DeepFish-desktop-pet](https://github.com/Rockau/DeepFish-desktop-pet)、
  [Ssssshaiiko/WHALEL2D](https://github.com/Ssssshaiiko/WHALEL2D)、
  [ICEAXEMAN/DeepFish-voice](https://github.com/ICEAXEMAN/DeepFish-voice)、
  [XiaTian-606/dsh-whale-pulse](https://github.com/XiaTian-606/dsh-whale-pulse)。
- 角色「大肥鱼」：神宫凉子（B 站 BV1KmxY66EZ3），角色设定 CC BY-NC-SA 4.0；模型不随本仓库分发。

---

English: **Fish with U** is a Windows-only desktop pet for DeepSeek Harness. It is MIT-licensed.
The Live2D SDK, Cubism Core and models are not bundled; third-party notices and the Live2D boundary
are in [NOTICE](NOTICE).
