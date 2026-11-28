/**
 * MA-Monitor 后台脚本
 * ---------------------------------------------------------------------------
 * 职责：把「用户主动唤醒悬浮窗」的两种入口统一成一条消息发给内容脚本。
 *
 *   1) 点击工具栏上的扩展图标        -> action.onClicked
 *   2) 按下快捷键 Ctrl+Shift+M       -> commands.onCommand ("toggle-hud")
 *      （macOS 为 Command+Shift+M）
 *
 * 两者都会向当前标签页发送 { type: "MA_MONITOR_TOGGLE" }，
 * content.js 收到后切换显示/隐藏并写回存储。
 *
 * 因此即使悬浮窗被隐藏（页面内已无可见节点），也能通过图标或快捷键立刻唤回，
 * 这正是旧版本「关掉后打不开」问题的修复点。
 *
 * 兼容性：
 *   - 同时兼容 chrome.* 与 browser.* 命名空间（Firefox 优先用 browser.*）；
 *   - Chrome / Edge (manifest.json)        -> background.service_worker
 *   - Firefox      (manifest.firefox.json) -> background.scripts（event page）
 *   - 消息发送失败属于预期情况（受限页面 chrome://、扩展商店、尚未注入的标签页等），
 *     必须静默吞掉，不得让后台报错或弹出提示。
 * ---------------------------------------------------------------------------
 */
'use strict';

var TOGGLE_MESSAGE_TYPE = 'MA_MONITOR_TOGGLE';
var COMMAND_TOGGLE = 'toggle-hud';

/** 取扩展 API 命名空间（Firefox 优先 browser.*，其余使用 chrome.*） */
function getExtensionApi() {
  try {
    if (typeof browser !== 'undefined' && browser && browser.action) return browser;
  } catch (e) { /* ignore */ }
  try {
    if (typeof chrome !== 'undefined' && chrome && chrome.action) return chrome;
  } catch (e) { /* ignore */ }
  return null;
}

var api = getExtensionApi();

/** 吞掉可能的 Promise rejection 与同步异常 */
function swallow(result) {
  try {
    if (result && typeof result.then === 'function') {
      result.then(function () { }, function () { });
    }
  } catch (e) { /* ignore */ }
}

/** 向指定标签页发送切换指令；任何失败都静默忽略 */
function sendToggle(tabId) {
  if (!api || typeof tabId !== 'number') return false;
  try {
    if (!api.tabs || typeof api.tabs.sendMessage !== 'function') return false;
    swallow(api.tabs.sendMessage(tabId, { type: TOGGLE_MESSAGE_TYPE }));
    return true;
  } catch (e) {
    // 受限页面 / 未注入内容脚本 / 标签页已关闭等情况，静默忽略
    return false;
  }
}

/** 读取当前窗口的活动标签页（回调式 / Promise 式均可） */
function getActiveTab(callback) {
  var settled = false;
  function done(tabs) {
    if (settled) return;
    settled = true;
    var tab = null;
    try {
      tab = tabs && tabs.length ? tabs[0] : null;
    } catch (e) {
      tab = null;
    }
    callback(tab);
  }

  if (!api || !api.tabs || typeof api.tabs.query !== 'function') {
    done(null);
    return;
  }

  try {
    var maybe = api.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      done(tabs);
    });
    if (maybe && typeof maybe.then === 'function') {
      maybe.then(function (tabs) { done(tabs); }, function () { done(null); });
    }
  } catch (e) {
    done(null);
  }
}

/** 主动唤醒：优先用事件自带标签页，缺失时再查询当前活动标签页 */
function toggleActiveTab(tab) {
  var tabId = tab && typeof tab.id === 'number' ? tab.id : null;
  if (tabId !== null) {
    sendToggle(tabId);
    return;
  }
  getActiveTab(function (active) {
    if (active && typeof active.id === 'number') sendToggle(active.id);
  });
}

/* 入口 1：点击扩展图标 */
try {
  if (api && api.action && api.action.onClicked && typeof api.action.onClicked.addListener === 'function') {
    api.action.onClicked.addListener(function (tab) {
      toggleActiveTab(tab);
    });
  }
} catch (e) { /* ignore */ }

/* 入口 2：快捷键 */
try {
  if (api && api.commands && api.commands.onCommand &&
      typeof api.commands.onCommand.addListener === 'function') {
    api.commands.onCommand.addListener(function (command) {
      if (command !== COMMAND_TOGGLE) return;
      toggleActiveTab(null);
    });
  }
} catch (e) { /* ignore */ }

/* 安装/更新时不做任何事，仅保证事件页正常注册 */
try {
  if (api && api.runtime && api.runtime.onInstalled &&
      typeof api.runtime.onInstalled.addListener === 'function') {
    api.runtime.onInstalled.addListener(function () { });
  }
} catch (e) { /* ignore */ }
