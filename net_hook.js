/**
 * MA-Monitor —— 页面主世界上行流量钩子
 * ---------------------------------------------------------------------------
 * 运行环境：content_scripts + world: "MAIN" + run_at: "document_start"
 * 作用：在不改变页面原有网络行为的前提下，估算页面 JS 发起的请求「请求体」字节数，
 *      通过 window.postMessage({ source: "MA_MONITOR_NET", up: <字节> }, "*") 上报，
 *      由 content.js（隔离世界）汇总为实时上传速度。
 *
 * 设计约束（必须遵守）：
 *   1) 完整透传原函数的返回值、this 绑定与异常，页面行为零变化；
 *   2) 任何异常（包括 hook 自身、字节估算、postMessage）一律 try/catch 吞掉；
 *   3) 只统计请求体（upload），响应体大小不在此统计；
 *   4) 不引入任何第三方依赖、不做任何构建。
 *
 * 说明：浏览器自身的请求（页面导航、favicon、开发者工具等）与非 JS 发起的请求
 *      不会经过这里的 hook，因此上传速度天然只覆盖页面 JS 的 fetch / XHR。
 * ---------------------------------------------------------------------------
 */
(function () {
  'use strict';

  var FLAG = '__maMonitorNetHooked__';
  try {
    if (window[FLAG]) return;
    window[FLAG] = true;
  } catch (e) {
    return;
  }

  var SOURCE = 'MA_MONITOR_NET';
  var encoder = null;
  try {
    if (typeof TextEncoder === 'function') encoder = new TextEncoder();
  } catch (e) {
    encoder = null;
  }

  /* =======================================================================
   * 1. 上报
   * ===================================================================== */
  function report(bytes) {
    try {
      if (typeof bytes !== 'number' || !isFinite(bytes) || bytes <= 0) return;
      window.postMessage({ source: SOURCE, up: Math.round(bytes) }, '*');
    } catch (e) { /* 上报失败绝不影响页面 */ }
  }

  /* =======================================================================
   * 2. 请求体字节估算
   * ===================================================================== */
  function utf8Length(str) {
    try {
      var s = String(str);
      if (encoder) return encoder.encode(s).length;
      return unescape(encodeURIComponent(s)).length;
    } catch (e) {
      try { return String(str).length; } catch (e2) { return 0; }
    }
  }

  function formDataSize(fd) {
    var total = 0;
    try {
      if (typeof fd.forEach === 'function') {
        fd.forEach(function (value, key) {
          try {
            total += utf8Length(key);
            if (typeof value === 'string') {
              total += utf8Length(value);
            } else if (value && typeof value.size === 'number' && isFinite(value.size)) {
              total += value.size;
            }
            // 分隔符与 Content-Disposition 头部的粗略补偿
            total += 40;
          } catch (e) { /* ignore */ }
        });
      }
    } catch (e) { /* ignore */ }
    return total;
  }

  function sizeOfBody(body) {
    try {
      if (body === null || body === undefined) return 0;

      if (typeof body === 'string') return utf8Length(body);

      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        return utf8Length(body.toString());
      }

      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        return formDataSize(body);
      }

      if (typeof Blob !== 'undefined' && body instanceof Blob) {
        return isFinite(body.size) && body.size > 0 ? body.size : 0;
      }

      if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) {
        return body.byteLength || 0;
      }

      if (typeof ArrayBuffer !== 'undefined' && typeof ArrayBuffer.isView === 'function' &&
          ArrayBuffer.isView(body)) {
        return body.byteLength || 0;
      }

      // Document / ReadableStream / 其他无法同步取长的类型：不上报，避免误报
      return 0;
    } catch (e) {
      return 0;
    }
  }

  /* =======================================================================
   * 3. hook window.fetch
   * ===================================================================== */
  try {
    var originalFetch = window.fetch;
    if (typeof originalFetch === 'function') {
      var wrappedFetch = function (input, init) {
        var bytes = 0;
        try {
          // 只统计显式传入 init.body 的情况；Request 对象的 body 无法同步读取
          if (init && typeof init === 'object' && init.body !== undefined && init.body !== null) {
            bytes = sizeOfBody(init.body);
          }
        } catch (e) {
          bytes = 0;
        }

        var result;
        try {
          // 原样透传 this 与全部参数；同步抛错时也按已发送体积上报后再抛
          result = originalFetch.apply(this, arguments);
        } catch (err) {
          report(bytes);
          throw err;
        }

        if (bytes > 0) {
          try {
            if (result && typeof result.then === 'function') {
              result.then(
                function () { report(bytes); },
                function () { report(bytes); }
              );
            } else {
              report(bytes);
            }
          } catch (e) {
            report(bytes);
          }
        }

        return result;
      };

      try {
        Object.defineProperty(wrappedFetch, 'name', { value: 'fetch', configurable: true });
        Object.defineProperty(wrappedFetch, 'length', { value: originalFetch.length, configurable: true });
      } catch (e) { /* ignore */ }

      window.fetch = wrappedFetch;
    }
  } catch (e) { /* hook 失败时静默放弃，页面照常工作 */ }

  /* =======================================================================
   * 4. hook XMLHttpRequest
   * ===================================================================== */
  try {
    var XHR = window.XMLHttpRequest;
    if (XHR && XHR.prototype) {
      var METHOD_KEY = '__maMonitorMethod';

      var originalOpen = XHR.prototype.open;
      if (typeof originalOpen === 'function') {
        XHR.prototype.open = function (method) {
          try { this[METHOD_KEY] = method; } catch (e) { /* ignore */ }
          return originalOpen.apply(this, arguments);
        };
      }

      var originalSend = XHR.prototype.send;
      if (typeof originalSend === 'function') {
        XHR.prototype.send = function (body) {
          var bytes = 0;
          try {
            var method = this ? this[METHOD_KEY] : null;
            var upper = method ? String(method).toUpperCase() : '';
            // GET / HEAD 即使传了 body 也不会发送，跳过统计
            if (upper !== 'GET' && upper !== 'HEAD') {
              bytes = sizeOfBody(body);
            }
          } catch (e) {
            bytes = 0;
          }

          var result;
          try {
            result = originalSend.apply(this, arguments);
          } catch (err) {
            report(bytes);
            throw err;
          }

          if (bytes > 0) {
            try {
              if (typeof this.addEventListener === 'function') {
                this.addEventListener('loadend', function () { report(bytes); }, { once: true });
              } else {
                report(bytes);
              }
            } catch (e) {
              report(bytes);
            }
          }

          return result;
        };
      }
    }
  } catch (e) { /* hook 失败时静默放弃，页面照常工作 */ }
})();
