# Nimblehand

**让 AI 代理用一条 shell 命令，驱动你已经登录的浏览器，以及任意 Windows 应用。**

不用虚拟浏览器，不丢 Cookie，也不必带调试参数重启 Edge。

[English](README.md) · [![Node](https://img.shields.io/badge/node-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org) [![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6?logo=windows&logoColor=white)](#环境要求) [![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE) ![Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen)

```bash
nimblehand browser snap        # 生成带引用的可交互元素
nimblehand browser click @e12
nimblehand desktop app notepad
nimblehand desktop set @w4 "内容"
```

---

## 目录

- [为什么需要它](#为什么需要它)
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
选中全局 npm 模块里的 `extension` 目录（用 `npm root -g` 找到它）。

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
4. 选中 `extension` 目录。先用下面的命令找到全局模块路径：

   ```powershell
   npm root -g
   ```

   目录就是 `<该路径>\nimblehand\extension`，例如
   `C:\Users\you\AppData\Roaming\npm\node_modules\nimblehand\extension`。
5. 到此为止，**不用填任何东西**。弹窗显示 `waiting for daemon` 是正常的。

#### 3. 启动守护进程

```powershell
nimblehand browser tabs
```

这一条命令会启动守护进程，扩展在一秒内自己找到它——不用抄令牌，也不用填地址。跑 `nimblehand doctor`，扩展那一行应该显示 `connected`。

**配对是自动的。** 扩展发现本地没有令牌时，会向 `http://127.0.0.1:47821/pair` 索取。守护进程只在请求携带浏览器扩展来源（`chrome-extension://`）时才应答——`Origin` 是浏览器加上的头，网页无法伪造。配对完成后令牌存入 `chrome.storage.local`，之后一直复用。

> 为什么不锁定单个扩展 ID？Chrome 尊重 `manifest.json` 里的 `key`，可以从公钥推出稳定 ID；但 Edge 对「加载解压缩的扩展」忽略 `key`，ID 由目录路径算出，锁定 ID 在 Edge 上必然失配。两种做法下的本机进程边界其实一样——任何能读 `~/.nimblehand/token` 的程序本来就赢了，恶意扩展的能力也远大于这个接口。

#### 调试授权弹窗会自动替你点掉

Edge 157 及以上版本，对每条新的调试端口连接都会弹出「是否允许远程调试?」气泡并挂起握手。Nimblehand 会自动应答：

- 连接挂起期间，有一个并发的监视器专门盯这个气泡，并调用其中的**允许**按钮。
- 匹配范围被压到极小——只在浏览器窗口里、名字恰为「允许/Allow/OK」、且祖先上下文出现「远程调试」字样的按钮，其它任何对话框都够不到这段代码。
- 每次代点都会打印在命令输出里，你随时看得见。

这等价于你为自己装的工具亲手点一次「允许」。想自己点就设 `NIMBLEHAND_NO_AUTO_CONSENT=1`，那时只报告不改动。

**装扩展则完全不产生这个弹窗**，因为 `chrome.debugger` 不受远程调试闸门管辖。嫌它烦就装扩展，从此彻底消失。

#### 可选：开机自启

把守护进程注册到登录时启动，任何启动开销都发生在开机时，而不是任务中途：

```powershell
nimblehand daemon install
```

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

优先用 `click @wN` 和 `set @wN`：它们会等待目标出现，窗口被遮住也能工作。只有画布类应用和完全不暴露树的程序，才需要 `desktop shot` 配合坐标。

---

## 命令

### browser

| 命令 | 作用 |
|---|---|
| `tabs` | 列出标签页，`*` 标记当前工作页 |
| `use <序号\|id\|标题>` | 切换工作标签页 |
| `open <url>` | 新开标签页并切过去 |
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
| `daemon install` | 注册开机自启 |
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

- **守护进程**是唯一常驻进程，也是唯一持有浏览器连接的进程。每次 CLI 调用只是一次回环往返。
- **扩展**是哑隧道：转发 CDP 方法、回传结果。所有逻辑都在 CLI 里，因此两条通道行为完全一致。
- **桌面通道**跑一个小 PowerShell 脚本，用的是 Windows 自带的 .NET UI Automation 程序集——不需要 Python、pip 或原生模块。

### 两条浏览器通道

**通道 A——扩展（推荐）。** 一个极薄的 Manifest V3 扩展，把 `chrome.debugger` 包成 WebSocket 隧道。它不需要调试端口，因此 Chromium 从不弹远程调试授权，重启后也自动恢复。加载一次，之后它自己配对。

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

Windows 11、Edge 157、i7、14 个标签页：

| 动作 | 耗时 |
|---|---|
| 浏览器命令（守护进程热态） | **0.19 – 0.31 秒** |
| 浏览器命令（冷启） | 1.6 – 4.8 秒 |
| `browser snap`（3.9 KB，26 个元素） | 0.28 秒 |
| `browser text` | 0.26 秒 |
| `desktop windows` | 0.85 秒 |
| `desktop snap`（记事本，约 90 节点） | 2.4 秒 |
| `desktop app`（启动并选中） | 2.3 秒 |

热态与冷启的差距就是浏览器握手。把连接留在守护进程里，这一块开销就消失了。

---

## 安全模型

- 守护进程只监听 `127.0.0.1`。
- 每条连接都必须携带 `~/.nimblehand/token` 里的令牌（首次运行生成，权限 0600）。
- WebSocket 的 `Origin` 必须是浏览器扩展来源，普通网页一律拒绝。
- 扩展声明 `debugger` 与 `<all_urls>`，这是驱动任意标签页的必要条件；不连接时它什么也不做。
- 数据不出本机：无遥测、无云端、无账号。

具备这些命令的代理可以以你的身份操作任何已登录站点。请把令牌当作密码保管，会话结束时用 `nimblehand stop` 关掉守护进程。

---

## 常见问题

**报 `browser-awaiting-consent`**——只有在你设了 `NIMBLEHAND_NO_AUTO_CONSENT=1` 时才会出现。点一次「允许」，或改用扩展通道彻底免除弹窗。

**报 `browser-connecting-timeout`**——握手超过重试预算仍未建立。用 `netstat -ano | findstr :9222` 看是否别的工具长期占着调试连接；一个浏览器同时只服务一个自动化客户端。扩展通道不抢这条连接。

**报 `no-debug-port`**——既没有可用调试端口，扩展也没连上。运行 `nimblehand install`。

**桌面点击没反应**——目标窗口是管理员权限，而 CLI 不是。Windows 阻止非提权进程驱动提权窗口，把终端也以管理员身份运行。

**升级后报 `unknown-op`**——守护进程还在跑旧代码。下一条命令会自动重启它；没有的话执行 `nimblehand stop`。

**某个控件读不到树**——画布类应用和部分 Electron 外壳不暴露无障碍节点。改用 `desktop shot` 配合坐标。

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

[MIT](LICENSE)
