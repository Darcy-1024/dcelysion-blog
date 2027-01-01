## 关联议题与变更摘要

- 关联议题：`Closes #` / `Related #`
- 改动背景与目的：

<!-- 简要说明为什么改、改了什么、预期达到的效果。 -->

### 变更类型

- [ ] 功能
- [ ] 修复
- [ ] 体验或样式
- [ ] 文档与工程
- [ ] 重构

## 用户可见变化

- [ ] 读者可见变化：
- [ ] 后台作者可见变化：
- [ ] 无用户可见变化（仅内部实现/工程）：

<!-- 勾选对应项并简述变化；涉及页面或操作时写清入口与结果。 -->

## 文档影响

- 更新的文档、配置示例或截图：

<!-- 涉及已有页面介绍、配置、命令或运维流程时，更新对应文档；修改 README 中展示的页面时附更新后的实拍截图。无影响可略。 -->

## 资源与性能影响

- 构建产物体积：
- 字体子集预算：
- 首屏 / 按需 JS：
- 图片加载：

<!-- 有影响请写明数据或判断依据。不相关的项目可略。 -->

## 验证结果

> 按 [验证矩阵](https://github.com/Darcy-1024/dcelysion-blog/blob/master/docs/agent-reference/build.md#验证要求) 选择相关检查，记录 `PASS / FAIL / NOT RUN`、实际命令和环境。无关小节可略。仅记录已实测的线上结果。

### 1. 代码与构建校验

- 状态：
- 实际命令与结果：

<!-- 例：pnpm check:docs / pnpm check / pnpm type-check / pnpm admin:check / pnpm build / pnpm check:privacy / pnpm check-fonts / pnpm check:links --offline --strict / pnpm exec biome check <files>；只列实际执行过的检查。 -->

### 2. 功能与性能验证

- 状态：
- 验证方式与结果：

<!-- 单测（pnpm test:unit / pnpm admin:test）、E2E（pnpm test:e2e:core）、本地构建/预览实测、加载与边界用例等。 -->

### 3. 视觉与交互验收

- 状态：
- 验收环境与结果：

<!-- 桌面端/移动端视口、浅/深色模式、Swup 切页等；附实际页面截图或文字说明。 -->

## 回退方式

<!-- 说明可通过哪个配置开关、回滚提交或降级路径快速撤回本次改动；若无需特殊处理请注明。 -->

## 发布与核验状态

> 涉及发布时，按实际记录 Git、平台构建、部署和线上验证结果。此次无发布可略。

- Git 推送状态：（未推送 / 已推送至 `<分支>`，提交 `<SHA>`）
- GitHub Actions / Release 状态：
- 双源部署状态（按实际承载平台填写）：
  - Cloudflare：
  - EdgeOne：
- 线上 SHA 核验（`node scripts/verify-blog-route.mjs --expected-sha <完整40位SHA>`）：
- 其他说明（后台 / Sites 等，如涉及）：
