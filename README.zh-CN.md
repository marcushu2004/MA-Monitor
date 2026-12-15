# MA-Monitor

[English](README.md) | **简体中文**

**MA-Monitor 是一个浏览器页面性能实时监测悬浮窗扩展**：在任意网页右上角挂一个可拖拽的小面板，每秒刷新一次，把当前页面的 JS 堆内存、主线程占用率、FPS、长任务、事件循环延迟、DOM 节点数、资源传输量、实时下载速度与上传速度直接显示出来，用来快速判断"页面到底卡在哪"。

面板是**常驻可开关**的：点右上角 × 只会把它隐藏，随时可以通过**点击工具栏上的扩展图标**或按 **Ctrl+Shift+M** 再唤回来，不会再出现"关掉之后就找不回来"的情况。

整个扩展是纯原生 JavaScript 实现，**零依赖、无构建步骤**，克隆下来直接在浏览器里加载即可。

---

## 功能特性

- **实时悬浮窗**：加载页面后自动在右上角挂出面板，采样周期 1 秒，指标变化会即时反映在颜色上（绿 / 黄 / 红）。
- **九项指标同屏**：JS 堆内存、主线程占用率、FPS、长任务（最近 30 秒窗口）、事件循环延迟、DOM 节点数、资源传输量、实时下载速度、实时上传速度。
- **常驻显示/隐藏开关**：右上角 × 只是隐藏面板；点击扩展图标或按 `Ctrl+Shift+M`（macOS 为 `Command+Shift+M`）即可立即唤回，开关状态会被记住。
- **状态灯联动**：标题栏左侧的小圆点跟随主线程负载变色——空闲/正常为绿、繁忙为黄、卡死为红。
- **可拖拽**：按住标题栏任意位置拖动，位置自动约束在视口内，窗口缩放后也会被重新夹回可视区域。
- **可折叠**：单击标题栏（不拖动）折叠 / 展开指标明细。
- **状态记忆**：位置、折叠状态、显示/隐藏状态都持久化保存，刷新页面后按上次状态恢复。
- **后台自动暂停**：标签页切到后台（`document.hidden`）或面板被隐藏时停止采样，避免自身消耗干扰观测结果。
- **样式隔离**：面板挂载在 Shadow DOM 中，不受页面 CSS 影响，也不会污染页面样式（z-index 取最大值，避免被页面元素遮挡）。
- **自带图标**：`icons/` 内已提供 16 / 32 / 48 / 128 / 256 五个尺寸，工具栏与扩展管理页均显示项目图标。
- **跨浏览器**：同一份 `content.js` 同时适配 Chromium 系（Chrome / Edge）与 Firefox 128+，能力差异在面板上以 `N/A` 明确标注，不伪造数据。
- **中英双语界面**：标题栏的 `文/A` 按钮可在中文与英文之间即时切换，选择会被记住。

---

## 监测指标说明

