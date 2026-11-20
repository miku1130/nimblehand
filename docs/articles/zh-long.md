# 0.2 秒一条命令：让 AI 直接操作你已经登录的浏览器

> 不装虚拟浏览器，不丢 Cookie，也不给 Edge 加调试参数。
> 项目地址：https://github.com/miku1130/nimblehand （MIT）

## 一个被普遍接受的前提，其实是错的

几乎所有 AI 操作浏览器的方案，都默认了一件事：**让 AI 用一个新的浏览器。**

Playwright 起一个实例，Selenium 起一个实例，各种 computer-use 方案截个图再点坐标。听起来很合理，直到你把它用在真实场景里：用户要 AI 去后台改一个配置，结果 AI 打开的是**登录页**。

登录态是这个问题的全部。用户已经登录好的那个标签页，才是唯一有价值的操作对象。

于是第二类方案出现了：用 Chrome DevTools Protocol 挂到用户真实的浏览器上。这条路是对的，但立刻撞上两个新问题：

1. 需要给浏览器加 `--remote-debugging-port` 启动参数；
2. 从 Chromium 136 开始，调试端口必须绑定非默认用户目录，而 **Edge 157 对每一条新的 CDP 连接都会弹一次「是否允许远程调试?」并挂起握手**。

第二条很致命。如果 CLI 是短命进程，每条命令新建一次连接，就是每条命令弹一次窗。你不可能在 AI 干活的时候自己去点二十次「允许」。

还有第三类：纯 Windows 无障碍（UI Automation）。它很快，但它**看不进网页内部**——浏览器在 UIA 树里只是一块不透明的网页区域。

所以真实情况是三条路各缺一块。Nimblehand 做的事，是把能用的两条拼成一个接口。

## 先看结果

Windows 11 / Edge 157 实测，扩展通道，守护进程热态，七次取中位数：

| 动作 | 轻页面 | 重页面 |
|---|---|---|
| `browser tabs` | 198 ms | 225 ms |
| `browser text` | 192 ms | 236 ms |
| `browser js` | 192 ms | 235 ms |
| `browser snap` | 195 ms | 228 ms |

**这里面约 71 ms 是 Node 自己启动的时间。** 真正的浏览器往返是 120–160 ms。

同一个页面，三种表示方式的体积：

| 表示方式 | 体积 |
|---|---|
| 完整无障碍树（582 节点） | 239.6 KB |
| `nimblehand browser snap` | 3.7 KB |
| 截图 PNG | 201 KB（base64 后 275 KB） |

快照比完整无障碍树小 **65 倍**，比截图小五十多倍。

## 速度是从哪来的

不是靠优化循环，是靠砍掉两件本来就不该发生的事。

### 一、连接不再每次重建

浏览器握手（尤其是 Edge 的授权）是最贵的一步。Nimblehand 的架构里有一个常驻守护进程，**它是唯一持有浏览器连接的进程**：

```mermaid
flowchart LR
    A[AI 代理] -->|一条命令| B[CLI]
    B -->|本机回环 WebSocket| C[守护进程]
    C -->|扩展隧道| D[浏览器标签页]
    C -->|DevTools 协议| D
```

CLI 本身是短命的，但每条命令只做一次本地回环往返，浏览器那头早就连好了。冷启动 0.72 秒，热态 0.2 秒，差的就是这一次握手。

### 二、不再传截图

截图有两个问题：贵，而且不能点。

一张 1920×1080 的页面截图是 200 KB 左右，转成 base64 再进上下文，token 消耗非常可观。更麻烦的是，截图里的按钮没有名字，AI 只能按坐标点——页面一滚动就全废了。

Nimblehand 传的是**压缩后的无障碍树**：

```
[ref=e1] RootWebArea "Example Domain"
  [ref=e2] link "More information..."
```

只有可交互节点，每个带一个稳定的引用 `@eN`。引用绑定的是元素本身，不是坐标，所以滚动不会让它失效。AI 看到的是一份清单，不是一个像素矩阵。

压缩比是 65 倍，而且这份清单**能被直接操作**。

## 通用性：同一个接口，管浏览器也管桌面

这是我认为这个项目最容易被低估的一点。

AI 操作计算机，实际上要面对两类完全不同的东西：

- **网页**里的 DOM
- **原生应用**里的控件

