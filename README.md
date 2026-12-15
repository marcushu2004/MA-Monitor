# MA-Monitor

**English** | [简体中文](README.zh-CN.md)

**MA-Monitor is a browser extension that shows live page performance in a floating HUD**: it pins a small draggable panel to the top-right corner of any web page, refreshes once per second, and reports the page's JS heap usage, main-thread load, FPS, long tasks, event-loop delay, DOM node count, transferred bytes, live download speed and live upload speed — so you can tell at a glance where a page is actually getting stuck.

The panel is **persistent and toggleable**: clicking `×` only hides it, and you can bring it back at any time by **clicking the extension icon in the toolbar** or pressing **Ctrl+Shift+M**, so it never gets lost after being closed.

Everything is plain vanilla JavaScript with **zero dependencies and no build step** — clone the repository and load it straight into your browser.

---

## Features

- **Live HUD**: the panel appears in the top-right corner as soon as a page loads; the sampling cycle is 1 second and metric changes are colour-coded (green / yellow / red) immediately.
- **Nine metrics on one screen**: JS heap, main-thread load, FPS, long tasks (last 30 seconds), event-loop delay, DOM node count, transferred bytes, live download speed and live upload speed.
- **Persistent show/hide toggle**: `×` in the header only hides the panel; click the extension icon or press `Ctrl+Shift+M` (`Command+Shift+M` on macOS) to bring it back instantly, and the state is remembered.
- **Status dot**: the small dot on the left of the header follows main-thread load — green for Idle/Normal, yellow for Busy, red for Stuck.
- **Draggable**: drag anywhere on the header to move the panel; the position is clamped to the viewport and re-clamped after window resizing.
- **Collapsible**: click the header (without dragging) to collapse or expand the metric table.
- **State memory**: position, collapsed state and show/hide state are persisted and restored after a page refresh.
- **Background auto-pause**: sampling stops when the tab goes to the background (`document.hidden`) or the panel is hidden, so the HUD does not disturb what it measures.
- **Style isolation**: the panel lives in a Shadow DOM, so page CSS cannot affect it and it cannot pollute the page (z-index is the maximum value, so page elements cannot cover it).
- **Icons included**: `icons/` ships 16 / 32 / 48 / 128 / 256 px sizes, used by the toolbar and the extensions page.
- **Cross-browser**: the same `content.js` supports Chromium (Chrome / Edge) and Firefox 128+; capability gaps are explicitly shown as `N/A` on the panel instead of fabricated numbers.
- **Bilingual UI**: a `文/A` button in the header switches the interface between Chinese and English instantly, and the choice is remembered.

---

## Screenshots

### Edge
![Edge](docs/screenshots/Edge.png)

### Chrome
![Chrome](docs/screenshots/Chrome.png)

---

## Metrics

| Metric | What it shows | How it is collected | Thresholds |
| --- | --- | --- | --- |
| **JS Heap** | Used JS heap vs. heap limit of the current page — memory pressure and potential leaks | `performance.memory.usedJSHeapSize` and `jsHeapSizeLimit`, shown as `used / limit MB · percent` | yellow ≥60%, red ≥80%; `N/A` when the API is missing |
| **Main Thread** | How busy the main thread is — this extension's equivalent measure of CPU load | The larger of two sources: ① deviation of the average `requestAnimationFrame` frame interval from 16.7 ms; ② total long-task time in the sample cycle divided by the cycle length | <10% Idle, <40% Normal (green), <75% Busy (yellow), ≥75% Stuck (red) |
| **FPS** | Frames rendered per second | Counts `requestAnimationFrame` callbacks within one sample cycle and converts them to frames per second using the elapsed time | yellow <45, red <20 |
| **Long Tasks (30s)** | Number of ≥50 ms blocking tasks in the last 30 seconds and their cumulative blocking time | `PerformanceObserver` listens for `longtask` entries and a 30-second sliding window accumulates `duration - 50 ms` | yellow >150 ms, red >600 ms; `N/A (unsupported)` when unavailable |
| **Loop Delay** | Main-thread scheduling delay — the larger it is, the worse callbacks are queued | Each sample cycle schedules `setTimeout(fn, 0)` and measures the time from scheduling to actual execution | yellow >50 ms, red >200 ms |
| **DOM Nodes** | Total number of DOM elements on the page | `document.getElementsByTagName('*').length` | yellow >3000, red >6000 |
| **Transferred** | Total transfer bytes and entry count of the resources already loaded by the page | Sums `transferSize` over `performance.getEntriesByType('resource')` and shows `size · N items`; when the Resource Timing buffer overflows, drained entries are carried into a running base so the total never resets | display only, no threshold |
| **Download ↓** | Live downstream rate of the current page | Every second it walks `performance.getEntriesByType('resource')`, de-duplicates by `name + startTime` so only entries **newly observed in this sample cycle** are counted, takes `transferSize` (falls back to `encodedBodySize`, then to `decodedBodySize`) and divides the sum by the sample interval | Auto-switches between `B/s` / `KB/s` / `MB/s` (two decimals); `N/A` when Resource Timing is unavailable |
| **Upload ↑** | Live upstream rate of requests issued by page JavaScript | `net_hook.js` hooks `fetch` and `XMLHttpRequest.send` in the page's main world, estimates request-body size and reports it via `postMessage`; `content.js` sums the reports and divides by the sample interval | Auto-switches between `B/s` / `KB/s` / `MB/s` (two decimals); `0.00 B/s` when there are no requests or no reports |