| 指标 | 含义 | 采集方式 | 状态阈值 |
| --- | --- | --- | --- |
| **JS 堆内存** | 当前页面已用的 JS 堆大小 / 堆上限，反映内存压力与潜在泄漏 | `performance.memory.usedJSHeapSize` 与 `jsHeapSizeLimit`，显示为 `已用 / 上限 MB · 百分比` | ≥60% 黄，≥80% 红；无该 API 时显示 `N/A` |
| **主线程占用** | 主线程有多"忙"，是本扩展对 CPU 负载的等价度量 | 两个来源取较大值：① `requestAnimationFrame` 的平均帧间隔与 16.7ms 的偏离程度；② 本采样周期内长任务时长之和 / 采样周期 | <10% 空闲、<40% 正常（绿），<75% 繁忙（黄），≥75% 卡死（红） |
| **FPS** | 每秒渲染帧数 | 统计一个采样周期内 `requestAnimationFrame` 的帧数，按实际经过时间换算成每秒帧数 | <45 黄，<20 红 |
| **长任务(30s)** | 最近 30 秒内 ≥50ms 的阻塞任务次数与累计阻塞时长 | `PerformanceObserver` 监听 `longtask` 条目，按 30 秒滑动窗口累计 `duration - 50ms` 的阻塞时长 | 累计阻塞 >150ms 黄，>600ms 红；不支持时显示 `N/A（不支持）` |
| **事件循环延迟** | 主线程调度延迟，越大说明回调排队越严重 | 每个采样周期用 `setTimeout(fn, 0)` 记录从设定到实际执行的耗时差 | >50ms 黄，>200ms 红 |
| **DOM 节点** | 页面 DOM 元素总数 | `document.getElementsByTagName('*').length` | >3000 黄，>6000 红 |
| **资源传输** | 页面已加载资源的总传输字节数与条目数 | 累加 `performance.getEntriesByType('resource')` 中各项的 `transferSize`，显示为 `大小 · N 项`；Resource Timing 缓冲区溢出时被清空的条目会累计进历史基数，总量不会重置 | 仅展示数值，不设阈值 |
| **下载速度 ↓** | 当前页面的实时下行速率 | 每秒遍历 `performance.getEntriesByType('resource')`，用 `name + startTime` 去重只统计**本采样周期新增**的条目，取 `transferSize`（为 0 时回退 `encodedBodySize`，再为 0 时回退 `decodedBodySize`）累加后除以采样间隔 | 自动切换 `B/s` / `KB/s` / `MB/s`（两位小数）；Resource Timing 不可用时显示 `N/A` |
| **上传速度 ↑** | 页面 JS 发起的请求的实时上行速率 | 由 `net_hook.js` 在页面主世界 hook `fetch` 与 `XMLHttpRequest.send`，估算请求体字节数并用 `postMessage` 上报，`content.js` 累加后除以采样间隔 | 自动切换 `B/s` / `KB/s` / `MB/s`（两位小数）；无请求或无上报时为 `0.00 B/s` |

> 采样周期为 1000ms；长任务统计窗口为 30 秒；长任务阻塞阈值取 50ms（业界通用口径）。
>
> **上传速度的口径说明**：只统计**页面 JS 主动发起的 `fetch` / `XMLHttpRequest` 请求体大小**（按字符串、`URLSearchParams`、`FormData`、`Blob`、`ArrayBuffer`、TypedArray 分别估算，`FormData` 与 `Blob` 只能估算，可能与实际线上字节数存在偏差）。**不包含**浏览器自身的请求（页面导航、图片/脚本等资源加载、预加载、`<form>` 原生提交、`sendBeacon`、WebSocket 上行）以及扩展自身流量。下载速度同理只覆盖 Resource Timing 能观测到的资源，跨域且未返回 `Timing-Allow-Origin` 的资源无法计入。

---

## 安装方法

扩展未上架商店，均以"已解压扩展 / 临时附加组件"的方式加载。

> ⚠️ **两个 manifest 的用途先说明**：
> - `manifest.json` —— Chromium 系（Chrome / Edge）用的 MV3 清单，`background` 为 `service_worker`。
> - `manifest.firefox.json` —— Firefox 用的清单，`background` 为 `scripts`，并带 `browser_specific_settings.gecko.id`。
>
> 浏览器只认名为 `manifest.json` 的文件，所以覆盖安装 Firefox 前需要先换名（见下文）。

### Chrome

1. 打开 `chrome://extensions`。
2. 右上角打开「开发者模式」。
3. 点击「加载已解压的扩展程序」，选择本项目根目录（含 `manifest.json` 的那一层）。
4. 打开或刷新任意网页，右上角即出现 MA-Monitor 面板。

### Edge

1. 打开 `edge://extensions`。
2. 左侧打开「开发人员模式」。
3. 点击「加载解压缩的扩展」，选择本项目根目录。
4. 刷新网页即可看到面板。

### Firefox

> 要求 **Firefox 128 或更高版本**（`manifest.firefox.json` 中 `strict_min_version` 为 `128.0`）。原因是实时上传速度依赖内容脚本的 `world: "MAIN"` 能力，该能力在 Firefox 128 才正式提供；低版本加载会因清单不受支持而失败。

**Firefox 需先把 `manifest.json` 改名为 `manifest.chrome.json`，再把 `manifest.firefox.json` 改名为 `manifest.json`。** 之后：

