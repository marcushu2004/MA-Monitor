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
  var KEY_CLOSED = 'closed';
  var DEFAULT_MARGIN = 16;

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
    closed: false,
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
    loopDelay: NaN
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
    '  <button class="btn" type="button" data-role="close" data-no-drag="1" title="关闭（本次会话不再显示）" aria-label="关闭">&times;</button>',
    '</div>',
    '<div class="body" data-role="body">',
    '  <table>',
    '    <tbody>',
    '      <tr><th>JS 堆内存</th><td data-role="jsheap" data-state="na">—</td></tr>',
    '      <tr><th>主线程占用</th><td data-role="busy" data-state="na">—</td></tr>',
    '      <tr><th>FPS</th><td data-role="fps" data-state="na">—</td></tr>',
    '      <tr><th>长任务(30s)</th><td data-role="longtask" data-state="na">—</td></tr>',
    '      <tr><th>事件循环延迟</th><td data-role="loopdelay" data-state="na">—</td></tr>',
    '      <tr><th>DOM 节点</th><td data-role="dom" data-state="na">—</td></tr>',
    '      <tr><th>资源传输</th><td data-role="transfer" data-state="na">—</td></tr>',
    '    </tbody>',
    '  </table>',
    '  <div class="foot" data-role="foot">估算值 · 每秒刷新</div>',
    '</div>'
  ].join('\n');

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
    if (runtime.mounted) return true;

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

    var closeBtn = ui.els.close;
    if (closeBtn) {
      closeBtn.addEventListener('click', function (e) {
        try {
          e.stopPropagation();
          e.preventDefault();
        } catch (err) { /* ignore */ }
        closeHud();
      }, false);
      // 阻止关闭按钮上的按下事件触发折叠逻辑
      closeBtn.addEventListener('pointerdown', function (e) {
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

  function closeHud() {
    runtime.closed = true;
    stopCollect();
    storageSet(KEY_CLOSED, true);
    try {
      if (ui.host && ui.host.parentNode) ui.host.parentNode.removeChild(ui.host);
    } catch (e) { /* ignore */ }
    try {
      document.removeEventListener('visibilitychange', onVisibilityChange, false);
    } catch (e) { /* ignore */ }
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
      var total = 0;
      for (var i = 0; i < entries.length; i++) {
        var size = entries[i] && entries[i].transferSize;
        if (isNum(size)) total += size;
      }
      var mb = total / MB;
      var text = mb >= 1 ? mb.toFixed(2) + ' MB' : (total / 1024).toFixed(0) + ' KB';
      return { text: text + ' · ' + entries.length + ' 项', state: '' };
    }, { text: 'N/A', state: 'na' });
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
    if (!runtime.mounted || runtime.closed) return;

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
      setCell('longtask', kept.length + ' 次 · ' + blockingTotal.toFixed(0) + ' ms', ltState);
    } else {
      setCell('longtask', 'N/A（不支持）', 'na');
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
      var level, levelText, busyState;
      if (busyPercent < 10) {
        level = 'idle'; levelText = '空闲'; busyState = 'ok';
      } else if (busyPercent < 40) {
        level = 'normal'; levelText = '正常'; busyState = 'ok';
      } else if (busyPercent < 75) {
        level = 'busy'; levelText = '繁忙'; busyState = 'warn';
      } else {
        level = 'stuck'; levelText = '卡死'; busyState = 'bad';
      }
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
      } else if (runtime.mounted && !runtime.closed) {
        startCollect();
      }
    } catch (e) { /* ignore */ }
  }

  function boot() {
    Promise.all([
      storageGet(KEY_CLOSED),
      storageGet(KEY_COLLAPSED),
      storageGet(KEY_POSITION)
    ]).then(function (values) {
      try {
        var closed = !!values[0];
        if (closed) {
          runtime.closed = true;
          return;
        }

        if (!mount()) return;

        var collapsed = !!values[1];
        applyCollapsed(collapsed, false);

        var pos = values[2];
        if (pos && isNum(pos.left) && isNum(pos.top)) {
          var rect = safeCall(function () { return ui.host.getBoundingClientRect(); }, null);
          var w = rect ? rect.width : 252;
          var h = rect ? rect.height : 160;
          var clamped = clampPosition(pos.left, pos.top, w, h);
          placeAt(clamped.left, clamped.top);
        }

        try { ui.host.style.opacity = '1'; } catch (e) { /* ignore */ }

        document.addEventListener('visibilitychange', onVisibilityChange, false);
        window.addEventListener('pagehide', stopCollect, false);

        startCollect();
        // 首屏立即出一帧占位数据（不含比率指标）
        setCell('dom', readDomCount().text, '');
      } catch (e) {
        /* 任何异常都不应影响宿主页面 */
      }
    })['catch'](function () {
      /* 存储读取失败时也应正常显示：直接用默认配置挂载 */
      try {
        if (runtime.closed) return;
        if (!mount()) return;
        ui.host.style.opacity = '1';
        document.addEventListener('visibilitychange', onVisibilityChange, false);
        startCollect();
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
          closed: runtime.closed,
          longTaskSupported: runtime.longTaskSupported
        };
      }
    };
  } catch (e) { /* ignore */ }

  boot();
})();