> The sampling cycle is 1000 ms, the long-task window is 30 seconds, and the long-task blocking threshold is 50 ms (the commonly used industry definition).
>
> **What "upload speed" actually covers**: only the **request bodies of `fetch` / `XMLHttpRequest` calls made by page JavaScript** (sizes are estimated per type — string, `URLSearchParams`, `FormData`, `Blob`, `ArrayBuffer`, TypedArray — and `FormData` / `Blob` can only be estimated, so they may differ from the real wire size). It **excludes** the browser's own requests (page navigation, image/script and other resource loads, preloads, native `<form>` submissions, `sendBeacon`, WebSocket upstream) and the extension's own traffic. For the same reason, download speed only covers resources visible through Resource Timing; cross-origin resources without a `Timing-Allow-Origin` header cannot be counted.

---

## Installation

The extension is not published to any store, so it is loaded as an unpacked extension / temporary add-on.

> ⚠️ **First, the two manifests**:
> - `manifest.json` — MV3 manifest for Chromium (Chrome / Edge), with `background` as a `service_worker`.
> - `manifest.firefox.json` — manifest for Firefox, with `background` as `scripts` and `browser_specific_settings.gecko.id` included.
>
> Browsers only read a file named `manifest.json`, so you must rename the files before loading the extension in Firefox (see below).

### Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** in the top-right corner.
3. Click **Load unpacked** and select the project root (the folder containing `manifest.json`).
4. Open or refresh any web page; the MA-Monitor panel appears in the top-right corner.

### Edge

1. Open `edge://extensions`.
2. Turn on **Developer mode** in the left sidebar.
3. Click **Load unpacked** and select the project root.
4. Refresh the page to see the panel.

### Firefox

> Requires **Firefox 128 or newer** (`strict_min_version` is `128.0` in `manifest.firefox.json`). Live upload speed depends on the content script's `world: "MAIN"` capability, which only became available in Firefox 128; older versions fail to load because the manifest is unsupported.

**In Firefox you must first rename `manifest.json` to `manifest.chrome.json`, then rename `manifest.firefox.json` to `manifest.json`.** Then:

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on**.
3. Select the renamed `manifest.json` file (a file, not a folder).
4. Open or refresh a web page to see the panel.

> Temporary add-ons are removed when Firefox restarts and must be loaded again; that is a Firefox restriction on unsigned extensions, not a bug in this extension.
> To switch back to Chrome / Edge, swap the file names again (`manifest.firefox.json` restored, `manifest.chrome.json` renamed back to `manifest.json`).

---

## Usage

- **Move the panel**: drag the header (the bar showing MA-Monitor). The panel is always clamped inside the viewport.
- **Collapse / expand**: click the header (press and release without moving) to toggle the collapsed state; when collapsed only the header remains, saving screen space.
- **Hide the panel**: click `×` on the right of the header. It disappears immediately and the "hidden" state is persisted; hiding is not uninstalling, and you can always bring it back as described in the next section.
- **State memory**: panel position, collapsed state and show/hide state are all persisted (preferring `chrome.storage.local`, falling back to `localStorage`, written to both), and restored automatically the next time a page loads.
- **Auto-pause**: sampling stops when the tab is in the background or the panel is hidden, and resumes when it comes back, so background pages do not keep consuming resources.

---

## Show / Hide Toggle