1. 打开 `about:debugging#/runtime/this-firefox`。
2. 点击「临时载入附加组件」（Load Temporary Add-on）。
3. 选择改名后的 `manifest.json` 文件（注意是选文件，不是选目录）。
4. 打开或刷新网页查看面板。

> 临时附加组件在 Firefox 重启后失效，需要重新载入；这是 Firefox 对未签名扩展的限制，不是本扩展的问题。
> 如需切回 Chrome / Edge，把两个文件名对调回原状（`manifest.firefox.json` 还原、`manifest.chrome.json` 改回 `manifest.json`）即可。

---

## 使用说明

- **拖动位置**：按住标题栏（写着 MA-Monitor 的那一条）拖动即可移动面板，面板始终被约束在视口内。
- **折叠 / 展开**：单击标题栏（按下后没有移动就松开）切换折叠状态，折叠后只留标题栏，节省可视面积。
- **隐藏面板**：点击标题栏右侧的 `×`。它会立即从页面上消失，同时把"隐藏"状态写入存储；隐藏≠卸载，随时可按下一节的方式唤回。
- **状态记忆**：面板位置、折叠状态、显示/隐藏状态都会被持久化（优先 `chrome.storage.local`，不可用时回退 `localStorage`，两者双写），下次打开页面自动恢复上次的布局。
- **自动暂停**：标签页切到后台或面板被隐藏时采样自动停止，切回前台 / 重新显示后恢复，所以后台页不会持续占用资源。

---

## 显示与隐藏开关

上一版本点击 `×` 后写入的是"永久关闭"标记，页面里没有任何可点击的入口能把面板重新叫出来，只能手动清扩展存储——这是被反复吐槽的痛点，**本版本已修复**。

现在 `×` 只表示**隐藏**，悬浮窗是常驻可开关的，唤回方式有三种：

| 唤醒方式 | 操作方法 | 适用场景 |
| --- | --- | --- |
| **点击扩展图标** | 点击浏览器工具栏右侧的 MA-Monitor 图标（图标显示为项目 logo，悬停提示「MA-Monitor：显示/隐藏悬浮窗」） | 最直观，随时可用 |
| **快捷键** | `Ctrl+Shift+M`（macOS 为 `Command+Shift+M`），命令名 `toggle-hud` | 不想离开键盘时 |
| **刷新页面** | 刷新后按上次记录的状态恢复：上次是隐藏就保持隐藏，上次是显示就重新出现 | 保持自己的使用偏好 |

实现方式：

- `background.js` 监听 `action.onClicked`（点图标）与 `commands.onCommand`（快捷键），两者都向当前标签页发送 `{ type: "MA_MONITOR_TOGGLE" }`；在受限页面（`chrome://`、扩展商店、未注入的标签页）发送失败会被静默吞掉，不会报错，也不会弹提示。
- `content.js` 监听 `runtime.onMessage`，收到 `MA_MONITOR_TOGGLE` 后切换显示/隐藏，并把结果写回存储；页面加载时读取存储里的 `enabled`（默认 `true`，即首次安装/升级后自动显示）决定是否渲染。
- 图标与快捷键是**同一套开关**：面板可见时按一下变隐藏，隐藏时按一下变可见，互不冲突。

> 若快捷键与其他扩展冲突，可在 `chrome://extensions/shortcuts`（Firefox 为 `about:addons` → 齿轮 → 管理扩展快捷键）里改键；`manifest` 中的 `suggested_key` 只是默认建议值。

---

## 界面语言切换（文/A）

- **位置**：`文/A` 按钮在标题栏右侧按钮组内，位于折叠提示区与隐藏按钮之后，字号小于正文，风格与现有按钮一致，不改变原有布局。
- **行为**：每次点击在**中文与英文**之间切换，所有界面文案立即重绘，无需刷新页面、无需重载扩展。按钮 hover 提示为**将被切换到的目标语言**：当前为中文时提示 `Switch to English`，当前为英文时提示 `切换到中文`。
- **翻译范围**：面板标题、九项指标名称、各指标的 hover 提示、标题栏折叠/展开提示、隐藏按钮 title，以及 `N/A` 以外的全部状态文案（空闲/正常/繁忙/卡死、长任务次数、`· N 项` 等）。单位（`B/s`、`KB/s`、`MB/s`）、指标数值与 `N/A` 不翻译。
- **持久化**：语言偏好写入 storage 的 `lang` 键（取值 `zh` / `en`），下次打开页面按上次选择恢复。若从未设置过，则按 `navigator.language` 判断：以 `zh` 开头默认中文，其余默认英文。
- **零副作用**：只改文案与按钮属性，指标采集、显隐开关、拖拽、折叠、位置记忆全部保持不变。