大多数方案只解决其中一类。Nimblehand 把它们放在同一个 CLI 下面：

```bash
nimblehand browser snap          # 网页的可交互元素
nimblehand browser click @e12

nimblehand desktop snap          # 原生应用的无障碍树
nimblehand desktop click @w9
```

桌面通道走的是 Windows 自带的 .NET UI Automation，用 PowerShell 调用。这意味着**不需要 Python、不需要 pip、不需要任何原生模块**。代价是每条桌面命令要付一次 PowerShell 进程开销，实测 770–890 ms；换来的是零安装成本。

一个真实例子：让 AI 在计算器上算 `12 × 34`。

```
$ nimblehand desktop use "计算器"
已选中：计算器（hwnd 2298416）
$ nimblehand desktop snap
[@w24] Button "清除"
[@w32] Button "乘以"
[@w35] Button "等于"
[@w37] Button "一"
...
$ nimblehand desktop click @w37   # 一
已点击 @w37（Button "一"，方式 invoke）
$ nimblehand desktop snap | grep 显示为
        [@w12] Text "显示为 408"
```

全程没有坐标，没有截图，结果是从同一棵无障碍树里读回来的。

## 那条烦人的授权弹窗

回到最开始的问题：Edge 157 每条新连接都要授权。

Nimblehand 提供两条通道：

**通道 A：浏览器扩展（推荐）。** 一个很薄的 Manifest V3 扩展，把 `chrome.debugger` 包成 WebSocket 隧道。`chrome.debugger` **不受远程调试闸门管辖**，所以它完全不产生那个弹窗，浏览器重启后也自动恢复。

**通道 B：调试端口（兜底）。** 已经用 `--remote-debugging-port` 启动的浏览器，通过 `DevToolsActivePort` 自动发现。

这里有个我踩过的坑值得说：一开始我做的是「谁能用就用谁」。结果扩展短暂离线时，守护进程顺手连了调试端口，又弹窗。用户看到的现象是「我扩展明明装了啊」。

修法是把这个兜底逻辑整个反过来：**扩展只要连接成功过一次，就写一个标记文件，此后永不自动新建调试端口连接**。扩展不在就等它回来（实测 1.6 秒），而不是偷偷走一条会弹窗的路。

调试端口只能显式请求（`--via cdp`）。隐式兜底看起来更「健壮」，实际上是把一个可恢复的短暂状态，换成了一个有副作用、要用户动手的路径。

## 关于「AI 的标签」

代理在你的浏览器里操作，你得能看出来它在动哪些页面。

Nimblehand 会把碰过的标签收进一个紫色的 `nimblehand` 标签组：

![标签组](images/tab-group-strip.png)

两条规则：**绝不拆散用户自己建的分组**；**每个窗口一个组**（跨窗口复用会把标签拖走）。

## 上手

一共三步，只有第二步要手动：

```powershell
npm install -g nimblehand
nimblehand install
```

然后 `edge://extensions` → 打开开发人员模式 → 加载解压缩的扩展 → 选 `extension` 目录。一次性动作，浏览器不允许程序代劳。

之后不需要启动任何服务。**第一条 `nimblehand` 命令会自动拉起守护进程**，扩展会自己发现它并配对，不需要填 token。

```bash
nimblehand doctor              # 逐通道体检
nimblehand browser tabs        # 列出标签页
nimblehand browser snap        # 生成引用
nimblehand browser click @e5
```

## 它适合什么，不适合什么

适合：

- 需要登录态的网页操作（后台、SaaS、内部系统）
- 同时要操作网页和本地 Windows 程序的任务
- 对每条动作延迟敏感的 agent 循环

不适合：

- 只需要抓公开数据的场景——`curl` 比浏览器便宜一百倍
- 纯 Linux / macOS 的桌面自动化（桌面通道目前只做 Windows）
- 需要并行开几十个隔离浏览器的场景

## 最后

整个项目**零依赖**：没有 Playwright，没有 Puppeteer，没有 Python，`node_modules` 是空的。测试也是零依赖的，`node test/run.js` 会拉起真的守护进程和一个假扩展，跑通完整转发链路。

```bash
git clone https://github.com/miku1130/nimblehand.git
cd nimblehand
node test/run.js
```

如果你也在做 agent 操作计算机方向的东西，欢迎交流，也欢迎直接提 issue。

仓库地址：https://github.com/miku1130/nimblehand