The previous version wrote a "permanently closed" flag when `×` was clicked, and nothing in the page could bring the panel back except clearing the extension storage by hand — an issue that came up repeatedly. **It is fixed in this version.**

`×` now only means **hide**: the HUD is persistent and toggleable, and there are three ways to bring it back:

| How to restore | What to do | Typical use |
| --- | --- | --- |
| **Click the extension icon** | Click the MA-Monitor icon on the right of the browser toolbar (the icon shows the project logo, tooltip "MA-Monitor: show/hide HUD") | Most obvious, always available |
| **Keyboard shortcut** | `Ctrl+Shift+M` (`Command+Shift+M` on macOS), command name `toggle-hud` | When you do not want to leave the keyboard |
| **Refresh the page** | After a refresh the last recorded state is restored: hidden stays hidden, visible comes back | Keeps your own preference |

How it works:

- `background.js` listens for `action.onClicked` (icon click) and `commands.onCommand` (shortcut); both send `{ type: "MA_MONITOR_TOGGLE" }` to the active tab. Sending fails silently on restricted pages (`chrome://`, the extension stores, tabs where the script was not injected) — no error and no popup.
- `content.js` listens on `runtime.onMessage`, toggles visibility when `MA_MONITOR_TOGGLE` arrives and writes the result back to storage; on page load it reads `enabled` from storage (default `true`, so the panel is visible right after install or upgrade) to decide whether to render.
- The icon and the shortcut are **the same switch**: one press hides a visible panel and shows a hidden one, with no conflict.

> If the shortcut clashes with another extension, change it in `chrome://extensions/shortcuts` (for Firefox: `about:addons` → gear icon → Manage Extension Shortcuts); `suggested_key` in the manifest is only a default suggestion.

---

## Interface Language (文/A)

- **Where**: the `文/A` button sits in the header button group on the right, next to the collapse and hide buttons. It uses a smaller font size than the body text and the same style as the other buttons, so the layout is unchanged.
- **Behaviour**: each click switches the interface between **Chinese and English**. All interface strings are redrawn immediately — no page refresh, no extension reload. The button shows the target-language tooltip: "Switch to English" while the UI is Chinese, "切换到中文" while it is English.
- **What is translated**: the panel title, the nine metric names, every per-metric tooltip, the collapse/expand header hint, the hide button tooltip, and all status text apart from `N/A`. Units (`B/s`, `KB/s`, `MB/s`), metric values and `N/A` are never translated.
- **Persistence**: the choice is stored under the `lang` key (`zh` / `en`) and restored on the next page load. When the key was never set, the default follows `navigator.language`: anything starting with `zh` starts in Chinese, everything else starts in English.
- **Zero side effects**: only text and button attributes change — metric collection, the show/hide toggle, dragging, collapsing and position memory are untouched.

---

## Compatibility

The same `content.js` across three browsers (Chrome / Edge require **111 or newer**, the value of `minimum_chrome_version` in the manifest, because main-world injection relies on `world: "MAIN"`; the Firefox column assumes **128 or newer**, anything below is unsupported):

| Metric | Chrome | Edge | Firefox 128+ |
| --- | --- | --- | --- |
| JS heap | Available (`performance.memory`, a Chromium-only extension API) | Available (same Chromium engine) | **Unavailable**, shows `N/A` (Firefox does not implement `performance.memory`) |
| Main-thread load | Available (frame interval + long-task estimate) | Available | Available (mainly frame-interval based, slightly less precise than Chromium) |
| FPS | Available | Available | Available |
| Long tasks | Available (`longtask` observation) | Available | **Unavailable**, shows `N/A (unsupported)` (Firefox does not provide the `longtask` entry type) |
| Event-loop delay | Available | Available | Available |
| DOM node count | Available | Available | Available |
| Transferred bytes | Available (cross-origin resources are limited by TAO: without `Timing-Allow-Origin` their `transferSize` is 0) | Same as Chrome | Available (same cross-origin `transferSize` limitation) |
| Live download speed | Available (Resource Timing based, using the `transferSize` / `encodedBodySize` / `decodedBodySize` fallback chain) | Same as Chrome | Available (Firefox exposes the same fields; values can be noticeably lower for cross-origin resources without TAO) |
| Live upload speed | Available (`net_hook.js` injected into the main world with `world: "MAIN"` to hook `fetch` / `XHR.send`) | Same as Chrome | Available (needs Firefox 128+, `world: "MAIN"` is supported from 128) |

> Unsupported capabilities always display `N/A`; the panel never substitutes 0 or an estimate, which would be misleading.