---

## 兼容性差异

同一份 `content.js` 在三个浏览器中的实际能力（Chrome / Edge 要求 **111 及以上**，即清单中 `minimum_chrome_version` 的取值，原因是主世界注入依赖 `world: "MAIN"`；Firefox 一列以 **128 及以上**为准，128 以下不在支持范围内）：

| 指标 | Chrome | Edge | Firefox 128+ |
| --- | --- | --- | --- |
| JS 堆内存 | 可用（`performance.memory`，Chromium 私有扩展 API） | 可用（同为 Chromium 内核） | **不可用**，显示 `N/A`（Firefox 未实现 `performance.memory`） |
| 主线程占用 | 可用（帧间隔 + 长任务估算） | 可用 | 可用（主要依赖帧间隔估算，精度略低于 Chromium） |
| FPS | 可用 | 可用 | 可用 |
| 长任务 | 可用（`longtask` 观测） | 可用 | **不可用**，显示 `N/A（不支持）`（Firefox 未提供 `longtask` 条目类型） |
| 事件循环延迟 | 可用 | 可用 | 可用 |
| DOM 节点数 | 可用 | 可用 | 可用 |
| 资源传输量 | 可用（跨域资源受 TAO 限制，无 `Timing-Allow-Origin` 时该条 `transferSize` 为 0） | 同 Chrome | 可用（同样受跨域 `transferSize` 限制） |
| 实时下载速度 | 可用（基于 Resource Timing，依赖 `transferSize` / `encodedBodySize` / `decodedBodySize` 回退链） | 同 Chrome | 可用（Firefox 的 Resource Timing 同样提供上述字段，跨域无 TAO 时可能显著偏小） |
| 实时上传速度 | 可用（`net_hook.js` 以 `world: "MAIN"` 注入主世界 hook `fetch` / `XHR.send`） | 同 Chrome | 可用（需 Firefox 128+，`world: "MAIN"` 从 128 起支持） |

> 面板对不支持的能力一律显示 `N/A`，不会用 0 或估算值顶替，避免误读。

---

## 技术限制

- **浏览器扩展无法获取单标签页的真实 CPU 占用百分比**。操作系统的 CPU 指标是进程级的，浏览器出于安全和隐私原因不向扩展暴露任何按标签页/按渲染进程的 CPU 数据，`performance` API 中也不存在这样的接口。
- 因此 MA-Monitor 用**主线程负载**作为等价度量：主线程被 JS 执行、样式计算、布局、绘制占用得越久，帧间隔越长、长任务越多，面板上的"主线程占用"就越高。它和操作系统任务管理器里的 CPU% **不是同一量纲，不能直接对照**。
- 面板显示的是**当前页面视角**的数据，不是浏览器整体负载；其他标签页或浏览器自身进程的开销不会被计入。
- 长任务依赖 `PerformanceObserver` 的 `longtask` 支持，Firefox 下该指标不可用。
- `transferSize` 对跨域资源需要对方返回 `Timing-Allow-Origin` 才可读，否则按 0 计入，因此"资源传输"在跨域资源多的站点上会偏小。
- 浏览器默认只保留最近 250 条 Resource Timing 条目，缓冲区满后新条目会被静默丢弃，"资源传输"和"下载速度"本会在资源密集的页面上永久失效。MA-Monitor 会把缓冲区扩容到 `RESOURCE_BUFFER_SIZE` 条，并在仍然溢出时处理 `resourcetimingbufferfull` 事件：把缓冲区内的字节与条目数累计进历史基数后清空缓冲区，两个指标因此持续可用；被清空的条目不会被重复计入下载速度。
- 悬浮窗自身也会消耗极少量资源（每秒一次采样 + rAF 计帧），在极低配设备上可视为测量噪声。
- 采样是**周期性快照**，短于 1 秒的瞬时尖峰可能被平均掉。
- **下载速度**只覆盖 Resource Timing 能观测到的资源请求。跨域资源若未返回 `Timing-Allow-Origin`，`transferSize` 恒为 0，只能退到 `encodedBodySize` / `decodedBodySize`，此时看到的是**压缩/解码后体积的近似值**，与真实线上字节数存在偏差；缓存命中的资源 `transferSize` 也可能是 0。
- **上传速度**只统计页面 JS 主动发起的 `fetch` / `XMLHttpRequest` 请求体。`FormData` 与 `Blob` 无法在不读取内容的前提下取得精确长度，按估算值上报；页面导航、图片/脚本加载、`sendBeacon`、WebSocket 上行、`<form>` 原生提交以及浏览器自身的网络活动**都不计入**，所以它明显小于系统级或开发者工具里的总上行流量。
- `net_hook.js` 运行在页面主世界，必须忠实透传原 `fetch` / `XHR` 的返回值、`this` 绑定与异常；一旦 hook 失败会自行 `try/catch` 静默退出，页面网络行为不受影响，此时上传速度恒为 `0.00 B/s`。

