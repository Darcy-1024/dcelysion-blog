# 看板娘资源说明（Spine / Live2D）

本目录存放博客看板娘（Spine 与 Live2D）所需的静态运行时文件与本地模型资源。

## 配置入口

看板娘配置位于 [src/config/pioConfig.ts](../../src/config/pioConfig.ts)，包含两套独立开关与配置对象：

- `spineModelConfig`：Spine 动画看板娘（默认 `enable: false`，默认模型路径 `/pio/models/spine/firefly/1310.json`）。
- `live2dWidgetConfig`：基于 `l2d-widget` 的 Live2D 看板娘（默认 `enable: false`，默认本地模型路径 `/pio/models/live2d/snow_miku/model.json`，同时支持外部模型 URL 与多模型切换）。

## 当前目录结构

```text
public/pio/
├── models/
│   ├── live2d/snow_miku/     # Live2D 本地模型（model.json 及纹理/动作文件）
│   └── spine/firefly/        # Spine 本地模型（1310.json、.atlas、纹理图）
└── static/
    ├── spine-player.min.js   # Spine 播放器压缩运行时
    └── spine-player.min.css  # Spine 播放器样式
```

## 构建期自动裁剪

完整构建（`pnpm build`）会在 `optimize` 阶段自动运行 [scripts/prune-pio-assets.ts](../../scripts/prune-pio-assets.ts)，根据 `src/config/pioConfig.ts` 的开关状态裁剪 `dist/` 产物：

- `live2dWidgetConfig.enable === false`：移除 `dist/pio/models/live2d` 及孤立的 `Live2DWidget` chunk。
- `spineModelConfig.enable === false`：移除 `dist/pio/models/spine` 与 `dist/pio/static`。
- 两者均关闭：移除整个 `dist/pio` 目录。
- 两者均开启：保留全部资源，不执行裁剪。

无需手工删除 `public/pio/` 中的源文件，也不应手工修改 `dist/` 产物。

## 自定义模型与排障

1. **更换模型**：将 Spine 模型（`.json` / `.atlas` / 纹理图）放入 `public/pio/models/spine/<name>/`，或将 Live2D 模型放入 `public/pio/models/live2d/<name>/`，随后在 `src/config/pioConfig.ts` 中更新 `model.path` 并将对应 `enable` 设为 `true`。
2. **移动端性能**：`spineModelConfig.responsive.hideOnMobile` 与 `live2dWidgetConfig` 的响应式配置默认在窄屏隐藏，避免拖慢移动设备渲染。
3. **素材授权**：使用第三方 Spine / Live2D 模型时请自行确认对应的使用许可。
