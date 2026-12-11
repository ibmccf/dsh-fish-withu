# 鱼你一起 / dsh-fish-withu

一只住在 DSH 窗口之外的桌面宠物：透明、置顶、可拖拽，会用气泡说话，也能听你按住说话。
默认是内置的蓝色小鱼；准备好 Live2D 的 Cubism Core 和模型后，可以换成你自己的角色。

> 仅支持 **Windows x64**。需要 .NET Framework 4.8、Microsoft Edge WebView2 Runtime，以及首次启动时
> 用来编译原生宿主的 .NET Framework 4.x 开发工具（`csc.exe`）。

---

## 她能做什么

- **气泡说话**：`/desktop-pet 你好`、`pet_say` 工具，或让模型自己调用。长文本按标点拆分、排队播放，
  气泡窗独立于宠物窗口，她贴到屏幕边缘也不会被裁。
- **按住说话**：按住她约 0.4 秒进入倾听，松手后把录音交给 DSH 的语音识别，识别文本发送到你选定的会话；
  倾听时她会有前倾、眯眼等姿态。录音（唤醒词聆听）或识别中点一下她即可取消本次输入、丢弃录音不发送，
  触屏时按住录音中再点一下（第二根手指）同样取消；设置 → 语音输入可关（默认开）。
- **识别方式可选**：默认用 DSH 内置的语音识别（本机 SenseVoice）；也可以填一个 OpenAI 兼容的
  `/v1/audio/transcriptions` 接口（multipart：`file` + `model` + `language`，Key 从环境变量读）。
  HTTP 接口只用于「按住说话」；唤醒词固定走内置识别，普通模式约每 2.6 秒识别一次。
  接 DeepSeek 官方 ASR：地址填 `https://api.deepseek.com/v1/tools/asr`，模型名**留空**，写法与
  OpenAI 的 `text` 返回一致（≤120 秒、WAV/Ogg Opus）；它没有语种参数，语言设成 `auto` 就不会发送。
  Key 可以直接在设置里填一次（存进 DSH 凭据库，不写进 `settings.json`）；填了「API Key 环境变量」时
  优先用那个变量。
- **思考中指示**：当语音预计发送到的会话正在执行任务时，桌宠窗口的模型前方会以逐字波浪上下浮动显示
  「思考中....」（英文界面为 `Thinking....`，可在设置里改成任意文字）。它判断的是语音目的地会话的
  运行状态（固定会话、最近在用、最近选中都会跟随）；若该会话正等待权限申请，文字会换成
  「!!申请权限!!」（权限文本同样可改）。设置 → 语音输入里有开关和一个可折叠的「思考中....」设置组（显示文字、权限文本、垂直位置、
  左右/上下偏移、字号（0=随桌宠大小自动）、字体、颜色、描边宽度与颜色）；没有可发送的语音目的地时不显示。
- **唤醒词（实验性）**：设置里先打开「常听唤醒词」（默认关闭，关着时麦克风不开），再填一个词。
  相邻检测段重叠约 1 秒，减少唤醒词恰好跨段时的漏听。可选「按拼音匹配唤醒词」（默认关闭），
  适用于两个及以上汉字，按普通话拼音匹配、不区分声调；例如「大肥鱼」也能匹配「大飞鱼」，但可能增加误唤醒。
  打开「仅单独说唤醒词时唤醒」（默认关闭）后，桌宠会等短暂停顿再识别整句，只在整句是唤醒词时回应；
  等提示语说完（不播报时，等显示「在听…」）再说指令。它可以和拼音匹配一起用。
  识别到后她会先回一句话再继续听；3 秒内没有可发送的
  内容（咳嗽、关门声、她自己的提示语）就安静退出，只有唤醒词这条路径会这样，按住说话仍然由松手结束。
- **声音**：离线 Windows 系统语音，或 OpenAI 兼容 / MiniMax 的 HTTP 语音；嘴型跟随录音响度。
- **Live2D（可选）**：自带 MIT 渲染器；模型与 Cubism Core 由你按 Live2D 条款自行准备，没有模型时
  回落到内置小鱼。设置 → 模型里有「服装开关」：胸衣、钢盆、长裙，开启后对应部件在每个动作里都保持
  穿着，关闭恢复模型默认；还有体型三档切换（默认体型 / 体型1 / 体型2）。没有这些参数的模型会自动忽略。
- **身体语法**：台词里写 `〔竖食指〕`、`〔脸红〕`、`〔害羞:6〕`，她就在模型上演出来，气泡和语音里都不出现；
  预设覆盖脸与手（不做身体前倾），词表见 [docs/SCRIPT.md](docs/SCRIPT.md)。
- **桌面手感**：始终置顶、拖动、点击回弹和「啵」声、鼠标穿透、触控轮廓裁切、位置记忆。

## 安装

1. 确认 Windows x64、.NET Framework 4.8、WebView2 Runtime 已就绪；首次启动需要
   `C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（.NET Framework 4.x Developer Pack 自带）。
2. 把本仓库放到一个本地目录。
3. DSH 里 **插件 → 添加插件**，选择该目录（含 `package.json`），或把它写进 profile 的 patch 层：

```yaml
- insert:
    - id: fish-withu
      name: dsh-fish-withu
      config: {}
