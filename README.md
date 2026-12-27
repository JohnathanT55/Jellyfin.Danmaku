# Jellyfin 在线弹幕

在 Jellyfin 自带的 Web 播放器里看弹幕。管理员接好弹幕服务，能播放所选媒体库视频的用户打开播放器，点 **弹** 就能选来源、调时间和保存自己的显示偏好。

[安装插件](#安装插件) · [第一次设置](#第一次设置) · [使用指南](docs/guide.md) · [下载最新版](https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest)

![播放器的来源、样式和显示页面](docs/images/player.png)

*播放器面板的三个页面并排展示。片名、弹幕数量和下方的服务地址均为示例。*

- **追番**　普通剧集按片名、季、集自动匹配。碰到同名或分季不同，可以手选一集，再让本季沿用这个来源。
- **电影和特别篇**　按片名搜索，先选作品，再选分集。也可以粘贴 B 站链接，或手动加载视频旁已有的同名 XML。
- **调整弹幕**　临时提前或推迟，调整速度、字号、显示区域、密度和简繁转换。可按来源或关键词屏蔽，个人偏好跟随 Jellyfin 账号。
- **换设备或在外网看**　浏览器通过当前 Jellyfin 地址取弹幕。只要 Jellyfin 服务器能访问上游，就无需单独把内网弹幕服务暴露到公网。

## 安装插件

适用于 **Jellyfin Server 12.4.0 自带的 Web 播放器**，需提前准备一个可用的在线弹幕服务。插件不附带弹幕库或服务账号。无需编译，无需给每个浏览器安装脚本。

1. 用管理员账号打开 **控制台 → 插件 → 管理存储库 → ＋**。
2. 名称填 `Jellyfin 在线弹幕`，从下面任选 **一个** 地址粘贴到 **存储库 URL**，确认后保存。
3. 回到 **插件 → 查看所有插件**，找到 **Danmaku**，确认来源并安装。等待安装完成，在无人播放时重启 Jellyfin。
4. 打开 **控制台 → 在线弹幕**，完成下面的首次设置。

**GitHub 直连（推荐）**

```text
https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest/download/manifest.json
```

**国内加速（可选）**

```text
https://ghfast.top/https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest/download/manifest_cn.json
```

加速方式的清单和安装包都经过第三方 ghfast，仅在信任它时使用。能否连接取决于服务器网络。

**手动安装**　如果存储库无法访问，从 [Releases](https://github.com/JohnathanT55/Jellyfin.Danmaku/releases/latest) 下载 `Danmaku_版本号.zip`，停服后解压至 Jellyfin 的 `plugins/Danmaku_版本号/`。确保该文件夹直接包含 DLL 和 `meta.json`，再启动服务。详见[安装校验、升级与回退](docs/operations.md)。

## 第一次设置

1. 勾选 **启用弹幕服务** 和 **在 Web 播放器显示**，选中要使用弹幕的媒体库。
2. 在 **弹幕来源** 点 **＋ 添加服务**，选择类型。填写 Jellyfin 服务器能访问的基础地址和单独的客户端令牌。点击 **测试连接**，再选为 **首选服务**。
3. 建议先勾选 **自动匹配未绑定的普通剧集** 和 **启用在线搜索和临时切源**。点 **保存设置**，刷新播放器页面。
4. 播放一集正片，点控制条上的 **弹 → 来源**。若没有自动命中，点 **手动搜索**，输入片名，选择作品和集数，点 **使用所选弹幕**。

| 已有服务 | 基础地址示例 | 注意事项 |
| --- | --- | --- |
| [御坂网络](https://github.com/l429609201/misaka_danmu_server) | `http://misaka:7768` | 填客户端令牌。只能选择御坂已经入库的分集 |
| [LogVar / danmu_api](https://github.com/huangxd-/danmu_api) | `https://danmu.example.org` | 令牌单独填写。可只用作手动搜索的备用服务 |
| 弹弹 play 兼容 API | `https://comments.example.org` | 需兼容分集搜索和数字分集 ID 的 JSON 弹幕接口 |

不要把管理员密码、完整 API 路径或含令牌的链接填入基础地址。Docker 中的 `localhost` 通常指 Jellyfin 容器自己。

![管理员在弹幕来源中添加御坂网络并开启自动匹配](docs/images/setup.png)

## 常见问题

**新增剧集需要导入清单吗？** 启用自动匹配后，未绑定的普通剧集会在播放时查询。唯一匹配才会加载，无需指定刮削工具。插件不直接读取御坂数据库里的 Jellyfin 绑定。电影、特别篇或集序有出入时，请手选确认。

**选错弹幕会影响其他人吗？** 播放器里的选集和偏移只影响本次播放。管理员想让大家共用修正结果，可打开 **管理本集绑定** 保存来源和偏移。详见[本季规则与分集绑定](docs/bindings.md)。

**哪些数据会发到外部？** 自动匹配向首选服务或本季指定的服务发送片名。手动搜索向所选服务发送搜索词。使用 B 站直读时由服务器请求 B 站。普通用户无需知道服务地址和令牌。插件不会改写视频、NFO 或 XML。

**找不到「弹」按钮？** 确认访问的是服务器自带的 Web 页面，检查插件是否启用、媒体库是否勾选，然后强制刷新。播放器接入依赖 Jellyfin Web 的内部接口，升级后可能需要适配。原生客户端、独立 Web 前端及投屏暂未支持。[排查与外网配置](docs/operations.md) · [Emby 兼容性](docs/emby.md)

## 项目资料

[使用指南](docs/guide.md) · [旧版功能对照](docs/legacy-features.md) · [实现说明](docs/architecture.md) · [验收步骤](docs/acceptance.md) · [构建与发布](docs/releasing.md) · [反馈问题](https://github.com/JohnathanT55/Jellyfin.Danmaku/issues)

这是独立维护的第三方插件。代码采用 [GPL v3](LICENSE)。简繁字典来自 [OpenCC](src/Jellyfin.Plugin.Danmaku/Web/OpenCC/NOTICE.txt)，遵循 [Apache 2.0](src/Jellyfin.Plugin.Danmaku/Web/OpenCC/LICENSE.txt)。
