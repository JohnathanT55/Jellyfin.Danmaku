# 安装、升级和回退

流幕 MakuFlow 在插件列表中显示为 **MakuFlow**，安装后从控制台打开 **在线弹幕**。本插件适用于 Jellyfin Server 自带的 Web 播放器。

## 从 Jellyfin 插件存储库安装

1. 打开 **控制台 → 插件 → 管理存储库 → ＋**。
2. 名称可填 `流幕 MakuFlow`，存储库 URL 填 `https://github.com/JohnathanT55/MakuFlow/releases/latest/download/manifest.json`，保存。
3. 在 **插件 → 查看所有插件** 里打开 **MakuFlow**，保留 Jellyfin 自动选择的默认版本，安装后重启服务器。

旧版 10.11 订阅仍然有效。每台服务器只需添加一次。若手动选择版本，请按下表核对，12.x 的列表中也可能显示 10.11 的安装包。

| Jellyfin Server | 本次默认版本 | 手动安装包 |
| --- | --- | --- |
| 12.x | 0.4.1.1 | `Danmaku_0.4.1.1.zip` |
| 10.11.x（预览） | 0.4.1.0 | `Danmaku_10.11_0.4.1.0.zip` |

安装包沿用 `Danmaku_` 文件名前缀。已安装同版本 Danmaku 的用户无需重复安装。如需立即显示新名称，请停止 Jellyfin，在原插件目录替换 DLL 和 `meta.json` 后再启动，避免同时保留两份同版本插件。

## 第一次使用

1. 打开 **控制台 → 在线弹幕**，勾选 **启用弹幕服务** 和 **在 Web 播放器显示**，至少选择一个媒体库。
2. 在 **弹幕来源** 中添加并启用至少一个可用的在线服务，分别填写服务基础地址和客户端令牌。点 **测试连接**，再选为首选服务。插件不附带弹幕服务账号。具体填写方式见[来源配置示例](guide.md)。
3. 首次配置默认勾选 **播放时自动匹配普通剧集** 和 **开启播放器搜索和切源**。这样正片能自动查找，也能手动为电影或特别篇选集。自动查询会将片名发给所选服务。
4. 点 **保存设置**，确认 **Web 适配已就绪**。强制刷新浏览器，播放所选库的一集正片，在控制条上点 **弹**。如果没匹配到，在 **来源** 页手动搜索。无需导入历史清单。

## 从发布页手动安装