---

## 项目结构

```
MA-Monitor/
├── manifest.json           # Chromium 系（Chrome / Edge）MV3 清单
├── manifest.firefox.json   # Firefox 128+ 清单（gecko id: ma-monitor@marcushu2004.github.io）
├── net_hook.js             # 主世界脚本：hook fetch / XHR.send 统计上行字节
├── content.js              # 内容脚本：悬浮窗 UI、指标采集与渲染、显示/隐藏开关
├── background.js           # 后台脚本：图标点击与快捷键 -> 发送 MA_MONITOR_TOGGLE
├── icons/
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   ├── icon128.png
│   ├── icon256.png         # 可选，用于商店展示
│   └── README.md           # 图标说明与清单引用方式
├── .gitignore
├── LICENSE                 # MIT
├── README.md               # 英文文档（主文档）
└── README.zh-CN.md         # 中文文档（本文件）
```

---

## 自定义与二次开发

所有可调参数都集中在 `content.js` 顶部的「1. 常量」区，改完保存、在扩展管理页点「重新加载」即可生效。

| 想改什么 | 改哪里 |
| --- | --- |
| 刷新间隔 | `content.js` 常量区 `SAMPLE_INTERVAL`（默认 `1000` 毫秒） |
| 长任务统计窗口 | 常量区 `LONG_TASK_WINDOW_MS`（默认 `30000` 毫秒） |
| 长任务阻塞阈值 | 常量区 `LONG_TASK_THRESHOLD_MS`（默认 `50` 毫秒） |
| 理想帧间隔（60fps 口径） | 常量区 `IDEAL_FRAME_MS`（默认 `1000 / 60`） |
| 面板层级 / 默认边距 | 常量区 `HOST_Z_INDEX`、`DEFAULT_MARGIN` |
| 存储键前缀 | 常量区 `STORE_PREFIX`（默认 `pagePerfHud:`，改它会与旧版本记忆不互通） |
| 界面语言键与默认判定 | 常量区 `KEY_LANG`（默认 `lang`，取值 `zh` / `en`）；从未设置时按 `navigator.language` 判定 |
| 界面文案（中 / 英） | `I18N` 对象：`title`、`metrics`、`tips`、`levels`、`foot`、`hideTitle`、`langTitle` 等 |
| 配色 | 样式定义处：状态点 `.dot[data-level="idle" / "normal" / "busy" / "stuck"]`，指标文字 `td[data-state="ok" / "warn" / "bad" / "na"]` |
| 各指标阈值 | 采样函数内：`readJsHeap()`（60% / 80%）、`readDomCount()`（3000 / 6000）、`collectAndRender()` 中的长任务（150 / 600）、FPS（45 / 20）、事件循环延迟（50 / 200）、主线程分档（10 / 40 / 75） |
| 指标名与顺序 | `METRIC_KEYS` 数组，配合模板中的 `data-role="lbl-…"` 单元格 |
| 新增一项指标 | ① 在模板中加一行 `<tr>` 并给 `td` 一个 `data-role`；② 写一个 `readXxx()` 返回 `{ text, state }`；③ 在 `collectAndRender()` 中用 `setCell('xxx', …)` 输出；④ 在两份 `I18N` 词典中补齐指标名与提示 |
| 显示/隐藏快捷键 | 两个 manifest 的 `commands.toggle-hud.suggested_key`（`default` / `mac` 分别对应 Windows·Linux 与 macOS） |
| 开关消息名 | `background.js` 与 `content.js` 中的 `MSG_TOGGLE`（默认 `MA_MONITOR_TOGGLE`），两处必须一致 |
| 网速上报消息名 | `net_hook.js` 与 `content.js` 的 `NET_MSG_SOURCE`（默认 `MA_MONITOR_NET`），两处必须一致 |
| 下载速度去重表上限 | 常量区 `MAX_TRACKED_RESOURCES`（默认 50000，超过后重建基线，避免长页面内存膨胀） |
| Resource Timing 缓冲区目标大小 | 常量区 `RESOURCE_BUFFER_SIZE`（默认 3000；`resourcetimingbufferfull` 溢出时把缓冲区累计进历史基数并清空，指标不会失效） |
| 网速单位换算阈值 | `formatSpeed()` 内的 `1024` 与 `MB`（默认按 1024 进制，≥1024 进 `KB/s`，≥1024×1024 进 `MB/s`） |
| 自定义上传统计口径 | `net_hook.js` 中的 `sizeOfBody()` 与 `report()`（想统计更多请求体类型时改这里） |

