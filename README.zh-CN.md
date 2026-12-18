# Nimblehand

**让 AI 代理用一条 shell 命令，驱动你已经登录的浏览器，以及任意 Windows 应用。**

不用虚拟浏览器，不丢 Cookie，也不必带调试参数重启 Edge。

[English](README.md) · [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org) [![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)](#环境要求) [![License](https://img.shields.io/badge/license-MIT%20%2B%20Apache--2.0-blue)](LICENSE) ![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

```bash
nimblehand browser snap        # 生成带引用的可交互元素
nimblehand browser click @e12
nimblehand desktop app notepad
nimblehand desktop set @w4 "内容"
```

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/tab-group-strip.png" width="820" alt="代理操作的标签全部收进紫色的 nimblehand 标签组">
</p>

<p align="center"><sub>代理碰过的标签都归进同一个组——你的标签还是你的。</sub></p>

---

## 目录

- [为什么需要它](#为什么需要它)
- [效果](#效果)
- [环境要求](#环境要求)
- [开始使用](#开始使用)
  - [方式一 —— 让 AI 自己装](#方式一--让-ai-自己装)
  - [方式二 —— 手动安装](#方式二--手动安装)
- [怎么用](#怎么用)
  - [浏览器](#浏览器)
  - [桌面](#桌面)
- [命令](#命令)
- [引用与输出](#引用与输出)
- [工作原理](#工作原理)
- [实机实测](#实机实测)
- [安全模型](#安全模型)
- [常见问题](#常见问题)
- [开发](#开发)
- [交流群](#交流群)
- [赞助](#赞助)
- [许可](#许可)

---

## 为什么需要它

现有方案都在让人做同一种取舍：

| 方案 | 代价 |
|---|---|
| 无头浏览器 / Playwright 自建实例 | 登录态丢失，每个任务都从登录页开始 |
| 用 CDP 挂真实浏览器 | 需要 `--remote-debugging-port`，且 Edge 157 对**每条新连接**都要授权——自动化进程每重启一次就再问一次 |
| 截图 + 坐标 | token 消耗大，滚动后失效，看不见结构 |
| 只用 Windows 无障碍 | 看不进网页内部——浏览器在 UIA 里只是一块不透明的网页区域 |

Nimblehand 把真正可用的两条通道收进同一个接口：

- **浏览器**——真实标签页、真实会话，用可访问元素引用定位。
- **桌面**——真实窗口，通过 Windows 无障碍树定位。

代理得到的是短小、确定的命令；用户保住了自己的登录态；没有任何东西是模拟的。

---

## 效果

**任务进行中的真实窗口。** 代理开了两个标签，Edge 把它们收进紫色的 `nimblehand` 组。窗口里其它部分没有任何变化。

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/browser-window.png" width="760" alt="Edge 窗口，nimblehand 标签组里有两个标签">
</p>

**原生应用，靠结构驱动。** 代理通过 Windows 无障碍树依次点击 `1 2 × 3 4 =`——不用坐标，也不会在循环里截图——然后从同一棵树里读回 `408`。

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/images/desktop-calculator.png" width="290" alt="Windows 计算器显示 12 × 34 = 408">
</p>

产生这张图的命令：

```console
$ nimblehand browser open https://example.com --new-window
已打开 [786166271] https://example.com
$ nimblehand browser open https://developer.mozilla.org
已打开 [786166272] https://developer.mozilla.org

$ nimblehand desktop use "计算器"
已选中：计算器（hwnd 2298416）
$ nimblehand desktop snap
计算器
[@w24] Button "清除"
[@w32] Button "乘以"
[@w35] Button "等于"
[@w38] Button "一"
...
$ nimblehand desktop click @w38   # 一
已点击 @w38（Button "一"，方式 invoke）
$ nimblehand desktop snap | grep 显示为
        [@w12] Text "显示为 408"
```

---

## 环境要求

| | |
|---|---|
| Node.js | 22 或更高版本 |
| 操作系统 | Windows 10 / 11（浏览器通道在任意有 Chromium 浏览器的系统上都能用） |
| 浏览器 | Edge 或 Chrome，已登录即可——不需要任何配置 |

---

## 开始使用

一共三步。只有其中一步需要手动，而且是一次性的浏览器动作，任何程序都不被允许代劳。

### 方式一 —— 让 AI 自己装

这个项目本来就是给代理用的，所以最快的安装方式是让代理自己装。把下面这段复制给任何能执行 shell 命令的 AI（Claude Code、Codex、Cursor……）直接发送即可：

```text
帮我安装并配置 Nimblehand。

1. npm install -g nimblehand
2. nimblehand install
3. nimblehand browser tabs
4. nimblehand doctor

唯一需要我本人做的是在浏览器加载扩展：
edge://extensions → 打开开发人员模式 → 加载解压缩的扩展 →
选中 `%USERPROFILE%\.nimblehand\extension`（npm 安装时已在那里放了稳定副本）。

其余步骤你自己完成。用 `nimblehand doctor` 验证，能自己解决的问题
自己解决，然后明确告诉我还剩哪几步需要我做。跑通之后，告诉我有
哪些通道在线，并给我一条可以立刻试的命令。
```

代理会装好 CLI 与技能、拉起守护进程，只留一个浏览器动作给你。之后全部自动。

### 方式二 —— 手动安装

#### 1. 安装 CLI 与技能

```powershell
npm install -g nimblehand
nimblehand install
```

这会把 `nimblehand` 放进 `PATH`，并把代理技能装到 `~/.claude/skills/nimblehand/`。

#### 2. 加载扩展——唯一的手动步骤

浏览器出于安全设计，禁止程序替用户安装扩展。这一步只需做一次：

1. 打开 `edge://extensions`（Chrome 用 `chrome://extensions`）。
2. 打开**开发人员模式**。
3. 点**加载解压缩的扩展**。
4. 选中这个目录：

   ```
   %USERPROFILE%\.nimblehand\extension
   ```

   `nimblehand install` 会特意在这里留一份副本。浏览器会记住未打包扩展的
   **路径**，路径一旦消失就静默把它移除——直接从 npm 模块目录加载的话，
   下一次 `npm update` 或任何临时目录清理都会替你「卸载」扩展。
5. 到此为止，**不用填任何东西**。弹窗显示 `waiting for daemon` 是正常的。

#### 3. 启动守护进程

```powershell
nimblehand browser tabs
```

这一条命令会启动守护进程，扩展在一秒内自己找到它——不用抄令牌，也不用填地址。跑 `nimblehand doctor`，扩展那一行应该显示 `connected`。

**配对是自动的。** 扩展发现本地没有令牌时，会向 `http://127.0.0.1:47821/pair` 索取。配对完成后令牌存入 `chrome.storage.local`，之后一直复用。

这个接口按「谁能读到响应」判定，而不是按「谁发了请求」：

- **网页**发起跨域请求一定带 `Origin`（`http(s)://` 或 `null`）。带了就回 `403`，令牌进不了页面脚本。
- 网页改用 `mode: 'no-cors'` 能发出请求，但响应是不透明的，读不到正文。
- **扩展**声明了 `host_permissions`，Chromium 对它整体跳过 CORS：`fetch` 不送 `Origin`，也不需要 CORS 头。所以「没有 Origin **并且** 能读到 JSON」这个组合只有扩展能成立。

> 为什么不锁定单个扩展 ID？解压缩扩展的 ID 并不稳定：它可能来自 manifest 的 `key`，可能由目录路径算出，重载一次还可能变。锁定 ID 会在你最不希望出问题的那台机器上失配。两种做法下的本机进程边界本来就一样——任何能读 `~/.nimblehand/token` 的程序已经赢了，恶意扩展的能力也远大于这个接口。

#### 调试授权弹窗会自动替你点掉

Edge 157 及以上版本，对每条新的调试端口连接都会弹出「是否允许远程调试?」气泡并挂起握手。Nimblehand 会自动应答：

- 连接挂起期间，有一个并发的监视器专门盯这个气泡，并调用其中的**允许**按钮。
- 匹配范围被压到极小——只在浏览器窗口里、名字恰为「允许/Allow/OK」、且祖先上下文出现「远程调试」字样的按钮，其它任何对话框都够不到这段代码。
- 每次代点都会打印在命令输出里，你随时看得见。

这等价于你为自己装的工具亲手点一次「允许」。想自己点就设 `NIMBLEHAND_NO_AUTO_CONSENT=1`，那时只报告不改动。

**装扩展则完全不产生这个弹窗**，因为 `chrome.debugger` 不受远程调试闸门管辖。嫌它烦就装扩展，从此彻底消失。

#### 不需要再启动任何东西

没有要安装的服务，也没有要手工运行的守护进程。**第一条 `nimblehand` 命令会自动把它拉起来**，之后一直活着，直到浏览器关闭或你执行 `nimblehand stop`。被停掉了也不要紧，下一条命令会重新拉起并等扩展重连——实测 1.6–1.7 秒，热态是 0.13 秒。

`nimblehand daemon install` 是可选项：它让守护进程在登录时启动，这样当天第一条命令是热的。工具的任何行为都不依赖它。

---

## 怎么用

顺序始终是：**操作、快照、确认**。

### 浏览器

```bash
nimblehand browser tabs        # * 标记当前工作标签页
nimblehand browser use 3       # 也可用标题：use "订单"（子串匹配）
nimblehand browser snap        # 可交互元素的 @eN 引用
nimblehand browser click @e5
nimblehand browser snap        # 确认发生了什么变化
```

代理碰过的标签会被收进一个紫色的 **`nimblehand` 标签组**，你一眼就能看出哪些页面正被它驱动、哪些还是你自己的。已经被你分进其它标签组的页面会原样不动——它绝不拆散你的布局。标签组只是视觉标注，命令行为完全一样；`browser tabs` 里组成员会带 `⟨nimblehand⟩` 标记。

读取、填表、跳转：

```bash
nimblehand browser text --max 4000        # 页面可见文本，不带引用
nimblehand browser js "document.title"    # 任意表达式，结果按 JSON 返回
nimblehand browser fill @e3 "张三"        # 聚焦、清空、写入
nimblehand browser key Enter              # 或用 Ctrl+Enter 提交
nimblehand browser open https://example.com
nimblehand browser nav https://example.com
nimblehand browser wait ".result-table"   # 也可传引用或毫秒数
```

### 桌面

```bash
nimblehand desktop windows     # 列出可见窗口
nimblehand desktop use 2       # 也可用标题：use "计算器"
nimblehand desktop snap        # @wN 引用的无障碍树
nimblehand desktop click @w9
nimblehand desktop set @w4 "内容"
```

有控件引用时优先用 `click @wN` 和 `set @wN`。要让用户先看到目标、再决定是否操作，用 `desktop assist`。

#### 用语音或文字标出、点击

先用 `desktop use` 选中窗口，保证它未最小化。将示例中的“保存”替换为窗口里的完整控件名：

```powershell
nimblehand desktop assist "标出 保存"
nimblehand desktop assist "点击 保存" --preview --json
nimblehand desktop assist "点击 保存"
nimblehand desktop assist --voice --lang zh-CN
```

- **标出**和 `--preview` 只显示紫色边框，不点击。**点击**会弹出确认框，默认取消；按 Esc、切走或 20 秒不确认都会取消。`--json` 的 `status` 为 `preview`、`cancelled` 或 `clicked`，取消不是点击成功。
- 只有 `--voice` 会打开默认麦克风。提示音后说一次“标出保存”“点击保存”或“取消”；英文用 `--lang en-US`，如 `mark Save`、`click Save`、`stop`。只听一条指令，确认阶段已关闭麦克风。需要对应的 Windows 离线语音识别包，未安装时可用文字。
- 默认通过 Windows UIA 匹配唯一的可见控件。没有控件树时，显式加 `--ocr` 用 Windows OCR 在内存中读取所选窗口，按整行匹配；不截取整个桌面，不保存或上传画面、音频。`--lang` 也选择 OCR 语言。OCR 点击会移动真实鼠标，悬停后会重新识别。
- 重名、被遮挡、确认时目标变化或命中敏感操作规则时拒绝点击。规则不能识别所有风险，请核对窗口和紫框，不要让代理代点确认。此保护仅适用于 `assist`，不改变原来的直接操作命令。

---

## 命令

### browser

| 命令 | 作用 |
|---|---|
| `tabs` | 列出标签页，`*` 标记当前工作页 |
| `use <序号\|id\|标题>` | 切换工作标签页 |
| `open <url> [--new-window]` | 新开标签页并切过去；`--new-window` 另开独立窗口，不动用户当前布局 |
| `close [序号\|id]` | 关闭标签页 |
| `snap [-i] [--all] [--max N]` | 生成带引用的快照 |
| `click <@eN>` | 点击引用（会先滚动到可见） |
| `fill <@eN> <文本>` | 聚焦、清空、写入 |
| `type <文本>` | 向当前焦点输入（`--slow` 逐键派发） |
| `key <组合键>` | `Enter`、`Ctrl+Enter`、`Escape`、`ArrowDown` |
| `nav <url>` | 跳转并等待加载 |
| `text [--max N]` | 页面可见文本 |
| `js <表达式>` | 执行表达式，结果按 JSON 返回 |
| `shot [路径]` | 截图存 PNG |
| `wait <毫秒\|选择器\|@eN>` | 等待条件成立 |

两条通道同时存在时，用 `--via ext` 或 `--via cdp` 强制指定。

### desktop

| 命令 | 作用 |
|---|---|
| `windows` | 列出可见窗口 |
| `use <序号\|标题>` | 选中窗口 |
| `snap [--depth N] [--max N]` | 带引用的无障碍树 |
| `assist <指令或 --voice> [--lang zh-CN\|en-US] [--ocr] [--preview]` | 在所选窗口标出目标，或确认后点击 |
| `click <@wN>` | 优先 Invoke/Toggle/Select，否则真实鼠标点击 |
| `set <@wN> <文本>` | 写入控件 |
| `type <文本>` | 向焦点控件输入 |
| `key <组合键>` | 例如 `Ctrl+S` |
| `app <exe\|名称>` | 启动并选中 |
| `shot [路径]` | 截取窗口 |

### 维护

| 命令 | 作用 |
|---|---|
| `doctor` | 逐通道健康检查 |
| `pair` | 打印令牌（仅接入自建客户端时需要） |
| `install` | 安装代理技能 |
| `daemon install` | 可选：注册开机自启 |
| `daemon uninstall` | 移除开机自启 |
| `stop` | 停止守护进程 |

---

## 引用与输出

`@eN` 与 `@wN` 绑定的是元素本身而不是坐标，所以滚动不会让它们失效。导航、DOM 重建或重新快照会让它们失效。

快照只保留可交互元素，所以 1752 个节点的页面会压成 4 KB 的清单。任意命令加 `--json` 都会输出结构化结果，便于解析；文本就该当文本处理，用 `grep` 之类的管道过滤，别把整页读进上下文。

---

## 工作原理

```mermaid
flowchart LR
    A[代理] -->|一条短命令| B[nimblehand CLI]
    B -->|本机回环 WebSocket| C[守护进程]
    C -->|通道 A：chrome.debugger 隧道| D[扩展]
    C -->|通道 B：DevTools 协议| E[浏览器调试端口]
    D --> F[真实标签页]
    E --> F
    B -->|PowerShell + .NET UIA| G[Windows 无障碍树]
    G --> H[原生窗口]
```

一条命令的完整路径。注意浏览器握手只发生在守护进程启动时，不是每条命令一次：

```mermaid
sequenceDiagram
    autonumber
    participant A as 代理
    participant C as CLI
    participant D as 守护进程
    participant X as 扩展
    participant T as 真实标签页

    Note over D,X: 守护进程启动时发生一次
    X->>D: 自动发现 /pair → 取令牌 → 连接
    D-->>X: hello-ack

    A->>C: nimblehand browser click @e5
    C->>D: WebSocket + 令牌
    D->>X: CDP 方法（Input.dispatchMouseEvent）
    X->>T: chrome.debugger.sendCommand
    T-->>X: 结果
    X-->>D: 回包
    D-->>C: 回包
    C-->>A: 已点击 @e5 · 0.2 秒

    Note over C,D: 每条命令只做一次回环往返——浏览器连接早就开着
```

- **守护进程**是唯一常驻进程，也是唯一持有浏览器连接的进程。每次 CLI 调用只是一次回环往返。
- **扩展**是哑隧道：转发 CDP 方法、回传结果。所有逻辑都在 CLI 里，因此两条通道行为完全一致。
- **桌面通道**跑一个小 PowerShell 脚本，用的是 Windows 自带的 .NET UI Automation 程序集——不需要 Python、pip 或原生模块。

### 两条浏览器通道

**通道 A——扩展（推荐）。** 一个极薄的 Manifest V3 扩展，把 `chrome.debugger` 包成 WebSocket 隧道。它不需要调试端口，因此 Chromium 从不弹远程调试授权，重启后也自动恢复。加载一次，之后它自己配对。

标签组也归它管（`chrome.tabs.group`）——所以 `nimblehand` 标签组需要这条通道。只有调试端口时代理照样能用，只是标签不会被标注。

**扩展只要连接成功过一次，Nimblehand 就绝不会再去新建调试端口连接。** 它会等扩展回来，因为新建调试端口连接正是 Edge 弹授权的原因。只有从没连过扩展、或者你显式传了 `--via cdp`，才会走调试端口。

**通道 B——调试端口（兜底）。** 浏览器已经带 `--remote-debugging-port=9222` 在跑？Nimblehand 会通过 `DevToolsActivePort` 自动发现，无需配置。

扩展只连 `ws://127.0.0.1`，令牌不对在握手阶段直接拒绝。卸载扩展即彻底收回能力。

### 令牌到底是什么

你可能永远看不到它，但值得知道守护进程靠什么保护：

- **生成**：首次使用时来自操作系统 CSPRNG，`crypto.randomBytes(24).toString('hex')`——48 个十六进制字符，192 位熵。
- **存放**：`~/.nimblehand/token`，权限 0600，从不离开本机。
- **校验**：每次 WebSocket 升级都检查，不匹配返回 `401` 并断开。
- **读取**：需要时用 `nimblehand pair` 打印，例如要接入自建客户端。

**轮换令牌**——删掉文件即作废所有现有配对：

```powershell
nimblehand stop
Remove-Item ~\.nimblehand\token
nimblehand browser tabs   # 生成新令牌并启动守护进程
```

然后在扩展弹窗点 **Reconnect**，它会自己重新配对。

---

## 实机实测

Windows 11、Edge 157，扩展通道，守护进程热态，七次取中位数。

| 动作 | 轻页面 | 重页面 |
|---|---|---|
| `browser tabs` | 198 ms | 225 ms |
| `browser text` | 192 ms | 236 ms |
| `browser js` | 192 ms | 235 ms |
| `browser snap` | 195 ms | 228 ms |

**每个数字里约 71 ms 是 Node 自身启动**，真正的浏览器往返是 120–160 ms。冷启动（守护进程不在）0.72 秒，大头是浏览器握手。

| 桌面通道（PowerShell + UIA） | 耗时 |
|---|---|
| `desktop windows` | 770 ms |
| `desktop snap`（计算器，36 个控件） | 889 ms |
| `desktop click` | 769 ms |
| `desktop app`（启动并选中） | 2.3 秒 |

桌面命令每条要付一次 PowerShell 进程开销，这就是「不需要 Python、不需要 pip、不需要原生模块」的代价。

**为什么用快照而不是截图。** 同一个页面：

| 表示方式 | 体积 |
|---|---|
| 完整无障碍树（582 节点） | 239.6 KB |
| `nimblehand browser snap` | 3.7 KB（小 **65 倍**） |
| 截图 PNG | 201 KB（base64 后 275 KB） |

token 少五十到六十倍，而且结果能按名字点击，不用按坐标猜。

---

## 安全模型

- 守护进程只监听 `127.0.0.1`。
- 每条连接都必须携带 `~/.nimblehand/token` 里的令牌（首次运行生成，权限 0600）。
- 每次 WebSocket 升级都必须携带令牌；带网页 `Origin` 的请求一律拒绝，恶意站点连套接字都打不开。
- 扩展声明 `debugger` 与 `<all_urls>`，这是驱动任意标签页的必要条件；不连接时它什么也不做。
- 数据不出本机：无遥测、无云端、无账号。

具备这些命令的代理可以以你的身份操作任何已登录站点。请把令牌当作密码保管，会话结束时用 `nimblehand stop` 关掉守护进程。

---

## 常见问题

**装了扩展还是看到「是否允许远程调试?」**——不应该发生。1.1.1 起，扩展连接过一次之后默认通道就只用扩展，不会再自己开调试端口。先确认那条命令实际走的哪条通道：`nimblehand doctor` 会报告模式，`browser tabs` 里被扩展服务的标签带 `⟨nimblehand⟩` 标记。如果弹窗还回来，要么你传了 `--via cdp`，要么机器上别的工具在开调试连接。**从没连过扩展**时出现这个弹窗是正常的——那就是调试端口通道在工作。

**报 `browser-awaiting-consent`**——只有在你设了 `NIMBLEHAND_NO_AUTO_CONSENT=1` 时才会出现。点一次「允许」，或改用扩展通道彻底免除弹窗。

**报 `browser-connecting-timeout`**——握手超过重试预算仍未建立。用 `netstat -ano | findstr :9222` 看是否别的工具长期占着调试连接；一个浏览器同时只服务一个自动化客户端。扩展通道不抢这条连接。

**报 `no-debug-port`**——既没有可用调试端口，扩展也没连上。运行 `nimblehand install`。

**桌面点击没反应**——目标窗口是管理员权限，而 CLI 不是。Windows 阻止非提权进程驱动提权窗口，把终端也以管理员身份运行。

**升级后报 `unknown-op`**——守护进程还在跑旧代码。下一条命令会自动重启它；没有的话执行 `nimblehand stop`。

**某个控件读不到树**——画布类应用和部分 Electron 外壳不暴露无障碍节点。改用 `desktop shot` 配合坐标。

**桌面报 `ref-stale`**——窗口布局在你上次快照之后变了。每个 `@wN` 在动作前都会核对角色和名称，所以控件移位时会明确失败，而不是点到别的按钮上。重新运行 `desktop snap`。

---

## 开发

```bash
git clone https://github.com/miku1130/nimblehand.git
cd nimblehand
node test/run.js       # 单测 + 端到端，零依赖
node tools/make-icons.js
```

测试会拉起真实的守护进程和一个假扩展，因此不需要浏览器也能覆盖完整转发链路。

```
bin/          CLI 入口
src/          守护进程、通道、命令实现
desktop/      PowerShell 无障碍桥
extension/    Manifest V3 扩展
skill/        安装到 ~/.claude/skills 的代理技能
test/         单测与端到端测试
tools/        图标生成器
```

欢迎提交 issue 和 PR。如果遇到行为不同的浏览器版本，`nimblehand doctor --json` 的输出是最有用的信息。

---

## 交流群

有问题、想报 bug，或者想看看别人用它做了什么——欢迎进群。

欢迎加入 AI 编程开源技术交流群：**1076144676**

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/qq-group.jpg" width="320" alt="QQ 群 1076144676">
</p>

---

## 赞助

如果这个项目帮你省下了时间，欢迎请我喝杯咖啡。这笔钱会变成更多浏览器版本的实测和更多深夜修复。

<p align="center">
  <img src="https://raw.githubusercontent.com/miku1130/nimblehand/main/docs/sponsor.png" width="320" alt="赞赏码">
</p>

---

## 许可

Nimblehand 采用 MIT。`desktop assist` 移植了 [OpenSkydive 的指令和敏感词规则](https://github.com/Valen-Team/open-skydive/blob/08a2cd6163390f510f7b582719308aa66532abb5/desktop/voice-intent.mjs)（Apache-2.0）和 [Freefall](https://github.com/walidboulanouar/freefall/tree/8fc22dd0255aebf05d1aa777dd2920ebdcdd472a) 的停止词与目标复核逻辑（MIT）。见 [许可和署名](LICENSE)。不依赖 OpenAI Skydive 的服务或账号。