存储库不可用时，从 [GitHub Releases](https://github.com/JohnathanT55/MakuFlow/releases) 下载对应版本的 ZIP 和校验文件。以 Jellyfin 12.x 和插件 0.4.1.1 为例，应选择 `Danmaku_0.4.1.1.zip` 和 `Danmaku_0.4.1.1.zip.sha256`。GitHub 自动生成的 `Source code` 压缩包只含源码。

1. 将两个文件放在同一目录，按下方命令核对 SHA-256。校验值不一致时停止安装，重新从可信来源下载。
2. 确认 Jellyfin 的插件目录和写入权限，等无人播放后停止服务。在插件目录中新建 `MakuFlow_0.4.1.1` 文件夹。实际使用其他版本时，将文件名和目录名中的版本号一起替换。
3. 解压 ZIP。`Jellyfin.Plugin.Danmaku.dll` 与 `meta.json` 应直接位于该版本文件夹内，避免再嵌套一层。Docker 常见容器内路径为 `/config/plugins/MakuFlow_0.4.1.1/`，修改宿主机文件时请先确认 `/config` 的挂载位置。其他平台请参考 [Jellyfin 插件目录说明](https://jellyfin.org/docs/general/server/plugins/)。
4. 启动 Jellyfin，确认插件版本并按上方步骤配置。管理员无需在服务器安装开发环境。要自行编译，请看[构建与发布](releasing.md)。

**Linux** 在下载目录执行，确认结果为 `OK`。

```sh
sha256sum -c Danmaku_0.4.1.1.zip.sha256
```

**Windows PowerShell** 在下载目录执行，确认结果为 `True`。

```powershell
$zip = 'Danmaku_0.4.1.1.zip'
$expected = ((Get-Content -LiteralPath "$zip.sha256" -Raw).Trim() -split '\s+')[0]
(Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -eq $expected
```

## 升级已有安装

**Jellyfin 从 10.11 升到 12**　可以保留原存储库。先备份数据目录和密钥，按照 [Jellyfin 升级说明](https://jellyfin.org/posts/jellyfin-release-12.0/) 在升级前卸载旧插件，升级后从同一存储库重新安装默认版本。重启后核对服务、媒体库和分集绑定。

**同一代服务器内更新**

- **旧版自编包用户** 首次切换到仓库版时，请先添加存储库，再在 **MakuFlow** 的插件详情页手动选择新版安装并重启。旧包设置了 `autoUpdate=false`，[Jellyfin 的自动更新任务](https://github.com/jellyfin/jellyfin/blob/v12.4/Emby.Server.Implementations/Updates/InstallationManager.cs#L457-L483) 会跳过它。仅添加存储库不会让旧包自动升级。
- **从 0.3.0.0 起**，发布包启用 `autoUpdate`。保留可用的存储库，Jellyfin 才能通过插件更新任务发现后续兼容版本。安装更新后按提示重启服务，再强制刷新浏览器。
- **设置和绑定** 沿用原插件 GUID 与数据目录。升级不需要先卸载插件或重新导入分集。手动安装时使用新的版本目录，勿混放不同版本的 DLL。升级后核对首选服务、库选择和几集已校准内容，详见[验收步骤](acceptance.md)。
- **从 0.2.2.0 以前升级** 请先核对 Jellyfin 的库与播放权限。从 0.2.2.0 起，能播放所选库视频的账号会自动使用服务器配置。原账号白名单和单独的直读授权不再生效，保存设置时会清除这些旧字段。个人偏好继续有效。

## 数据和迁移

基础目录为 `IApplicationPaths.DataPath/Jellyfin.Danmaku/`。本项目实测的容器中对应 `/config/data/Jellyfin.Danmaku/`。自定义数据路径可能不同。

| 文件 | 用途 | 迁移注意 |
|---|---|---|
| `settings.json` | 来源、本季规则、首选项、媒体库、全服功能开关和默认样式 | 含受保护的客户端凭据。与密钥保持配套 |
| `keys/` | ASP.NET Core Data Protection 密钥环 | 仅服务器进程和可信管理员可读。不要单独清理或公开 |
| `preferences.json` | 按 Jellyfin 用户 GUID 保存的偏好 | 账号重建后 GUID 可能改变 |
| `bindings.json` | 按视频 GUID 保存的绑定、暂停和校准信息 | 关联来源 GUID、大小、片长和季集编号 |
| `disable-web` | 可选的紧急关闭标记 | 存在时新页面跳过 Web 适配，不删除配置 |

写入临时文件后重新解析并原子替换。遇到读取失败、密钥不匹配等情况，服务会进入保护状态，保留现有文件。设置和绑定有服务端版本检查。目录应只由一个 Jellyfin 进程写入。首次使用前缺少偏好或绑定文件是正常的。

**完整迁移** 需要在停止写入的情况下连同密钥环安全迁移整个数据目录，并保留 Jellyfin 的用户和媒体 ID。受保护的令牌仍依赖密钥环，任何同时获得配置和密钥的人都可能还原凭据。Linux 上插件将其数据目录设为仅服务用户可访问。请参见 [Microsoft 的密钥保护说明](https://learn.microsoft.com/en-us/aspnet/core/security/data-protection/configuration/overview?view=aspnetcore-10.0)。不要把目录提交到 Git、放到 Web 根目录或当成可公开附件。

**仅迁移分集** 可使用控制台的“导出已核实的绑定”。导出只包含当前已选库、当前管理员可播放且指纹一致的记录。它不含服务凭据、密钥、账号偏好、服务基础地址或弹幕正文，但可能包含片名、来源引用、用户备注和视频标识。它无法恢复已更换视频的历史映射。请将它视为私人清单，参见 [分集绑定](bindings.md)。

## 反向代理与外网

浏览器只调用正在提供 Jellyfin Web 的同一来源下的 `/Danmaku/`，实际来源由服务器请求。外网使用已经指向 Jellyfin 的 HTTPS 主机名即可。保留原有 [Cloudflare Tunnel 路由](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/routing-to-tunnel/)，不需要为本插件另建通道、向浏览器公开御坂地址或配置 Jellyfin 自签名证书。

- 登录、Web 首页、`web/config.json`、`Danmaku/*` 以及正常的媒体请求应路由到同一 Jellyfin。不要强制缓存用户配置、清单和弹幕响应。保留认证请求头和登录访问策略。
- 自定义 Base URL 保持 Web 和服务端路径一致。不要把独立前端或跨域入口当作已验证环境。请参照 [Jellyfin 的反向代理说明](https://jellyfin.org/docs/general/post-install/networking/reverse-proxy/) 维护原服务。
- 使用 HTTPS 的外部弹幕服务，并注意其访问日志可能记录路径中的客户端令牌和片名。配置后台的地址应由管理员确认可信，禁止把令牌贴在地址栏。插件自身不跟随上游跳转，不把第三方响应头、原始异常或完整 URL 传给播放用户。

## 旧版脚本与回退

若以前用脚本修改了 Web 首页，先停用原注入和重复插件。旧脚本可能包含客户端凭据，应移出静态目录并轮换相关令牌。后台“接管旧版 Izumiko 脚本”仅识别特定旧标签并从**响应**中移除它，不能关闭另一个进程的启动脚本。遇到未知旧脚本时插件会保留原页面并报告冲突。

正常停用时，取消“在 Web 播放器显示”并保存，刷新浏览器。若控制台也不可用，可以在已确认的插件数据目录创建空文件 `disable-web`，重新加载 Web。先确认路径属于目标实例。例如在上述 Docker 路径下，容器内执行如下命令。

```sh
touch /config/data/Jellyfin.Danmaku/disable-web
```

排除故障后，将 `disable-web` 改名即可恢复。需要回退到旧版本时，先暂停该插件的自动更新或暂时停用对应存储库。无人播放时停止 Jellyfin，将本插件的新版本目录移到插件扫描路径之外，按手动安装步骤恢复旧版本，再启动服务。请保留数据目录和密钥，跨版本恢复前核对设置兼容性。不要将含凭据的旧脚本放回公开 Web 目录。

## 常见问题

| 控制台状态或现象 | 先检查 |
|---|---|
| 存储库已添加却找不到插件 | 确认地址指向清单 JSON、存储库已启用，服务器可访问该地址且版本满足插件要求。旧服务器可能隐藏不兼容的版本 |
| 能看到插件却无法安装 | 服务器还需能下载 ZIP。检查出站网络、插件目录权限和可用空间，必要时改用手动安装 |
| 有“弹”按钮却没有弹幕 | 先看来源页的提示。检查自动匹配和在线搜索开关、首选服务及本集绑定。电影、特别篇及多集合并文件可手动选择 |
| `unsupported-web` 或 `web-unavailable` | 是否升级了 Jellyfin Web，是否由同一实例提供 Web，静态资源能否读取 |
| `legacy-conflict` | 首页还留有旧脚本，或仍有其他插件负责注入 |
| `emergency-stop` | 数据目录下是否保留 `disable-web` |
| 按钮未出现 | 强制刷新、核对服务是否启用、播放权限、媒体库和播放器类型。扩展可能拦截同源资源，核对 `Danmaku/start.js` 和 `Danmaku/bridge.js` 都能访问 |
| 视频已更换 | 重新核对内容和编号，手动绑定新分集，避免复用原片时间 |
| 服务暂不可达 | 在控制台先测试连接。检查基础地址、令牌和服务器网络，播放用户无需填写上游配置 |
| 存储故障 | 检查挂载、读写权限、空余空间、密钥和配套文件。请勿用空文件覆盖已有设置 |