---

## Technical Limitations

- **A browser extension cannot read the real CPU usage of a single tab.** OS-level CPU figures are per process, and for security and privacy reasons browsers expose no per-tab or per-renderer CPU data to extensions, and no such interface exists in the `performance` API either.
- MA-Monitor therefore uses **main-thread load** as an equivalent measure: the longer the main thread is occupied by JS execution, style calculation, layout and painting, the longer the frame intervals and the more long tasks are observed, and the higher "Main Thread" reads. It is **not the same unit** as the CPU% in the OS task manager and cannot be compared against it directly.
- The panel reports **the current page's perspective**, not the browser's overall load; other tabs and the browser's own processes are not included.
- Long tasks depend on `PerformanceObserver` supporting `longtask`, which Firefox does not, so that metric is unavailable there.
- `transferSize` of a cross-origin resource is readable only when the server returns `Timing-Allow-Origin`; otherwise it counts as 0, so "Transferred" is understated on sites with many cross-origin resources.
- Browsers keep only the most recent Resource Timing entries (250 by default) and silently drop newer ones once the buffer is full, which would freeze "Transferred" and "Download" on entry-heavy pages. MA-Monitor enlarges the buffer to `RESOURCE_BUFFER_SIZE` entries and, if it still overflows, handles the `resourcetimingbufferfull` event by draining the buffer: the drained bytes and entry counts are carried into a running base and the buffer is cleared, so both metrics keep working. Drained entries are never counted again as download speed.
- The HUD itself consumes a very small amount of resources (one sample per second plus rAF frame counting); on very low-end devices this can be treated as measurement noise.
- Sampling is a **periodic snapshot**, so spikes shorter than one second can be averaged away.
- **Download speed** only covers resource requests visible to Resource Timing. For cross-origin resources without `Timing-Allow-Origin`, `transferSize` is always 0 and the code falls back to `encodedBodySize` / `decodedBodySize`, which approximates the **compressed/decoded size** rather than the real wire size; cache hits can also report `transferSize` 0.
- **Upload speed** only counts request bodies of `fetch` / `XMLHttpRequest` calls made by page JavaScript. `FormData` and `Blob` cannot be measured exactly without reading their contents and are reported as estimates; page navigation, image/script loads, `sendBeacon`, WebSocket upstream, native `<form>` submissions and the browser's own network activity are **all excluded**, so it is clearly smaller than the total upstream traffic shown by the OS or DevTools.
- `net_hook.js` runs in the page's main world and must faithfully pass through the original `fetch` / `XHR` return values, `this` binding and exceptions; if hooking fails it exits silently through `try/catch`, the page's network behaviour is unaffected and upload speed stays at `0.00 B/s`.

---

## Project Structure

```
MA-Monitor/
├── manifest.json           # MV3 manifest for Chromium (Chrome / Edge)
├── manifest.firefox.json   # Firefox 128+ manifest (gecko id: ma-monitor@marcushu2004.github.io)
├── net_hook.js             # Main-world script: hooks fetch / XHR.send to count upstream bytes
├── content.js              # Content script: HUD UI, metric collection and rendering, show/hide toggle
├── background.js           # Background script: icon click and shortcut -> sends MA_MONITOR_TOGGLE
├── icons/
│   ├── icon16.png
│   ├── icon32.png
│   ├── icon48.png
│   ├── icon128.png
│   ├── icon256.png         # Optional, for store listing
│   └── README.md           # Icon notes and how the manifests reference them
├── .gitignore
├── LICENSE                 # MIT
├── README.md               # English documentation (this file)
└── README.zh-CN.md         # Chinese documentation
```

---

## Customization

All tunables live in the "1. Constants" block at the top of `content.js`; save the file and click **Reload** on the extensions page to apply.