```

首次启动时插件会用 `csc.exe` 把 `helper/PetHost.cs` 编译成小宿主程序，随后打开透明置顶窗口。

## 用法

| 操作 | 说明 |
|---|---|
| 左键拖动 | 移动她；轻点触发动作/回弹和音效 |
| 右键 | 菜单：跳过本次对话（结束正在显示的这一条消息和它的语音，排在后面的消息不受影响）、设置、隐藏、重启桌宠、退出 |
| `/desktop-pet <文字>` | 让她说一句话 |
| `/desktop-pet restart` | 重新运行鱼你一起插件；不重启 DSH，不影响当前会话。桌宠的当前录音和播报会中断。 |
| `/desktop-pet show / hide / clear / status / settings` | 显示 / 隐藏 / 清空队列 / 状态 / 打开设置 |
| `pet_say` 工具 | 模型或插件调用：`{"text":"你好","interrupt":false}` |
| 按住她 | 进入倾听；松手后识别并发送 |
| 设置 → 语音输入 | 选麦克风、目标会话、唤醒词、倾听提示语 |
| 设置 → 气泡 → 输出气泡 → 气泡防打断 | 默认关闭。开启后，新说话请求依次排队，即使请求立即替换；`/desktop-pet clear` 仍可清空。 |
| 设置 → 气泡 → 输出气泡 → 提前切换时间 | 0–2 秒，默认 0。HTTP / MiniMax 播放同一条长消息时，可在前一泡完整显示且达到最短停留后提前开始逐字显示下一泡；语音不截断、不重叠。系统语音不提前。 |

HTTP / MiniMax 会在当前段播放时准备同一条消息的下一段音频，即使提前切换时间为 0。下一段仍按顺序播放。

「语音发送到」有两种自动选项。**自动（最近在用的会话）**沿用原规则，
优先发到最近处理过用户消息的会话；**自动（最近选中的会话）**跟随你在 DSH 桌面端或浏览器界面点开的会话，
不用先发消息，找不到可用目标时也不会改发给别的会话。仍可直接指定固定会话。

命令名与工具名沿用 `desktop-pet` / `pet_say`，方便旧配置和提示词继续工作。

想让别的程序让她说话（带情绪、语气词、停顿），看 [外部调用语言](docs/SCRIPT.md)。

### 给其他插件用

同一 Host 进程里的其他 DSH 插件可以用 `ctx.get('fishWithU')` 拿到这只宠物，服务随插件卸载一起注销：

| 方法 | 说明 |
|---|---|
| `say(text, { interrupt, emotion })` | 在气泡里说话；`emotion` 是逐行音色（`happy`/`sad`/`angry`/`fearful`/`disgusted`/`surprised`/`calm`，只对 MiniMax 生效），长文本按标点拆分排队，返回 `{ shown, chunks, dropped }` |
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

## 数据与隐私

插件的数据目录是 `%USERPROFILE%\.dsh\desktop-pet`（设置了 `DSH_HOME` 时是 `$DSH_HOME\desktop-pet`）：

| 内容 | 位置 |
|---|---|
| 设置（大小、气泡、TTS、Live2D 路径等） | `settings.json` |
| 窗口位置 | `position.json` |
| 下载的 Cubism Core / 模型 | `live2d\` |
| WebView2 缓存 | `webview2\` |

- **麦克风**：按住说话、启用唤醒词或主动点击「测试麦克风」时才会打开。测试只在本机显示输入响度，不保存或发送音频；结束测试时释放该测试的麦克风占用。
- **语音识别**：录音交给 DSH 的语音识别服务（通常是本机 SenseVoice；如果你在 DSH 里选了远程识别
  服务，音频会按那份配置发出去）。
- **TTS**：离线系统语音不出本机；HTTP / MiniMax 模式会把气泡文字发到你配置的端点。API Key 从
  环境变量或 DSH 凭据库读取，不写进仓库。
- **没有遥测、没有自动更新、没有云端账号**；除了你主动触发的下载、语音和 TTS 端点，插件只和本机
  loopback 通信。

## 目录结构

```
index.js              Host：工具、命令、窗口生命周期、语音输入、给其他插件的 fishWithU 服务
lib/                  配置、loopback 服务、Live2D 资源、原生宿主构建
assets/               桌宠页面（pet.js / pet.css / timeline.js）与 MIT 渲染器
helper/PetHost.cs     WPF + WebView2 原生宿主（首次启动编译）
locale/               插件列表里的中英文名称与描述
NOTICE                第三方许可、Live2D 边界与参考项目
```

## 开发

- 无前端构建步骤；`assets/` 直接由 loopback 服务器提供。
- 原生宿主在插件启动时按源码内容哈希编译到数据目录；改 `helper/PetHost.cs` 后需要重载插件
  （不是只重启桌宠窗口）才会重新编译。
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
