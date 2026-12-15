/**
 * MA-Monitor —— 浏览器页面性能实时监测悬浮窗（内容脚本）
 * ---------------------------------------------------------------------------
 * 纯原生 JavaScript，单文件实现，无任何第三方依赖、无构建步骤。
 * 兼容 Chrome / Edge (MV3) 与 Firefox (MV3)。
 *
 * 显示指标：
 *   1) JS 堆内存（performance.memory，仅 Chromium 系可用）
 *   2) 主线程占用率（rAF 帧间隔 + 长任务累计时长估算）
 *   3) FPS（基于 requestAnimationFrame）
 *   4) 长任务（最近 30 秒的次数与累计阻塞毫秒）
 *   5) 事件循环延迟（setTimeout(0) 漂移）
 *   6) DOM 节点数
 *   7) 本页资源传输量（Resource Timing 的 transferSize 总和）
 *   8) 实时下载速度（Resource Timing 新增条目的传输字节 / 采样间隔）
 *   9) 实时上传速度（页面 JS 发起的 fetch / XHR 请求体字节，由 net_hook.js 上报）
 *
 * 显示与隐藏：
 *   悬浮窗为常驻开关式，可用右下角隐藏按钮、扩展图标点击、快捷键 Ctrl+Shift+M
 *   （macOS 为 Command+Shift+M）切换；状态写入存储，刷新页面后按上次状态恢复。
 *   隐藏后点击扩展图标会通过 background 转发 MA_MONITOR_TOGGLE 消息，立即恢复显示。
 *
 * 重要说明：浏览器扩展（内容脚本）无法获取单个标签页真实的 CPU 占用百分比，
 * 因此本文件用「主线程占用率 / FPS / 长任务阻塞」作为页面负载的等价度量。
 * ---------------------------------------------------------------------------
 */
