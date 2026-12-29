# 发布验收

## 更新与首次使用

- 在 Jellyfin 管理存储库中添加直连地址，确认目录只出现一个 MakuFlow，且版本、来源与 GitHub Release 一致。下载 ZIP，核对 SHA-256 和清单的 MD5。
- 选择无人播放的时段安装并重启。核对插件已启用，来源、媒体库、默认样式和已保存的绑定未变。检查普通用户可播放但无后台权限，匿名访问不可用。
- 用下方 `--first-run` 检查首次配置界面。它在测试浏览器拦截管理接口，使用示例数据，不清空现有服务器。新装时还应手动验证连接与保存。
- 播放一集有弹幕的普通剧集，检查首选源、暂停、跳转和退出清理。再试手动搜索、选集和还原。外网通过同一个 Jellyfin 服务验证。
- 报告问题时说明服务器、插件、浏览器版本和复现步骤。不要附登录信息、含令牌的请求地址、真实配置、媒体文件或完整网络日志。

## 如何自行复跑

在仓库根目录准备被忽略的 `.env`。字段见 [示例配置](../.env.example)。已有 `account=` 和 `password=` 可直接用，等号后可以不加引号。密码中的等号、井号视为字面字符。填写可信的内网 `JELLYFIN_URL` 和开头几十秒内便有可见弹幕的 `JELLYFIN_TEST_ITEM`（电影或单集 GUID）。也可以通过当前进程的环境变量提供这些字段。不要把密码作为命令行参数。

### API

Python 3.10 以上，无第三方依赖。命令会登录、调用现有服务、验证响应并注销。默认不会更改绑定或设置。测试账号需具备目标视频的播放权限。

```powershell
python tests/live_smoke.py
python tests/live_smoke.py --all-sources --minimum 1
python tests/live_smoke.py --roundtrip
python tests/live_smoke.py --auto-check
python tests/live_smoke.py --preview ./private/bindings.private.json
python tests/live_smoke.py --probe
```

`--auto-check` 通过管理员预检解释当前视频为何可匹配或被排除，符合条件时会查询本季指定服务或首选服务。`--roundtrip` 需要管理员权限，在线读取导出并分批预检，在内存中比较，不落清单副本。`--preview` 仅预检已有文件。`--probe` 会主动访问所有启用的来源，包括手动备用服务。`--minimum 0` 可用于预期无来源的视频。若公网入口要求浏览器验证，请用下面的浏览器流程。

### 浏览器

需要本地 Chrome、Node.js 22 和 playwright-core。本地已有依赖可跳过安装命令。测试使用临时浏览器上下文，不复用家庭成员的浏览器。在该测试上下文中拦截 Jellyfin 的播放进度上报，其他会话不受影响。会有正常登录、访问日志和媒体流量，部分视频会触发服务器转码。测试不会修改共享设置或媒体。

```powershell
npm install --prefix .local/browser --no-audit --no-fund --ignore-scripts playwright-core@1.66.1
node tests/playback.cjs
node tests/playback.cjs --without-bridge
node tests/playback.cjs --late-bridge
node tests/playback.cjs --public
node tests/playback.cjs --first-run
node tests/playback.cjs --season-panel
node tests/playback.cjs --motion --display-settings
node tests/playback.cjs --manual-logvar --reuse-preview
node tests/playback.cjs --direct-bv
```

- 默认流程要求账号已开启弹幕，测试视频开头有足够的非屏蔽弹幕。会检查播放、单层渲染、暂停、三种窗口、偏移、同源请求、缓存标记和退出清理。
- `--without-bridge` 仅在该浏览器里模拟弹幕渲染脚本加载失败。
- `--late-bridge` 会等本地 HTML5 视频已开始播放后才放行渲染脚本，检查能否接入当前会话。
- `--public` 需要 `JELLYFIN_PUBLIC_URL` 指向自己信任的 HTTPS Jellyfin 主机名。会比较两个入口的服务器 ID 后再登录。服务器 ID 仅用于防止连错实例，不能代替可信域名与有效 TLS 证书。
- `--season-panel` 要求管理员账号与一个能在当前服务下唯一命中原有绑定的普通剧集。检查自动匹配、候选选择、取消操作和默认显示控件布局，在测试浏览器拦截本季规则写入和保存设置请求，检查表单仅保留库选择与全服配置。该检查会向所选服务发送片名。
- `--motion --display-settings` 使用片头有足够滚动弹幕且支持拖动的实际视频。检查连续位移、预览、过滤、撤销与跳转，不保存偏好。
- `--manual-logvar` 主动向备用源发送当前片名和 `JELLYFIN_TEST_KEYWORD` 中的别名。`JELLYFIN_LOGVAR_NAME` 对应来源名称，`JELLYFIN_TEST_CHOICE` 应为唯一命中正确自动候选的标题片段。检查一键匹配、别名选番选集、开关、切换和还原。搭配 `--reuse-preview` 时使用管理员账号，测试浏览器拦截本季保存请求，转到 0.4.0.0 的只读预检。
- `--direct-bv` 要求已开启播放器搜索和切源，`JELLYFIN_TEST_BV` 设为与测试视频相符的公开 BV，可追加 `?p=2`。服务器会请求 B 站并验证原来源仍可恢复。无永久绑定写入。

账号创建、权限变更、重启、暂停恢复、多人冲突与人工播放细节属于发布验收，常规脚本不会自动重做这些写操作。原生 TV 客户端、独立 Web 前端、移动端系统全屏、超长时间并发和任意兼容上游未在本轮验证。
