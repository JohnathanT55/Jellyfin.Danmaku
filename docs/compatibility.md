# Jellyfin 兼容性与验证范围

从 0.4.1 起，Jellyfin 12.x 与 10.11.x 共用[一个订阅地址](operations.md)。下表区分各版本的编译、Web 检查和既往实播结果。

| Jellyfin Server | 构建及程序集引用 | Jellyfin Web | 播放测试 |
| --- | --- | --- | --- |
| 12.4.0 | 通过 | 官方发布包 | 已有服务器，内置 Web |
| 12.0.0、12.1.0、12.2.0、12.3.0 | 逐版通过 | 官方发布包 | 未实播 |
| 10.11.11 | 通过 | 官方发布包 | 预览，未实播 |
| 10.11.0、10.11.2–10.11.10 | 逐版通过 | 对应源码标签 | 预览，未实播 |
| 10.11.1 | 缺少对应的 Jellyfin.Controller 包 | 对应源码标签 | 未实播 |
| 10.10.7 | 用户模型与权限接口不同，无法直接编译 | — | 不提供安装包 |

[官方升级说明](https://jellyfin.org/posts/jellyfin-release-12.0/)要求 10.11 插件针对 12 重新构建。两个包分别引用 [Jellyfin.Controller 12.0.0](https://www.nuget.org/packages/Jellyfin.Controller/12.0.0) 和 [10.11.0](https://www.nuget.org/packages/Jellyfin.Controller/10.11.0)。[安装器](https://github.com/jellyfin/jellyfin/blob/v12.4/Emby.Server.Implementations/Updates/InstallationManager.cs#L231-L257) 先按最低 ABI 筛选，再优先选择可用的最高版本。同一发行版的 12.x 包末位为 `.1`，10.11.x 包为 `.0`。例如 10.11 只会选到 0.4.1.0，12.x 默认选择 0.4.1.1。

GitHub Actions 用[离线选包测试](../tools/check_selection.py)读取构建出的清单与 ZIP，模拟 10.11.0–10.11.11 和 12.0–12.4 的首次安装和更新，检查 10.10.7 无可用版本、当前版本不会重复更新、旧订阅和新订阅内容一致。选包测试不启动服务器。

## 不启动额外 Jellyfin 的测试

在 PowerShell 7 中使用 .NET 10 SDK 和 Python 3.10 以上版本。项目测试不需要真实账号，也不会创建媒体库。首次需要下载依赖及 Web 文件。

```powershell
./tools/check_server_compat.ps1 -All
dotnet run --project tests/Compatibility -c Release
python -B -m unittest discover -s tests -p 'test_*.py'
python -B tools/check_web_compat.py
```

1. 用每个目标版本的官方 NuGet 依赖编译生产代码，再读取 DLL 元数据，确认程序集引用版本。各版本的中间目录独立。
2. 用 Jellyfin 的 Episode 和 Movie 对象、模拟来源结果运行匹配代码，检查跨集复用、并发、ID 轮换、集序冲突和特别篇。另测 Web 首页与配置的转换顺序、重复加载和旧脚本冲突。
3. 从[官方 Portable 包](https://repo.jellyfin.org/files/server/portable/stable/)按需读取入口、配置、播放器和控制条等资源。早期补丁改查[Web 版本标签](https://github.com/jellyfin/jellyfin-web/tags)及其依赖的 API 客户端。检查加载器、工厂参数、播放事件、HTML5 元素和设置按钮。脚本标为 `BUNDLE` 或 `SOURCE`。
4. 后续可用 `python -B tools/check_web_compat.py --offline` 从本机缓存复测，`--refresh` 更新样本。服务端和依赖包不需要联网登录 Jellyfin。

编译和静态检查无法覆盖插件实际装载、真实权限判定、转码、浏览器交互及外网代理。最后在现有服务器按[实播验收](acceptance.md)核对这些行为。原生客户端及独立部署的 Web 前端不在此表范围内。