(function () {
  'use strict';

  /* =======================================================================
   * 0. 防重复注入
   * ===================================================================== */
  var INJECT_FLAG = '__pagePerfHudInjected__';
  try {
    if (window[INJECT_FLAG]) return;
    window[INJECT_FLAG] = true;
  } catch (err) {
    return;
  }

  /* =======================================================================
   * 1. 常量
   * ===================================================================== */
  var SAMPLE_INTERVAL = 1000;          // 采样周期（毫秒）
  var LONG_TASK_WINDOW_MS = 30000;     // 长任务统计窗口（毫秒）
  var LONG_TASK_THRESHOLD_MS = 50;     // 长任务阻塞阈值（毫秒）
  var IDEAL_FRAME_MS = 1000 / 60;      // 60fps 的理想帧间隔
  var MB = 1024 * 1024;
  var HOST_Z_INDEX = 2147483647;
  var STORE_PREFIX = 'pagePerfHud:';
  var KEY_POSITION = 'position';
  var KEY_COLLAPSED = 'collapsed';
  var KEY_ENABLED = 'enabled';         // 悬浮窗常驻开关：true=显示，false=隐藏
  var KEY_LANG = 'lang';               // 界面语言：'zh' | 'en'
  var DEFAULT_MARGIN = 16;
  var MSG_TOGGLE = 'MA_MONITOR_TOGGLE'; // background 转发的显示/隐藏指令
  var NET_MSG_SOURCE = 'MA_MONITOR_NET'; // net_hook.js 上报的标记
  var MAX_TRACKED_RESOURCES = 50000;    // 下载速度去重表的容量上限
  var RESOURCE_BUFFER_SIZE = 3000;      // Resource Timing 缓冲区扩容目标（浏览器默认仅 250，满后新条目被丢弃）

  /* =======================================================================
   * 2. 基础工具
   * ===================================================================== */
  function now() {
    try {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
      }
    } catch (e) { /* ignore */ }
    return Date.now();
  }

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function safeCall(fn, fallback) {
    try {
      var v = fn();
      return v === undefined ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  /**
   * 取扩展 API 命名空间（优先 browser.*，其次 chrome.*）。
   * 两者在 MV3 中语义一致，这里只用于注册 onMessage 监听。
   */
  function getExtensionApi() {
    var api = safeCall(function () {
      if (typeof browser !== 'undefined' && browser && browser.runtime &&
          browser.runtime.onMessage) {
        return browser;
      }
      return null;
    }, null);
    if (api) return api;
    return safeCall(function () {
      if (typeof chrome !== 'undefined' && chrome && chrome.runtime &&
          chrome.runtime.onMessage) {
        return chrome;
      }
      return null;
    }, null);
  }

  /* =======================================================================
   * 3. 存储层（chrome.storage.local 优先，不可用时回退 localStorage）
   * ===================================================================== */
  var hasExtensionStorage = safeCall(function () {
    return typeof chrome !== 'undefined' && !!chrome.storage && !!chrome.storage.local;
  }, false);

  function localGet(key) {
    try {
      var raw = window.localStorage.getItem(STORE_PREFIX + key);
      if (raw === null) return undefined;
      return JSON.parse(raw);
    } catch (e) {
      return undefined;
    }
  }

  function localSet(key, value) {
    try {
      window.localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  /**
   * 读取一个键。任何异常 / 回调失败 / 超时都回退到 localStorage。
   */
  function storageGet(key) {
    return new Promise(function (resolve) {
      var settled = false;

      function done(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }

      function fallback() {
        done(localGet(key));
      }

      if (!hasExtensionStorage) {
        fallback();
        return;
      }

      // 扩展被禁用等极端情况下回调可能永不触发，加超时兜底
      try {
        window.setTimeout(function () { fallback(); }, 800);
      } catch (e) { /* ignore */ }

      try {
        chrome.storage.local.get([STORE_PREFIX + key], function (res) {
          var lastError = null;
          try {
            lastError = chrome.runtime && chrome.runtime.lastError;
          } catch (e) {
            lastError = null;
          }
          if (lastError) {
            fallback();
            return;
          }
          if (res && Object.prototype.hasOwnProperty.call(res, STORE_PREFIX + key)) {
            done(res[STORE_PREFIX + key]);
          } else {
            fallback();
          }
        });
      } catch (e) {
        fallback();
      }
    });
  }

  /**
   * 写入一个键。始终双写 localStorage，保证 storage 不可用时仍有记忆能力。
   */
  function storageSet(key, value) {
    localSet(key, value);
    if (!hasExtensionStorage) return;
    try {
      var payload = {};
      payload[STORE_PREFIX + key] = value;
      chrome.storage.local.set(payload, function () {
        try {
          void (chrome.runtime && chrome.runtime.lastError);
        } catch (e) { /* ignore */ }
      });
    } catch (e) { /* ignore */ }
  }

  /* =======================================================================
   * 4. 运行时状态
   * ===================================================================== */
  var runtime = {
    mounted: false,
    lang: 'zh',             // 界面语言：'zh' | 'en'（boot 时按存储 / navigator.language 解析）
    enabled: true,          // 显示/隐藏开关（持久化到存储）
    collapsed: false,
    running: false,
    rafId: 0,
    timerId: 0,
    observer: null,
    observerReady: false,
    longTaskSupported: false,
    lastFrameTs: 0,
    frameCount: 0,
    frameIntervalSum: 0,
    frameIntervalCount: 0,
    sampleStart: 0,
    longTasks: [],
    loopDelay: NaN,
    // 网速统计
    resourceSeen: null,     // Set：已统计过的资源键（name + startTime）
    upBytes: 0,             // 本周期累计的上行请求体字节
    downBytes: 0,           // 最近一次采样周期内的下行字节
    netHooked: false,       // 是否收到过 net_hook.js 的上报
    transferBase: 0,        // 缓冲区溢出被清空前已累计的传输字节（历史条目基数）
    transferBaseCount: 0    // 缓冲区溢出被清空前已累计的资源条目数
  };

  var ui = {
    host: null,
    shadow: null,
    root: null,
    els: {}
  };

  /* =======================================================================
   * 5. 样式（隔离在 Shadow DOM 内）
   * ===================================================================== */
  var CSS_TEXT = [
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    '.hud {',
    '  width: 252px;',
    '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;',
    '  font-size: 12px;',
    '  line-height: 1.5;',
    '  color: #e8eaed;',
    '  background: rgba(22, 24, 29, 0.93);',
    '  border: 1px solid rgba(255, 255, 255, 0.12);',
    '  border-radius: 8px;',
    '  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);',
    '  overflow: hidden;',
    '  user-select: none;',
    '  -webkit-user-select: none;',
    '}',
    '.hdr {',
    '  display: flex;',
    '  align-items: center;',
    '  gap: 6px;',
    '  padding: 6px 8px;',
    '  background: rgba(255, 255, 255, 0.06);',
    '  cursor: move;',
    '  cursor: grab;',
    '}',
    '.hdr:active { cursor: grabbing; }',
    '.chev {',
    '  flex: 0 0 auto;',
    '  font-size: 9px;',
    '  color: #9aa0a6;',
    '  transition: transform 0.12s ease;',
    '  transform: rotate(90deg);',
    '}',
    '.hud.collapsed .chev { transform: rotate(0deg); }',
    '.dot {',
    '  flex: 0 0 auto;',
    '  width: 8px;',
    '  height: 8px;',
    '  border-radius: 50%;',
    '  background: #6b7280;',
    '}',
    '.dot[data-level="idle"], .dot[data-level="normal"] { background: #4caf50; }',
    '.dot[data-level="busy"] { background: #ffb74d; }',
    '.dot[data-level="stuck"] { background: #ff5252; }',
    '.title {',
    '  flex: 1 1 auto;',
    '  font-weight: 600;',
    '  font-size: 12px;',
    '  letter-spacing: 0.2px;',
    '  white-space: nowrap;',
    '  overflow: hidden;',
    '  text-overflow: ellipsis;',
    '}',
    '.btn {',
    '  flex: 0 0 auto;',
    '  border: 0;',
    '  background: transparent;',
    '  color: #b9bdc4;',
    '  font-size: 14px;',
    '  line-height: 1;',
    '  padding: 0 3px;',
    '  border-radius: 4px;',
    '  cursor: pointer;',
    '  font-family: inherit;',
    '}',
    '.btn:hover { background: rgba(255, 255, 255, 0.14); color: #ffffff; }',
    '.btn-lang { font-size: 10px; font-weight: 600; letter-spacing: 0.2px; padding: 0 2px; }',
    '.body { padding: 6px 8px 7px; }',
    '.hud.collapsed .body { display: none; }',
    'table { width: 100%; border-collapse: collapse; table-layout: fixed; }',
    'th, td { padding: 2px 0; font-size: 11px; font-weight: 400; vertical-align: baseline; }',
    'th { width: 92px; text-align: left; color: #9aa0a6; white-space: nowrap; }',
    'td { text-align: right; color: #e8eaed; font-variant-numeric: tabular-nums; word-break: break-word; }',
    'td[data-state="ok"] { color: #81c784; }',
    'td[data-state="warn"] { color: #ffb74d; }',
    'td[data-state="bad"] { color: #ff5252; }',
    'td[data-state="na"] { color: #7c8288; }',
    '.foot {',
    '  margin-top: 5px;',
    '  padding-top: 4px;',
    '  border-top: 1px solid rgba(255, 255, 255, 0.08);',
    '  font-size: 10px;',
    '  color: #7c8288;',
    '  text-align: center;',
    '  white-space: nowrap;',
    '}'
  ].join('\n');

  var TEMPLATE_HTML = [
    '<div class="hdr" data-role="header">',
    '  <span class="chev" data-role="chev">&#9654;</span>',
    '  <span class="dot" data-role="dot" data-level="idle"></span>',
    '  <span class="title" data-role="title">MA-Monitor</span>',
    '  <button class="btn btn-lang" type="button" data-role="lang" data-no-drag="1" title="">文/A</button>',
    '  <button class="btn" type="button" data-role="hide" data-no-drag="1" title="">&times;</button>',
    '</div>',
    '<div class="body" data-role="body">',
    '  <table>',
    '    <tbody>',
    '      <tr><th data-role="lbl-jsheap"></th><td data-role="jsheap" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-busy"></th><td data-role="busy" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-fps"></th><td data-role="fps" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-longtask"></th><td data-role="longtask" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-loopdelay"></th><td data-role="loopdelay" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-dom"></th><td data-role="dom" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-transfer"></th><td data-role="transfer" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-down"></th><td data-role="down" data-state="na">—</td></tr>',
    '      <tr><th data-role="lbl-up"></th><td data-role="up" data-state="na">—</td></tr>',
    '    </tbody>',
    '  </table>',
    '  <div class="foot" data-role="foot"></div>',
    '</div>'
  ].join('\n');

  /* =======================================================================
   * 5.5 文案（中 / 英双语）
   * ---------------------------------------------------------------------
   * 只翻译界面文案；单位（B/s、KB/s、MB/s、ms、MB、%）、指标数值与 N/A 不翻译。
   * 语言偏好持久化在 lang 键（zh / en）。
   * ===================================================================== */
  var METRIC_KEYS = ['jsheap', 'busy', 'fps', 'longtask', 'loopdelay', 'dom', 'transfer', 'down', 'up'];

  var I18N = {
    zh: {
      title: 'MA-Monitor',
      langLabel: '文/A',
      langTitle: 'Switch to English',
      langAria: '切换到英文界面',
      hideTitle: '隐藏悬浮窗（点击扩展图标或按 Ctrl+Shift+M 可再次显示）',
      hideAria: '隐藏',
      collapseHint: '单击标题栏折叠，按住标题栏可拖拽移动',
      expandHint: '单击标题栏展开，按住标题栏可拖拽移动',
      foot: '估算值 · 每秒刷新 · 图标/Ctrl+Shift+M 开关',
      metrics: {
        jsheap: 'JS 堆内存',
        busy: '主线程占用',
        fps: 'FPS',
        longtask: '长任务(30s)',
        loopdelay: '事件循环延迟',
        dom: 'DOM 节点',
        transfer: '资源传输',
        down: '下载速度 ↓',
        up: '上传速度 ↑'
      },
      tips: {
        jsheap: '已用 JS 堆 / 堆上限（performance.memory）',
        busy: '主线程占用率估算：帧间隔偏离 16.7ms 的程度与本周期长任务占比取较大值',
        fps: '一个采样周期内 requestAnimationFrame 的平均帧率',
        longtask: '最近 30 秒内 ≥50ms 的 Long Task 次数与累计阻塞时长',
        loopdelay: 'setTimeout(0) 从排队到实际执行的延迟',
        dom: '页面 DOM 元素总数',
        transfer: 'Resource Timing 累计传输字节数与资源条目数',
        down: '本采样周期新增资源的下行速率',
        up: '页面 JS 发起的 fetch / XHR 请求体上行速率'
      },
      levels: { idle: '空闲', normal: '正常', busy: '繁忙', stuck: '卡死' },
      longtaskCount: function (n, ms) { return n + ' 次 · ' + ms + ' ms'; },
      longtaskUnsupported: 'N/A（不支持）',
      transferCount: function (n) { return ' · ' + n + ' 项'; }
    },
    en: {
      title: 'MA-Monitor',
      langLabel: '文/A',
      langTitle: '切换到中文',
      langAria: 'Switch to Chinese',
      hideTitle: 'Hide HUD (click the extension icon or press Ctrl+Shift+M to show it again)',
      hideAria: 'Hide',
      collapseHint: 'Click the header to collapse; drag the header to move',
      expandHint: 'Click the header to expand; drag the header to move',
      foot: 'Estimates · 1s refresh · icon / Ctrl+Shift+M toggles',
      metrics: {
        jsheap: 'JS Heap',
        busy: 'Main Thread',
        fps: 'FPS',
        longtask: 'Long Tasks (30s)',
        loopdelay: 'Loop Delay',
        dom: 'DOM Nodes',
        transfer: 'Transferred',
        down: 'Download ↓',
        up: 'Upload ↑'
      },
      tips: {
        jsheap: 'Used JS heap / heap limit (performance.memory)',
        busy: 'Estimated main-thread usage: the larger of frame-interval deviation from 16.7ms and long-task share',
        fps: 'Average requestAnimationFrame rate within one sample cycle',
        longtask: 'Count and total blocking time of Long Tasks ≥50ms in the last 30 seconds',
        loopdelay: 'Delay of setTimeout(0) from scheduling to actual execution',
        dom: 'Total number of DOM elements on the page',
        transfer: 'Cumulative bytes and entry count reported by Resource Timing',
        down: 'Downstream rate of resources newly observed in this sample cycle',
        up: 'Upstream rate of request bodies sent by page fetch / XHR'
      },
      levels: { idle: 'Idle', normal: 'Normal', busy: 'Busy', stuck: 'Stuck' },
      longtaskCount: function (n, ms) { return n + ' · ' + ms + ' ms'; },
      longtaskUnsupported: 'N/A (unsupported)',
      transferCount: function (n) { return ' · ' + n + (n === 1 ? ' item' : ' items'); }
    }
  };

  /** 当前语言文案包（异常时回退中文，保证永不缺项） */
  function langDict() {
    var d = I18N[runtime.lang];
    return d || I18N.zh;
  }

  /** 归一化语言值：zh* -> zh，en* -> en，其余返回 null */
  function normalizeLang(value) {
    var s = String(value === undefined || value === null ? '' : value).toLowerCase();
    if (s.indexOf('zh') === 0) return 'zh';
    if (s.indexOf('en') === 0) return 'en';
    return null;
  }

  /** 从未设置过语言时：navigator.language 以 zh 开头判为中文，其余一律英文 */
  function detectDefaultLang() {
    var nav = safeCall(function () {
      if (navigator.language) return navigator.language;
      var list = navigator.languages;
      if (list && list.length) return list[0];
      return '';
    }, '');
    return normalizeLang(nav) === 'zh' ? 'zh' : 'en';
  }

  /** 标题栏 hover 提示随折叠状态切换 */
  function syncHeaderHint() {
    try {
      if (!ui.els.header) return;
      var d = langDict();
      ui.els.header.setAttribute('title', runtime.collapsed ? d.expandHint : d.collapseHint);
    } catch (e) { /* ignore */ }
  }

  /** 按当前语言重绘全部静态文案（标题、指标名、hover 提示、按钮 title、页脚） */
  function applyLangTexts() {
    var d = langDict();
    try {
      if (ui.els.title) ui.els.title.textContent = d.title;
      if (ui.els.foot) ui.els.foot.textContent = d.foot;
      if (ui.els.hide) {
        ui.els.hide.setAttribute('title', d.hideTitle);
        ui.els.hide.setAttribute('aria-label', d.hideAria);
      }
      if (ui.els.lang) {
        ui.els.lang.textContent = d.langLabel;
        ui.els.lang.setAttribute('title', d.langTitle);
        ui.els.lang.setAttribute('aria-label', d.langAria);
      }
      for (var i = 0; i < METRIC_KEYS.length; i++) {
        var k = METRIC_KEYS[i];
        var label = ui.els['lbl-' + k];
        if (label) {
          label.textContent = d.metrics[k];
          label.setAttribute('title', d.tips[k]);
        }
      }
      syncHeaderHint();
    } catch (e) { /* ignore */ }
  }

  /**
   * 切换语言：持久化 + 立即重绘（含依赖状态文案的指标单元格），不刷新页面。
   * 只影响文案层，不触碰采集、显隐、拖拽、折叠与位置记忆逻辑。
   */
  function setLang(lang, persist) {
    var next = normalizeLang(lang) || detectDefaultLang();
    runtime.lang = next;
    if (persist) storageSet(KEY_LANG, next);
    applyLangTexts();
    if (runtime.mounted && runtime.enabled) {
      try { collectAndRender(); } catch (e) { /* ignore */ }
    }
    return next;
  }

  function toggleLang() {
    return setLang(runtime.lang === 'zh' ? 'en' : 'zh', true);
  }

  /* =======================================================================
   * 6. 视图层
   * ===================================================================== */
  function setCell(role, text, state) {
    var el = ui.els[role];
    if (!el) return;
    try {
      if (el.textContent !== text) el.textContent = text;
      // state 为空字符串表示"无状态"，移除属性以使用默认颜色
      if (typeof state === 'string') {
        if (state) {
          if (el.getAttribute('data-state') !== state) el.setAttribute('data-state', state);
        } else if (el.hasAttribute('data-state')) {
          el.removeAttribute('data-state');
        }
      }
    } catch (e) { /* ignore */ }
  }

  function setLevel(level) {
    var dot = ui.els.dot;
    if (!dot) return;
    try {
      if (dot.getAttribute('data-level') !== level) dot.setAttribute('data-level', level);
    } catch (e) { /* ignore */ }
  }

  function mount() {
    if (runtime.mounted) return ensureAttached();

    var host = document.createElement('div');
    host.id = 'page-perf-hud-host';
    // 用 all:initial 阻断宿主页面对本元素的影响；后续属性覆盖定位需求
    host.setAttribute(
      'style',
      'all:initial;display:block;position:fixed;left:0;top:0;margin:0;padding:0;border:0;' +
      'z-index:' + HOST_Z_INDEX + ';opacity:0;transition:opacity .12s ease;'
    );

    var shadow = null;
    try {
      shadow = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null;
    } catch (e) {
      shadow = null;
    }

    // Shadow DOM 不可用时直接放弃注入，避免样式污染宿主页面
    if (!shadow) return false;

    try {
      var styleEl = document.createElement('style');
      styleEl.textContent = CSS_TEXT;
      shadow.appendChild(styleEl);

      var root = document.createElement('div');
      root.className = 'hud';
      root.innerHTML = TEMPLATE_HTML;
      shadow.appendChild(root);

      ui.root = root;
      var nodes = shadow.querySelectorAll('[data-role]');
      for (var i = 0; i < nodes.length; i++) {
        var role = nodes[i].getAttribute('data-role');
        if (role) ui.els[role] = nodes[i];
      }
      // 文案必须在挂载到页面之前按当前语言填好，避免首帧出现空标签
      applyLangTexts();

      var container = document.body || document.documentElement;
      if (!container) return false;
      container.appendChild(host);
    } catch (e) {
      return false;
    }

    ui.host = host;
    ui.shadow = shadow;
    runtime.mounted = true;

    bindInteractions();
    applyDefaultPosition();
    return true;
  }

  /**
   * 保证宿主节点仍然挂在文档上（页面替换 body 或宿主节点被删时可自动补挂）。
   */
  function ensureAttached() {
    try {
      if (!ui.host) return false;
      var container = document.body || document.documentElement;
      if (!container) return false;
      if (ui.host.parentNode !== container) container.appendChild(ui.host);
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyDefaultPosition() {
    var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
    var w = rect ? rect.width : 252;
    var h = rect ? rect.height : 160;
    var vw = safeCall(function () { return window.innerWidth; }, 1280) || 1280;
    var pos = clampPosition(vw - w - DEFAULT_MARGIN, DEFAULT_MARGIN + 8, w, h);
    placeAt(pos.left, pos.top);
  }

  function placeAt(left, top) {
    try {
      ui.host.style.left = Math.round(left) + 'px';
      ui.host.style.top = Math.round(top) + 'px';
    } catch (e) { /* ignore */ }
  }

  function clampPosition(left, top, width, height) {
    var vw = safeCall(function () {
      return window.innerWidth || document.documentElement.clientWidth || 0;
    }, 0);
    var vh = safeCall(function () {
      return window.innerHeight || document.documentElement.clientHeight || 0;
    }, 0);
    var maxLeft = Math.max(0, vw - (isNum(width) ? width : 0));
    var maxTop = Math.max(0, vh - (isNum(height) ? height : 0));
    var l = isNum(left) ? left : 0;
    var t = isNum(top) ? top : 0;
    return {
      left: Math.min(Math.max(0, l), maxLeft),
      top: Math.min(Math.max(0, t), maxTop)
    };
  }

  function clampCurrentPosition() {
    var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
    if (!rect) return;
    var inlineLeft = parseFloat(ui.host.style ? ui.host.style.left : '');
    var inlineTop = parseFloat(ui.host.style ? ui.host.style.top : '');
    var pos = clampPosition(
      isNum(inlineLeft) ? inlineLeft : rect.left,
      isNum(inlineTop) ? inlineTop : rect.top,
      rect.width,
      rect.height
    );
    placeAt(pos.left, pos.top);
  }

  function savePosition() {
    var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
    var w = rect ? rect.width : 252;
    var h = rect ? rect.height : 160;
    // 优先使用自己写入的 inline left/top（不受 transform 等外部因素影响）
    var left = parseFloat(ui.host && ui.host.style ? ui.host.style.left : '');
    var top = parseFloat(ui.host && ui.host.style ? ui.host.style.top : '');
    if (!isNum(left)) left = rect ? rect.left : 0;
    if (!isNum(top)) top = rect ? rect.top : 0;
    var pos = clampPosition(left, top, w, h);
    storageSet(KEY_POSITION, { left: Math.round(pos.left), top: Math.round(pos.top) });
  }

  function applyCollapsed(collapsed, persist) {
    runtime.collapsed = !!collapsed;
    try {
      if (ui.root) {
        if (runtime.collapsed) ui.root.classList.add('collapsed');
        else ui.root.classList.remove('collapsed');
      }
    } catch (e) { /* ignore */ }
    if (persist) storageSet(KEY_COLLAPSED, runtime.collapsed);
    // 折叠状态变化后同步标题栏提示文案
    syncHeaderHint();
    // 展开后尺寸变大，需要重新约束在视口内
    clampCurrentPosition();
  }

  /* =======================================================================
   * 7. 交互（拖拽 / 折叠 / 关闭）
   * ===================================================================== */
  function bindInteractions() {
    var header = ui.els.header;
    if (!header) return;

    var GLOBAL_OPTS = { capture: true, passive: false };
    var dragState = {
      active: false,
      moved: false,
      pointerId: -1,
      startX: 0,
      startY: 0,
      startLeft: 0,
      startTop: 0,
      width: 0,
      height: 0
    };

    function onDragStart(e) {
      try {
        if (typeof e.button === 'number' && e.button !== 0) return;
        var target = e.target;
        if (target && typeof target.closest === 'function' && target.closest('[data-no-drag]')) return;

        var rect = ui.host.getBoundingClientRect();
        // 起始坐标优先取自己写入的 inline left/top，避免页面的 transform 等影响 rect 取值
        var inlineLeft = parseFloat(ui.host.style ? ui.host.style.left : '');
        var inlineTop = parseFloat(ui.host.style ? ui.host.style.top : '');
        dragState.active = true;
        dragState.moved = false;
        dragState.pointerId = typeof e.pointerId === 'number' ? e.pointerId : -1;
        dragState.startX = e.clientX;
        dragState.startY = e.clientY;
        dragState.startLeft = isNum(inlineLeft) ? inlineLeft : rect.left;
        dragState.startTop = isNum(inlineTop) ? inlineTop : rect.top;
        dragState.width = rect.width;
        dragState.height = rect.height;

        try {
          if (ui.host.setPointerCapture && dragState.pointerId >= 0) {
            ui.host.setPointerCapture(dragState.pointerId);
          }
        } catch (err) { /* ignore */ }

        attachGlobal();
        if (e.cancelable) e.preventDefault();
      } catch (err) { /* ignore */ }
    }

    function onDragMove(e) {
      if (!dragState.active) return;
      try {
        var dx = e.clientX - dragState.startX;
        var dy = e.clientY - dragState.startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) dragState.moved = true;
        var pos = clampPosition(
          dragState.startLeft + dx,
          dragState.startTop + dy,
          dragState.width,
          dragState.height
        );
        placeAt(pos.left, pos.top);
        if (e.cancelable) e.preventDefault();
      } catch (err) { /* ignore */ }
    }

    function onDragEnd(e) {
      if (!dragState.active) return;
      var cancelled = !!(e && e.type === 'pointercancel');
      dragState.active = false;
      detachGlobal();
      try {
        if (ui.host.releasePointerCapture && dragState.pointerId >= 0 &&
            ui.host.hasPointerCapture && ui.host.hasPointerCapture(dragState.pointerId)) {
          ui.host.releasePointerCapture(dragState.pointerId);
        }
      } catch (err) { /* ignore */ }
      dragState.pointerId = -1;

      if (dragState.moved || cancelled) {
        // 发生过位移：保存位置
        savePosition();
      } else {
        // 未发生位移的按下-抬起视为点击标题栏：切换折叠
        applyCollapsed(!runtime.collapsed, true);
      }
    }

    // 全局监听只在拖拽期间挂载，平时对页面零干扰
    function attachGlobal() {
      window.addEventListener('pointermove', onDragMove, GLOBAL_OPTS);
      window.addEventListener('pointerup', onDragEnd, GLOBAL_OPTS);
      window.addEventListener('pointercancel', onDragEnd, GLOBAL_OPTS);
    }

    function detachGlobal() {
      window.removeEventListener('pointermove', onDragMove, GLOBAL_OPTS);
      window.removeEventListener('pointerup', onDragEnd, GLOBAL_OPTS);
      window.removeEventListener('pointercancel', onDragEnd, GLOBAL_OPTS);
    }

    header.addEventListener('pointerdown', onDragStart, false);

    // 兜底：极老环境无 Pointer Events 时用鼠标事件拖拽
    if (typeof window.PointerEvent === 'undefined') {
      header.addEventListener('mousedown', function (e) {
        var startX = e.clientX;
        var startY = e.clientY;
        var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
        var left = rect ? rect.left : 0;
        var top = rect ? rect.top : 0;
        var w = rect ? rect.width : 252;
        var h = rect ? rect.height : 160;

        function mm(ev) {
          var pos = clampPosition(left + (ev.clientX - startX), top + (ev.clientY - startY), w, h);
          placeAt(pos.left, pos.top);
        }
        function mu() {
          document.removeEventListener('mousemove', mm, true);
          document.removeEventListener('mouseup', mu, true);
          savePosition();
        }
        document.addEventListener('mousemove', mm, true);
        document.addEventListener('mouseup', mu, true);
      }, false);
    }

    var hideBtn = ui.els.hide;
    if (hideBtn) {
      hideBtn.addEventListener('click', function (e) {
        try {
          e.stopPropagation();
          e.preventDefault();
        } catch (err) { /* ignore */ }
        setEnabled(false, true);
      }, false);
      // 阻止隐藏按钮上的按下事件触发折叠逻辑
      hideBtn.addEventListener('pointerdown', function (e) {
        try { e.stopPropagation(); } catch (err) { /* ignore */ }
      }, false);
    }

    // 语言切换按钮：点击在中 / 英之间切换，仅重绘文案，不影响采集与显隐
    var langBtn = ui.els.lang;
    if (langBtn) {
      langBtn.addEventListener('click', function (e) {
        try {
          e.stopPropagation();
          e.preventDefault();
        } catch (err) { /* ignore */ }
        toggleLang();
      }, false);
      langBtn.addEventListener('pointerdown', function (e) {
        try { e.stopPropagation(); } catch (err) { /* ignore */ }
      }, false);
    }

    // 视口尺寸变化时约束位置（节流）
    var resizeTimer = 0;
    window.addEventListener('resize', function () {
      if (resizeTimer) return;
      resizeTimer = window.setTimeout(function () {
        resizeTimer = 0;
        clampCurrentPosition();
      }, 200);
    }, false);
  }

  /**
   * 显示 / 隐藏开关（常驻、可恢复）。
   * persist = true 时把状态写入存储，刷新页面后按上次状态恢复。
   * 隐藏只是不再渲染并暂停采集，不会「永久不再显示」，因此随时可恢复。
   */
  function setEnabled(enabled, persist) {
    var on = !!enabled;
    runtime.enabled = on;

    if (persist) storageSet(KEY_ENABLED, on);

    if (on) {
      if (!mount()) return false;
      ensureAttached();
      try {
        if (ui.host) {
          ui.host.style.display = 'block';
          ui.host.style.opacity = '1';
        }
      } catch (e) { /* ignore */ }
      // 恢复显示时重置计数器，避免把隐藏期间的流量算进第一个采样周期
      resetNetCounters();
      try {
        document.addEventListener('visibilitychange', onVisibilityChange, false);
      } catch (e) { /* ignore */ }
      if (!document.hidden) startCollect();
    } else {
      stopCollect();
      try {
        if (ui.host) ui.host.style.display = 'none';
      } catch (e) { /* ignore */ }
      try {
        document.removeEventListener('visibilitychange', onVisibilityChange, false);
      } catch (e) { /* ignore */ }
    }

    return on;
  }

  /** 在显示与隐藏之间切换，返回切换后的可见状态 */
  function toggleHud() {
    return setEnabled(!runtime.enabled, true);
  }

  /* =======================================================================
   * 8. 采集器
   * ===================================================================== */
  function rafLoop(ts) {
    if (!runtime.running) return;
    try {
      var t = isNum(ts) ? ts : now();
      if (runtime.lastFrameTs > 0) {
        var delta = t - runtime.lastFrameTs;
        if (delta > 0 && delta < 10000) {
          runtime.frameIntervalSum += delta;
          runtime.frameIntervalCount++;
        }
      }
      runtime.lastFrameTs = t;
      runtime.frameCount++;
      runtime.rafId = window.requestAnimationFrame(rafLoop);
    } catch (e) {
      runtime.rafId = 0;
    }
  }

  function startObserver() {
    if (runtime.observerReady) return;
    runtime.observerReady = true;

    var supported = safeCall(function () {
      if (typeof PerformanceObserver !== 'function') return false;
      var types = PerformanceObserver.supportedEntryTypes;
      if (!types || typeof types.indexOf !== 'function') return true; // 老实现无该属性，先尝试注册
      return types.indexOf('longtask') !== -1;
    }, false);

    if (!supported) {
      runtime.longTaskSupported = false;
      return;
    }

    try {
      runtime.observer = new PerformanceObserver(function (list) {
        try {
          var entries = list.getEntries();
          for (var i = 0; i < entries.length; i++) {
            var entry = entries[i];
            var duration = isNum(entry.duration) ? entry.duration : 0;
            var start = isNum(entry.startTime) ? entry.startTime : now();
            runtime.longTasks.push({
              start: start,
              duration: duration,
              blocking: Math.max(0, duration - LONG_TASK_THRESHOLD_MS)
            });
          }
        } catch (e) { /* ignore */ }
      });

      try {
        runtime.observer.observe({ type: 'longtask', buffered: true });
      } catch (e1) {
        // 不支持 type/buffered 选项的实现（含不支持 longtask 的 Firefox）
        runtime.observer.observe({ entryTypes: ['longtask'] });
      }
      runtime.longTaskSupported = true;
    } catch (e) {
      runtime.observer = null;
      runtime.longTaskSupported = false;
    }
  }

  function measureLoopDelay() {
    try {
      var start = now();
      window.setTimeout(function () {
        try {
          runtime.loopDelay = Math.max(0, now() - start);
        } catch (e) { /* ignore */ }
      }, 0);
    } catch (e) { /* ignore */ }
  }

  function startCollect() {
    if (runtime.running) return;
    runtime.running = true;
    runtime.lastFrameTs = 0;
    runtime.frameCount = 0;
    runtime.frameIntervalSum = 0;
    runtime.frameIntervalCount = 0;
    runtime.sampleStart = now();
    runtime.loopDelay = NaN;

    // 网速计数器随采集周期起点一起重置，避免上一周期的残留字节被计入
    resetNetCounters();

    startObserver();

    try {
      if (typeof window.requestAnimationFrame === 'function') {
        runtime.rafId = window.requestAnimationFrame(rafLoop);
      }
    } catch (e) {
      runtime.rafId = 0;
    }

    try {
      runtime.timerId = window.setInterval(collectAndRender, SAMPLE_INTERVAL);
    } catch (e) {
      runtime.timerId = 0;
    }

    measureLoopDelay();
  }

  function stopCollect() {
    runtime.running = false;
    try {
      if (runtime.rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(runtime.rafId);
      }
    } catch (e) { /* ignore */ }
    runtime.rafId = 0;
    try {
      if (runtime.timerId) window.clearInterval(runtime.timerId);
    } catch (e) { /* ignore */ }
    runtime.timerId = 0;
  }

  /* =======================================================================
   * 9. 采样 + 渲染
   * ===================================================================== */
  function readJsHeap() {
    return safeCall(function () {
      var mem = performance.memory;
      if (!mem) return { text: 'N/A', state: 'na' };
      var used = mem.usedJSHeapSize;
      var limit = mem.jsHeapSizeLimit;
      if (!isNum(used) || !isNum(limit) || limit <= 0) return { text: 'N/A', state: 'na' };
      var usedMB = used / MB;
      var limitMB = limit / MB;
      var pct = (used / limit) * 100;
      var state = pct >= 80 ? 'bad' : (pct >= 60 ? 'warn' : 'ok');
      return {
        text: usedMB.toFixed(1) + ' / ' + limitMB.toFixed(0) + ' MB · ' + pct.toFixed(1) + '%',
        state: state
      };
    }, { text: 'N/A', state: 'na' });
  }

  function readTransfer() {
    return safeCall(function () {
      if (typeof performance.getEntriesByType !== 'function') return { text: 'N/A', state: 'na' };
      var entries = performance.getEntriesByType('resource') || [];
      // 总量 = 溢出前已清空的历史基数 + 当前缓冲区内的条目
      var total = isNum(runtime.transferBase) ? runtime.transferBase : 0;
      var count = isNum(runtime.transferBaseCount) ? runtime.transferBaseCount : 0;
      for (var i = 0; i < entries.length; i++) {
        var size = entries[i] && entries[i].transferSize;
        if (isNum(size)) total += size;
      }
      count += entries.length;
      var mb = total / MB;
      var text = mb >= 1 ? mb.toFixed(2) + ' MB' : (total / 1024).toFixed(0) + ' KB';
      return { text: text + langDict().transferCount(count), state: '' };
    }, { text: 'N/A', state: 'na' });
  }

  /* -----------------------------------------------------------------------
   * g2) 实时上下行速度
   * --------------------------------------------------------------------- */

  function ensureSeenSet() {
    if (!runtime.resourceSeen) {
      runtime.resourceSeen = safeCall(function () { return new Set(); }, null);
    }
    return runtime.resourceSeen;
  }

  function resourceKey(entry) {
    try {
      return String(entry.name) + '|' + String(entry.startTime);
    } catch (e) {
      return '';
    }
  }

  function entryBytes(entry) {
    var size = isNum(entry.transferSize) ? entry.transferSize : 0;
    if (size === 0 && isNum(entry.encodedBodySize)) size = entry.encodedBodySize;
    if (size === 0 && isNum(entry.decodedBodySize)) size = entry.decodedBodySize;
    return size > 0 ? size : 0;
  }

  /**
   * 把当前已有的资源条目全部标记为「已统计」，首次采样不会把历史资源算成瞬时下载速度。
   */
  function initDownloadBaseline() {
    var seen = ensureSeenSet();
    if (!seen) return;
    safeCall(function () {
      if (typeof performance.getEntriesByType !== 'function') return;
      var entries = performance.getEntriesByType('resource') || [];
      for (var i = 0; i < entries.length; i++) {
        var key = resourceKey(entries[i]);
        if (key) seen.add(key);
      }
    }, null);
  }

  /**
   * 统计本采样周期内「新增」资源条目的传输字节数。
   * 返回 null 表示 Resource Timing 不可用。
   */
  function collectDownloadBytes() {
    var seen = ensureSeenSet();
    if (!seen) return null;

    return safeCall(function () {
      if (typeof performance.getEntriesByType !== 'function') return null;
      var entries = performance.getEntriesByType('resource');
      if (!entries || typeof entries.length !== 'number') return null;

      // 极端长页面保护：去重表过大时重建基线，避免内存无限增长
      if (seen.size > MAX_TRACKED_RESOURCES && entries.length < seen.size / 2) {
        seen.clear();
      }

      var total = 0;
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        if (!entry) continue;
        var key = resourceKey(entry);
        if (!key) continue;
        if (seen.has(key)) continue;
        seen.add(key);
        total += entryBytes(entry);
      }
      return total;
    }, null);
  }

  /**
   * Resource Timing 缓冲区溢出处理。
   * 浏览器默认只保留最近 250 条资源条目，满后新条目被丢弃，
   * 「资源传输 / 下载速度」会因此静默失效。溢出事件触发时，
   * 把缓冲区内的条目累计进历史基数（不并入本周期下载速度）并清空缓冲区，
   * 让缓冲区重新开始积累，两个指标因此在资源密集页面上持续可用。
   */
  function drainResourceBuffer() {
    return safeCall(function () {
      if (typeof performance.getEntriesByType !== 'function') return;
      var entries = performance.getEntriesByType('resource') || [];
      var seen = ensureSeenSet();
      for (var i = 0; i < entries.length; i++) {
        var size = entries[i] && entries[i].transferSize;
        if (isNum(size)) runtime.transferBase += size;
        if (seen) seen.add(resourceKey(entries[i]));
      }
      runtime.transferBaseCount += entries.length;
      if (typeof performance.clearResourceTimings === 'function') {
        performance.clearResourceTimings();
      }
    });
  }

  /**
   * 初始化 Resource Timing 监控：尽量扩容缓冲区降低溢出频率，
   * 并监听溢出事件做兜底清空（事件在部分实现上派发到 window、
   * 部分到 performance 对象，两处都监听）。
   */
  function initResourceTiming() {
    safeCall(function () {
      if (typeof performance.setResourceTimingBufferSize === 'function') {
        performance.setResourceTimingBufferSize(RESOURCE_BUFFER_SIZE);
      }
    });
    var handler = function () { drainResourceBuffer(); };
    try {
      window.addEventListener('resourcetimingbufferfull', handler, false);
    } catch (e) { /* ignore */ }
    try {
      if (typeof performance !== 'undefined' && performance &&
          typeof performance.addEventListener === 'function') {
        performance.addEventListener('resourcetimingbufferfull', handler, false);
      }
    } catch (e) { /* ignore */ }
  }

  function resetNetCounters() {
    runtime.upBytes = 0;
    runtime.downBytes = 0;
    var seen = ensureSeenSet();
    if (seen && typeof seen.clear === 'function') safeCall(function () { seen.clear(); }, null);
    initDownloadBaseline();
  }

  /** 把「字节 / 采样间隔」格式化为 B/s、KB/s、MB/s（保留两位小数） */
  function formatSpeed(bytes, elapsedMs) {
    if (!isNum(bytes) || bytes < 0) return { text: 'N/A', state: 'na' };
    var secs = isNum(elapsedMs) && elapsedMs > 0 ? elapsedMs / 1000 : SAMPLE_INTERVAL / 1000;
    var bps = bytes / secs;
    if (!isNum(bps) || bps < 0) return { text: 'N/A', state: 'na' };
    var text;
    if (bps >= MB) {
      text = (bps / MB).toFixed(2) + ' MB/s';
    } else if (bps >= 1024) {
      text = (bps / 1024).toFixed(2) + ' KB/s';
    } else {
      text = bps.toFixed(2) + ' B/s';
    }
    return { text: text, state: '' };
  }

  /** net_hook.js（主世界）通过 postMessage 上报的上行字节 */
  function onNetMessage(event) {
    try {
      if (!runtime.enabled) return;
      if (!event || event.source !== window) return;
      var data = event.data;
      if (!data || typeof data !== 'object') return;
      if (data.source !== NET_MSG_SOURCE) return;
      var up = data.up;
      if (!isNum(up) || up <= 0) return;
      runtime.netHooked = true;
      runtime.upBytes += up;
      if (runtime.upBytes > 1e12) runtime.upBytes = 0; // 异常值保护
    } catch (e) { /* ignore */ }
  }

  /** 接收 background 转发的显示/隐藏指令 */
  function onRuntimeMessage(message, sender, sendResponse) {
    try {
      if (!message || message.type !== MSG_TOGGLE) return;
      var visible = toggleHud();
      try {
        if (typeof sendResponse === 'function') sendResponse({ ok: true, enabled: visible });
      } catch (e) { /* ignore */ }
    } catch (e) { /* ignore */ }
  }

  function registerMessageListener() {
    var api = getExtensionApi();
    if (!api) return;
    try {
      api.runtime.onMessage.addListener(onRuntimeMessage);
    } catch (e) { /* ignore */ }
  }

  function readDomCount() {
    return safeCall(function () {
      var n = document.getElementsByTagName('*').length;
      if (!isNum(n)) return { text: 'N/A', state: 'na' };
      var state = n > 6000 ? 'bad' : (n > 3000 ? 'warn' : '');
      return { text: String(n), state: state };
    }, { text: 'N/A', state: 'na' });
  }

  function collectAndRender() {
    if (!runtime.mounted || !runtime.enabled) return;

    // 每个采样周期确认宿主节点仍在文档上：页面替换 body 或移除节点后自动补挂
    ensureAttached();

    var t = now();
    var elapsedMs = t - runtime.sampleStart;
    if (!isNum(elapsedMs) || elapsedMs <= 0) elapsedMs = SAMPLE_INTERVAL;

    /* ---------- a) JS 堆内存 ---------- */
    var heap = readJsHeap();
    setCell('jsheap', heap.text, heap.state);

    /* ---------- c) FPS ---------- */
    var fps = runtime.frameCount > 0 ? (runtime.frameCount * 1000) / elapsedMs : NaN;
    var frameCountSnapshot = runtime.frameCount;

    /* ---------- d) 长任务（最近 30 秒窗口） ---------- */
    var cutoff = t - LONG_TASK_WINDOW_MS;
    var kept = [];
    var blockingTotal = 0;
    for (var i = 0; i < runtime.longTasks.length; i++) {
      var lt = runtime.longTasks[i];
      if (lt.start >= cutoff) {
        kept.push(lt);
        blockingTotal += lt.blocking;
      }
    }
    runtime.longTasks = kept;

    if (runtime.longTaskSupported) {
      var ltState = kept.length > 0 ? (blockingTotal > 600 ? 'bad' : (blockingTotal > 150 ? 'warn' : 'ok')) : 'ok';
      setCell('longtask', langDict().longtaskCount(kept.length, blockingTotal.toFixed(0)), ltState);
    } else {
      setCell('longtask', langDict().longtaskUnsupported, 'na');
    }

    /* ---------- b) 主线程占用率（估算） ---------- */
    var avgFrame = runtime.frameIntervalCount > 0 ? runtime.frameIntervalSum / runtime.frameIntervalCount : NaN;
    var frameBusy = 0;
    var hasFrameData = isNum(avgFrame) && avgFrame > 0;
    if (hasFrameData) {
      // 帧间隔越接近 16.7ms 越空闲；间隔被拉长说明主线程被占用
      frameBusy = Math.max(0, 1 - Math.min(1, IDEAL_FRAME_MS / avgFrame));
    }

    var longInSample = 0;
    for (var j = 0; j < kept.length; j++) {
      if (kept[j].start >= runtime.sampleStart) longInSample += kept[j].duration;
    }
    var longBusy = Math.min(1, longInSample / elapsedMs);

    var busyPercent = NaN;
    if (hasFrameData || runtime.longTaskSupported) {
      busyPercent = Math.min(100, Math.max(frameBusy, longBusy) * 100);
    }
    // 一个采样周期内一帧都没有（且页面可见）说明主线程被完全阻塞
    var hidden = safeCall(function () { return !!document.hidden; }, false);
    if (!hidden && frameCountSnapshot === 0 && elapsedMs >= 500) busyPercent = 100;

    if (isNum(busyPercent)) {
      var level, busyState;
      if (busyPercent < 10) {
        level = 'idle'; busyState = 'ok';
      } else if (busyPercent < 40) {
        level = 'normal'; busyState = 'ok';
      } else if (busyPercent < 75) {
        level = 'busy'; busyState = 'warn';
      } else {
        level = 'stuck'; busyState = 'bad';
      }
      var levelText = langDict().levels[level] || level;
      setCell('busy', busyPercent.toFixed(0) + '% · ' + levelText, busyState);
      setLevel(level);
    } else {
      setCell('busy', 'N/A', 'na');
      setLevel('idle');
    }

    if (isNum(fps)) {
      var fpsState = fps < 20 ? 'bad' : (fps < 45 ? 'warn' : 'ok');
      setCell('fps', fps.toFixed(0), fpsState);
    } else {
      setCell('fps', 'N/A', 'na');
    }

    /* ---------- e) 事件循环延迟 ---------- */
    if (isNum(runtime.loopDelay)) {
      var loopState = runtime.loopDelay > 200 ? 'bad' : (runtime.loopDelay > 50 ? 'warn' : 'ok');
      setCell('loopdelay', runtime.loopDelay.toFixed(1) + ' ms', loopState);
    } else {
      setCell('loopdelay', 'N/A', 'na');
    }

    /* ---------- f) DOM 节点数 ---------- */
    var dom = readDomCount();
    setCell('dom', dom.text, dom.state);

    /* ---------- g) 资源传输量 ---------- */
    var transfer = readTransfer();
    setCell('transfer', transfer.text, transfer.state);

    /* ---------- h) 实时下载速度（Resource Timing 新增条目） ---------- */
    var downBytes = collectDownloadBytes();
    if (downBytes === null) {
      setCell('down', 'N/A', 'na');
    } else {
      runtime.downBytes = downBytes;
      var downSpeed = formatSpeed(downBytes, elapsedMs);
      setCell('down', downSpeed.text, downSpeed.state);
    }

    /* ---------- i) 实时上传速度（net_hook.js 上报的请求体字节） ---------- */
    var upSnapshot = runtime.upBytes;
    runtime.upBytes = 0;
    var upSpeed = formatSpeed(upSnapshot, elapsedMs);
    setCell('up', upSpeed.text, upSpeed.state);

    /* ---------- 重置本周期的帧统计 ---------- */
    runtime.sampleStart = t;
    runtime.frameCount = 0;
    runtime.frameIntervalSum = 0;
    runtime.frameIntervalCount = 0;

    measureLoopDelay();
  }

  /* =======================================================================
   * 10. 生命周期
   * ===================================================================== */
  function onVisibilityChange() {
    try {
      if (document.hidden) {
        // 页面不可见时暂停采集，避免自身影响被测量的数据
        stopCollect();
      } else if (runtime.mounted && runtime.enabled) {
        startCollect();
      }
    } catch (e) { /* ignore */ }
  }

  /**
   * 按存储状态完成首次渲染。
   * enabled 缺失（首次安装或旧版本升级）按显示处理；显式为 false 则保持隐藏，
   * 等待扩展图标 / 快捷键唤醒。
   */
  function applyStoredState(enabledValue, collapsedValue, positionValue, usePosition) {
    var enabled = (enabledValue === undefined || enabledValue === null) ? true : !!enabledValue;
    runtime.enabled = enabled;
    if (!enabled) return;

    if (!mount()) return;

    applyCollapsed(!!collapsedValue, false);

    if (usePosition && positionValue && isNum(positionValue.left) && isNum(positionValue.top)) {
      var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
      var w = rect ? rect.width : 252;
      var h = rect ? rect.height : 160;
      var clamped = clampPosition(positionValue.left, positionValue.top, w, h);
      placeAt(clamped.left, clamped.top);
    }

    try { ui.host.style.opacity = '1'; } catch (e) { /* ignore */ }

    try {
      document.addEventListener('visibilitychange', onVisibilityChange, false);
      window.addEventListener('pagehide', stopCollect, false);
    } catch (e) { /* ignore */ }

    startCollect();
    // 首屏立即出一帧占位数据（不含比率指标）
    setCell('dom', readDomCount().text, '');
  }

  function boot() {
    // 监听先注册：即使上次是隐藏状态，也要能立刻响应唤醒指令
    registerMessageListener();
    try {
      window.addEventListener('message', onNetMessage, false);
    } catch (e) { /* ignore */ }

    // Resource Timing 缓冲区监控与显隐状态无关，先于存储读取初始化
    initResourceTiming();

    Promise.all([
      storageGet(KEY_ENABLED),
      storageGet(KEY_COLLAPSED),
      storageGet(KEY_POSITION),
      storageGet(KEY_LANG)
    ]).then(function (values) {
      try {
        // 语言：优先用上次选择，从未设置过时按 navigator.language 判定
        runtime.lang = normalizeLang(values[3]) || detectDefaultLang();
        applyLangTexts();
        applyStoredState(values[0], values[1], values[2], true);
      } catch (e) {
        /* 任何异常都不应影响宿主页面 */
      }
    })['catch'](function () {
      /* 存储读取失败时也应正常显示：直接用默认配置挂载 */
      try {
        runtime.lang = detectDefaultLang();
        applyLangTexts();
        applyStoredState(undefined, false, null, false);
      } catch (e) { /* ignore */ }
    });
  }

  // 调试入口（不影响正常流程）
  try {
    window.__pagePerfHud = {
      getState: function () {
        return {
          mounted: runtime.mounted,
          running: runtime.running,
          collapsed: runtime.collapsed,
          enabled: runtime.enabled,
          lang: runtime.lang,
          netHooked: runtime.netHooked,
          upBytes: runtime.upBytes,
          downBytes: runtime.downBytes,
          longTaskSupported: runtime.longTaskSupported
        };
      },
      toggle: function () {
        return toggleHud();
      },
      setLang: function (lang) {
        return setLang(lang, true);
      },
      toggleLang: function () {
        return toggleLang();
      }
    };
  } catch (e) { /* ignore */ }

  boot();
})();
