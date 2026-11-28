# icons 目录说明

**项目图标尚未提供。**

当前目录为空（仅本说明文件），`manifest.json` 与 `manifest.firefox.json` 均**未引用任何图标**，这样加载扩展时不会因为找不到图标文件而报错，浏览器会使用默认的拼图/字母占位图标。

## 后续补充图标的步骤

1. 准备 PNG 格式图标，建议尺寸（浏览器会自行缩放，按需取舍）：
   | 尺寸 | 建议文件名 | 用途 |
   | --- | --- | --- |
   | 16×16 | `icon-16.png` | 工具栏、页面内小图标 |
   | 32×32 | `icon-32.png` | 高分屏工具栏、Windows 列表 |
   | 48×48 | `icon-48.png` | 扩展管理页列表 |
   | 128×128 | `icon-128.png` | 安装页、应用商店展示 |

2. 把图标文件放入本目录 `icons/`。

3. 在两个清单中补充引用（示例，Chrome 版为 `manifest.json`，Firefox 版为 `manifest.firefox.json`，两处都需添加）：

```json
  "icons": {
    "16": "icons/icon-16.png",
    "32": "icons/icon-32.png",
    "48": "icons/icon-48.png",
    "128": "icons/icon-128.png"
  },
  "action": {
    "default_title": "MA-Monitor",
    "default_icon": {
      "16": "icons/icon-16.png",
      "32": "icons/icon-32.png"
    }
  }
```

4. 回到扩展管理页点击「重新加载」（Firefox 重新载入临时附加组件）即可生效。

> 提示：`icons` 中只声明实际存在的文件；缺少的尺寸会导致加载失败，请确认文件名与路径大小写完全一致。