代码组织（`content.js` 内按注释分节）：常量 → 基础工具 → 存储层（`chrome.storage.local` 优先，失败/超时 800ms 回退 `localStorage`，写入双写）→ 样式 → 模板 → 悬浮窗挂载与交互（拖拽 / 折叠 / 隐藏 / `MA_MONITOR_TOGGLE` 开关）→ 文案层（中英双语）→ 采集器（rAF 计帧、`PerformanceObserver` 长任务、事件循环延迟）→ 实时网速（Resource Timing 去重增量 + 缓冲区溢出 drain + `net_hook.js` 上报累加）→ 采样与渲染 → 启动流程。

`background.js` 只做两件事：接收图标点击（`action.onClicked`）与快捷键（`commands.onCommand`），向当前标签页转发 `MA_MONITOR_TOGGLE`，失败静默。`net_hook.js` 在页面主世界 hook `fetch` 与 `XMLHttpRequest.prototype.send`，通过 `window.postMessage({ source: "MA_MONITOR_NET", up })` 把每次请求的请求体字节上报给 `content.js`，不改变页面原有网络行为。

---

## 图标

**图标已提供，位于 `icons/`。**

| 文件 | 尺寸 | 用途 |
| --- | --- | --- |
| [`icons/icon16.png`](icons/icon16.png) | 16×16 | 扩展管理页、地址栏小图标 |
| [`icons/icon32.png`](icons/icon32.png) | 32×32 | Windows / 高分屏工具栏 |
| [`icons/icon48.png`](icons/icon48.png) | 48×48 | 扩展管理页列表、`about:addons` |
| [`icons/icon128.png`](icons/icon128.png) | 128×128 | 安装确认页、扩展详情页 |
| [`icons/icon256.png`](icons/icon256.png) | 256×256 | 可选的商店展示尺寸，清单中未引用 |

两套清单均已在 `icons`（扩展整体图标）与 `action.default_icon`（工具栏按钮图标）中引用 16 / 32 / 48 / 128 四种尺寸，`action.default_title` 为「MA-Monitor：显示/隐藏悬浮窗」，悬停即可看到提示。具体引用写法见 [`icons/README.md`](icons/README.md)。

换图标时替换同名 PNG（建议保持正方形、透明背景）后，在扩展管理页点「重新加载」即可生效，无需改清单。

---

## 许可证

[MIT](LICENSE) © marcushu2004
