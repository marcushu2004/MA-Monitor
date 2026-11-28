# MA-Monitor

**MA-Monitor 是一个浏览器页面性能实时监测悬浮窗扩展**：在任意网页右上角挂一个可拖拽的小面板，每秒刷新一次，把当前页面的 JS 堆内存、主线程占用率、FPS、长任务、事件循环延迟、DOM 节点数、资源传输量直接显示出来，用来快速判断"页面到底卡在哪"。

整个扩展是纯原生 JavaScript 实现，**零依赖、无构建步骤**，克隆下来直接在浏览器里加载即可。

---

## 功能特性

- **实时悬浮窗**：加载页面后自动在右上角挂出面板，采样周期 1 秒，指标变化会即时反映在颜色上（绿 / 黄 / 红）。
- **七项指标同屏**：JS 堆内存、主线程占用率、FPS、长任务（最近 30 秒窗口）、事件循环延迟、DOM 节点数、资源传输量。
- **状态灯联动**：标题栏左侧的小圆点跟随主线程负载变色——空闲/正常为绿、繁忙为黄、卡死为红。
- **可拖拽**：按住标题栏任意位置拖动，位置自动约束在视口内，窗口缩放后也会被重新夹回可视区域。
- **可折叠**：单击标题栏（不拖动）折叠 / 展开指标明细。
- **可关闭**：右上角 × 按钮关闭面板；关闭状态会被记住，不会在每次打开页面时反复弹出。
- **状态记忆**：位置、折叠状态、关闭状态都持久化保存。
- **后台自动暂停**：标签页切到后台（`document.hidden`）时停止采样，避免自身消耗干扰观测结果。
- **样式隔离**：面板挂载在 Shadow DOM 中，不受页面 CSS 影响，也不会污染页面样式（z-index 取最大值，避免被页面元素遮挡）。
- **跨浏览器**：同一份 `content.js` 同时适配 Chromium 系（Chrome / Edge）与 Firefox，能力差异在面板上以 `N/A` 明确标注，不伪造数据。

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
| **资源传输** | 页面已加载资源的总传输字节数与条目数 | 累加 `performance.getEntriesByType('resource')` 中各项的 `transferSize`，显示为 `大小 · N 项` | 仅展示数值，不设阈值 |

> 采样周期为 1000ms；长任务统计窗口为 30 秒；长任务阻塞阈值取 50ms（业界通用口径）。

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
- **关闭面板**：点击标题栏右侧的 `×`。关闭后本页不再显示，且该状态会被记住。
- **状态记忆**：面板位置、折叠状态、关闭状态都会被持久化（优先 `chrome.storage.local`，不可用时回退 `localStorage`，两者双写），下次打开页面自动恢复上次的布局。
- **自动暂停**：标签页切到后台时采样自动停止，切回前台恢复，所以后台页不会持续占用资源。
- **想重新看到已关闭的面板**：清除扩展存储（`chrome://extensions` → MA-Monitor → 「移除」后重新加载，或在页面控制台执行 `localStorage.removeItem('pagePerfHud:closed')` 并刷新）。存储键统一带 `pagePerfHud:` 前缀，涉及 `position` / `collapsed` / `closed` 三项。

---

## 兼容性差异

同一份 `content.js` 在三个浏览器中的实际能力：

| 指标 | Chrome | Edge | Firefox |
| --- | --- | --- | --- |
| JS 堆内存 | 可用（`performance.memory`，Chromium 私有扩展 API） | 可用（同为 Chromium 内核） | **不可用**，显示 `N/A`（Firefox 未实现 `performance.memory`） |
| 主线程占用 | 可用（帧间隔 + 长任务估算） | 可用 | 可用（主要依赖帧间隔估算，精度略低于 Chromium） |
| FPS | 可用 | 可用 | 可用 |
| 长任务 | 可用（`longtask` 观测） | 可用 | **不可用**，显示 `N/A（不支持）`（Firefox 未提供 `longtask` 条目类型） |
| 事件循环延迟 | 可用 | 可用 | 可用 |
| DOM 节点数 | 可用 | 可用 | 可用 |
| 资源传输量 | 可用（跨域资源受 TAO 限制，无 `Timing-Allow-Origin` 时该条 `transferSize` 为 0） | 同 Chrome | 可用（同样受跨域 `transferSize` 限制） |

