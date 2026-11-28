---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 0c586e48bf07e53de59570747b8a0353_c7425a68eb3b11f1b13a525400de85a5
    ReservedCode1: c2vZYiUSmqWKnsxreh1JXm4r7uAkLIb47Z9FpZtzV0iE0I0rK7IUKXFAMk1a9h7D6ynoQHnhFztAqid+QzAGFcj5coT4FtsnzUV2LwP9+rKSSNnw/5vFGvC9gtdasF82B2VLXsyFZhTZCxr9Z/7GRHWOruRAPCMgkVVgnMB5koHg3a+Sdyu5ltXvxo0=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 0c586e48bf07e53de59570747b8a0353_c7425a68eb3b11f1b13a525400de85a5
    ReservedCode2: c2vZYiUSmqWKnsxreh1JXm4r7uAkLIb47Z9FpZtzV0iE0I0rK7IUKXFAMk1a9h7D6ynoQHnhFztAqid+QzAGFcj5coT4FtsnzUV2LwP9+rKSSNnw/5vFGvC9gtdasF82B2VLXsyFZhTZCxr9Z/7GRHWOruRAPCMgkVVgnMB5koHg3a+Sdyu5ltXvxo0=
---

# icons 目录说明

**图标已就位。** 本目录存放 MA-Monitor 的全部扩展图标，均由项目原图 `MA ICON.png` 缩放导出，正方形、透明背景 PNG。

| 文件 | 尺寸 | 用途 |
| --- | --- | --- |
| `icon16.png` | 16×16 | 扩展管理页小图标、地址栏区域 |
| `icon32.png` | 32×32 | Windows 工具栏、高分屏工具栏按钮 |
| `icon48.png` | 48×48 | 扩展管理页列表、Firefox `about:addons` |
| `icon128.png` | 128×128 | 安装确认页、扩展详情页、商店列表 |
| `icon256.png` | 256×256 | **可选的商店展示尺寸**，清单中未引用（部分商店要求大图时再补） |

## 两套清单中的引用方式

`manifest.json`（Chrome / Edge）与 `manifest.firefox.json`（Firefox 128+）写法完全一致，均引用 16 / 32 / 48 / 128 四种尺寸：

```json
  "icons": {
    "16": "icons/icon16.png",
    "32": "icons/icon32.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  },
  "action": {
    "default_icon": {
      "16": "icons/icon16.png",
      "32": "icons/icon32.png",
      "48": "icons/icon48.png",
      "128": "icons/icon128.png"
    },
    "default_title": "MA-Monitor：显示/隐藏悬浮窗"
  }
```

- `icons`：扩展的整体标识（管理页、安装页、商店）。
- `action.default_icon`：浏览器工具栏上的按钮图标，点击它即可显示/隐藏悬浮窗。
- `action.default_title`：鼠标悬停在工具栏按钮上时的提示文案。
- `icon256.png` 有意未写进清单：清单里只声明浏览器实际会用到的尺寸，多声明无收益，还会在部分浏览器里产生额外缩放开销。

## 替换或新增图标

1. 用同名文件覆盖本目录中的 PNG（保持正方形、透明背景，建议从 1024×1024 源图缩放，避免放大失真）。
2. 回到扩展管理页点「重新加载」（Firefox 为 `about:debugging` 里重新载入临时附加组件）即可生效，**无需修改清单**。
3. 如新增尺寸（例如 `icon96.png`），记得同步在两个清单的 `icons` 与 `action.default_icon` 中补上对应条目，否则该尺寸不会被使用。

> 注意：清单中声明的每个路径都必须是真实存在的文件，文件名与大小写必须完全一致，缺失任一尺寸会导致扩展加载失败。
*（内容由AI生成，仅供参考）*