| What you want to change | Where |
| --- | --- |
| Refresh interval | `SAMPLE_INTERVAL` in the constants block of `content.js` (default `1000` ms) |
| Long-task window | `LONG_TASK_WINDOW_MS` (default `30000` ms) |
| Long-task blocking threshold | `LONG_TASK_THRESHOLD_MS` (default `50` ms) |
| Ideal frame interval (60 fps) | `IDEAL_FRAME_MS` (default `1000 / 60`) |
| Panel stacking level / default margin | `HOST_Z_INDEX`, `DEFAULT_MARGIN` |
| Storage key prefix | `STORE_PREFIX` (default `pagePerfHud:`; changing it breaks memory of older versions) |
| Interface language key and default | `KEY_LANG` (default `lang`, values `zh` / `en`); when never set, the default follows `navigator.language` |
| UI strings (Chinese / English) | the `I18N` object: `title`, `metrics`, `tips`, `levels`, `foot`, `hideTitle`, `langTitle`, etc. |
| Colours | style definitions: status dot `.dot[data-level="idle" / "normal" / "busy" / "stuck"]`, metric text `td[data-state="ok" / "warn" / "bad" / "na"]` |
| Metric thresholds | inside the readers: `readJsHeap()` (60% / 80%), `readDomCount()` (3000 / 6000), and in `collectAndRender()` the long tasks (150 / 600), FPS (45 / 20), event-loop delay (50 / 200) and main-thread buckets (10 / 40 / 75) |
| Metric labels and order | the `METRIC_KEYS` array plus the `data-role="lbl-…"` cells in the HUD template |
| Adding a metric | ① add a `<tr>` to the template and give the `td` a `data-role`; ② write a `readXxx()` returning `{ text, state }`; ③ output it with `setCell('xxx', …)` in `collectAndRender()`; ④ add the label and tooltip to both `I18N` dictionaries |
| Show/hide shortcut | `commands.toggle-hud.suggested_key` in both manifests (`default` / `mac` for Windows·Linux and macOS) |
| Toggle message name | `MSG_TOGGLE` in `background.js` and `content.js` (default `MA_MONITOR_TOGGLE`); the two must match |
| Network report message name | `NET_MSG_SOURCE` in `net_hook.js` and `content.js` (default `MA_MONITOR_NET`); the two must match |
| Download de-duplication table limit | `MAX_TRACKED_RESOURCES` (default 50000; the baseline is rebuilt beyond that to keep long-lived pages from growing) |
| Resource Timing buffer target | `RESOURCE_BUFFER_SIZE` in the constants block of `content.js` (default 3000; on `resourcetimingbufferfull` the buffer is drained into a running base and cleared, so the metrics never freeze) |
| Speed unit thresholds | `1024` and `MB` inside `formatSpeed()` (base 1024: `KB/s` at ≥1024, `MB/s` at ≥1024×1024) |
| Custom upstream accounting | `sizeOfBody()` and `report()` in `net_hook.js` (change them to account for more request-body types) |

Code organization (`content.js` is sectioned by comments): constants → utilities → storage layer (`chrome.storage.local` first, falling back to `localStorage` after a failure or an 800 ms timeout, written to both) → styles → template → HUD mounting and interaction (drag / collapse / hide / `MA_MONITOR_TOGGLE`) → localisation → collectors (rAF frame counting, `PerformanceObserver` long tasks, event-loop delay) → live network speed (Resource Timing de-duplicated deltas with buffer-overflow draining + `net_hook.js` reports) → sampling and rendering → boot.

`background.js` does only two things: it receives icon clicks (`action.onClicked`) and shortcuts (`commands.onCommand`) and forwards `MA_MONITOR_TOGGLE` to the active tab, failing silently. `net_hook.js` hooks `fetch` and `XMLHttpRequest.prototype.send` in the page's main world and reports each request-body size to `content.js` via `window.postMessage({ source: "MA_MONITOR_NET", up })`, without altering the page's network behaviour.

---

## Icons

**Icons are included in `icons/`.**

| File | Size | Purpose |
| --- | --- | --- |
| [`icons/icon16.png`](icons/icon16.png) | 16×16 | Extensions page, address-bar favicon-sized icon |
| [`icons/icon32.png`](icons/icon32.png) | 32×32 | Windows / HiDPI toolbars |
| [`icons/icon48.png`](icons/icon48.png) | 48×48 | Extensions page list, `about:addons` |
| [`icons/icon128.png`](icons/icon128.png) | 128×128 | Install confirmation, extension details page |
| [`icons/icon256.png`](icons/icon256.png) | 256×256 | Optional store-listing size, not referenced by the manifests |

Both manifests reference the 16 / 32 / 48 / 128 sizes in `icons` (the extension icon) and `action.default_icon` (the toolbar button icon); `action.default_title` is "MA-Monitor: show/hide HUD", so the tooltip appears on hover. See [`icons/README.md`](icons/README.md) for the exact referencing syntax.

To change the icons, replace the PNG files with the same names (square, transparent background recommended) and click **Reload** on the extensions page — no manifest change needed.

---

## License

[MIT](LICENSE) © marcushu2004
