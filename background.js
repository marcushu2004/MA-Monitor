/**
 * 后台脚本（占位）
 * ---------------------------------------------------------------------------
 * 本扩展的全部采集与渲染逻辑都在 content.js（内容脚本）内独立完成，
 * 后台脚本不参与任何工作。保留此文件的唯一目的是在清单中体现
 * Chrome / Edge 与 Firefox 对 background 字段的写法差异：
 *
 *   Chrome / Edge (manifest.json)        -> "background": { "service_worker": "background.js" }
 *   Firefox      (manifest.firefox.json) -> "background": { "scripts": ["background.js"] }
 *
 * Firefox 不支持 MV3 的 service_worker 形式的后台，只能使用 scripts 数组
 * （非持久化背景脚本 / event page）。
 * ---------------------------------------------------------------------------
 */
'use strict';

self.addEventListener('install', function () {
  // 安装时不做任何事情，仅让事件页/服务工作线程正常注册
});
