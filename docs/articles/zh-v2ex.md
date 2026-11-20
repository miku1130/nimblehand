# 【分享创造】做了个让 AI 直接操作真实浏览器和 Windows 桌面的工具，单条命令 0.2 秒

一直在给 AI 做「操作电脑」这件事，踩了一圈坑，最后自己写了一个。

**问题出在哪**

让 AI 用浏览器的方案，基本都默认给它一个新浏览器。结果就是用户说「帮我改下后台那个配置」，AI 打开的是登录页。

登录态才是关键。用户已经登录的那个标签页，是唯一有意义的操作对象。

挂 CDP 到真实浏览器是对的，但 Edge 157 对每一条新的调试连接都弹一次「是否允许远程调试?」并挂起握手。CLI 如果是短命进程，就成了每条命令弹一次窗。

**做了什么**

两条通道：

1. 浏览器扩展，把 chrome.debugger 包成隧道。chrome.debugger 不受远程调试闸门管辖，所以完全不弹窗，浏览器重启也能自动恢复。
2. 调试端口，自动发现，作为兜底。

关键是中间有一个常驻守护进程，它是唯一持有浏览器连接的东西。CLI 每次只做一次本地回环往返，连接早就建好了。

另外一条是桌面：PowerShell 调 Windows 自带的 UI Automation，不需要 Python、pip 或任何原生模块。

于是浏览器和原生应用在同一个 CLI 下面：

    nimblehand browser snap
    nimblehand browser click @e12
    nimblehand desktop snap
    nimblehand desktop click @w9

**实测**

Win11 + Edge 157，守护进程热态，七次取中位数：

    browser tabs    198ms
    browser text    192ms
    browser js      192ms
    browser snap    195ms

其中约 71ms 是 Node 自己启动，真正的浏览器往返是 120-160ms。冷启动 0.72 秒。

桌面通道慢一些，770-890ms，因为每条命令要起一个 PowerShell 进程。

**为什么不用截图**

同一个页面：完整无障碍树 239.6KB，nimblehand 的快照 3.7KB，截图 201KB。

快照小 65 倍，而且能按名字点，不用按坐标猜。引用 @eN 绑定元素而不是坐标，滚动不会失效。

**一个我修过的坑**

最初是「谁available用谁」。扩展短暂离线时，守护进程顺手连了调试端口，又弹窗。用户反馈「我扩展明明装了啊」。

现在改成：扩展只要连成功过一次，就写个标记，此后永不自动新建调试端口连接，扩展不在就等它（1.6 秒）。隐式兜底看起来很健壮，实际是把一个能自愈的状态，换成了一个要用户动手的路径。

**上手**

    npm install -g nimblehand
    nimblehand install

然后在 edge://extensions 加载解压缩的扩展，选 extension 目录。这一步必须手动，浏览器不让程序代劳。

之后不用启动任何服务，第一条命令会自己拉起守护进程，扩展自己配对，不用填 token。

**说明**

- 零依赖，node_modules 是空的，不用 Playwright / Puppeteer / Python
- 桌面通道目前只支持 Windows
- 只适合需要登录态的场景，抓公开数据用 curl 便宜一百倍

MIT，仓库：https://github.com/miku1130/nimblehand

有在做 agent 操作计算机方向的朋友欢迎交流。