> 面板对不支持的能力一律显示 `N/A`，不会用 0 或估算值顶替，避免误读。

---

## 技术限制

- **浏览器扩展无法获取单标签页的真实 CPU 占用百分比**。操作系统的 CPU 指标是进程级的，浏览器出于安全和隐私原因不向扩展暴露任何按标签页/按渲染进程的 CPU 数据，`performance` API 中也不存在这样的接口。
- 因此 MA-Monitor 用**主线程负载**作为等价度量：主线程被 JS 执行、样式计算、布局、绘制占用得越久，帧间隔越长、长任务越多，面板上的"主线程占用"就越高。它和操作系统任务管理器里的 CPU% **不是同一量纲，不能直接对照**。
- 面板显示的是**当前页面视角**的数据，不是浏览器整体负载；其他标签页或浏览器自身进程的开销不会被计入。
- 长任务依赖 `PerformanceObserver` 的 `longtask` 支持，Firefox 下该指标不可用。
- `transferSize` 对跨域资源需要对方返回 `Timing-Allow-Origin` 才可读，否则按 0 计入，因此"资源传输"在跨域资源多的站点上会偏小。
- 悬浮窗自身也会消耗极少量资源（每秒一次采样 + rAF 计帧），在极低配设备上可视为测量噪声。
- 采样是**周期性快照**，短于 1 秒的瞬时尖峰可能被平均掉。

---

## 项目结构

```
MA-Monitor/
├── manifest.json           # Chromium 系（Chrome / Edge）MV3 清单
├── manifest.firefox.json   # Firefox 清单（gecko id: ma-monitor@marcushu2004.github.io）
├── content.js              # 内容脚本：悬浮窗 UI、指标采集与渲染
├── background.js           # 后台脚本（MV3 service worker / Firefox background scripts）
├── icons/
│   └── README.md           # 图标待补说明（当前 manifest 未引用任何图标）
├── .gitignore
├── LICENSE                 # MIT
└── README.md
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
| 配色 | 样式定义处：状态点 `.dot[data-level="idle" / "normal" / "busy" / "stuck"]`，指标文字 `td[data-state="ok" / "warn" / "bad" / "na"]` |
| 各指标阈值 | 采样函数内：`readJsHeap()`（60% / 80%）、`readDomCount()`（3000 / 6000）、`collectAndRender()` 中的长任务（150 / 600）、FPS（45 / 20）、事件循环延迟（50 / 200）、主线程分档（10 / 40 / 75） |
| 指标行文案与顺序 | 悬浮窗模板中的 `<tr><th>…</th><td data-role="…">…</td></tr>` 列表 |
| 新增一项指标 | ① 在模板中加一行 `<tr>` 并给 `td` 一个 `data-role`；② 写一个 `readXxx()` 返回 `{ text, state }`；③ 在 `collectAndRender()` 中用 `setCell('xxx', …)` 输出 |

代码组织（`content.js` 内按注释分节）：常量 → 基础工具 → 存储层（`chrome.storage.local` 优先，失败/超时 800ms 回退 `localStorage`，写入双写）→ 样式 → 模板 → 悬浮窗挂载与交互（拖拽 / 折叠 / 关闭）→ 采集器（rAF 计帧、`PerformanceObserver` 长任务、事件循环延迟）→ 采样与渲染 → 启动流程。

---

## 图标

**项目图标待作者提供。** 当前 `icons/` 目录仅有说明文件，两个 manifest 均未引用图标，扩展会显示浏览器的默认占位图标（不会因缺图报错）。图标就绪后放入 `icons/` 并在 manifest 的 `icons` 与 `action.default_icon` 中引用，具体步骤见 [`icons/README.md`](icons/README.md)。

---

## 许可证

[MIT](LICENSE) © marcushu2004
