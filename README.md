![流幕 MakuFlow · 夕阳下驶过海岸的列车](docs/images/makuflow-coast.jpg)

# <img src="docs/images/danmaku.svg" width="42" height="42" align="top" alt=""> 流幕 MakuFlow

[![最新版本](https://img.shields.io/github/v/release/JohnathanT55/MakuFlow?label=release&color=087fbd)](https://github.com/JohnathanT55/MakuFlow/releases/latest) [![Jellyfin 12.x 和 10.11.x 预览版](https://img.shields.io/badge/Jellyfin-12.x%20%7C%2010.11.x%20preview-7655c4?logo=jellyfin&logoColor=white)](docs/compatibility.md) [![构建与测试](https://img.shields.io/github/actions/workflow/status/JohnathanT55/MakuFlow/ci.yml?branch=main&label=build)](https://github.com/JohnathanT55/MakuFlow/actions/workflows/ci.yml) [![许可证 GPL-3.0-only](https://img.shields.io/badge/license-GPL--3.0--only-729e10)](LICENSE)

**适用于 Jellyfin Web 的在线弹幕插件。** 播放时自动匹配剧集，也能手动选集、贴 B 站链接或读取本地 XML。管理员配置一次，能播放所选媒体库的用户就可以用。支持 LogVar / danmu_api、御坂网络和弹弹 play 兼容接口。

[安装插件](#安装插件) · [第一次设置](#第一次设置) · [使用指南](docs/guide.md) · [下载最新版](https://github.com/JohnathanT55/MakuFlow/releases/latest)

![《86－不存在的战区－》第一集在 Jellyfin Web 中的实际弹幕效果](docs/images/playback.jpg)

- **追番**　播放时自动匹配普通剧集。遇到同名作品或分季不同，选对一集即可让本季沿用。
- **电影与特别篇**　按片名搜索，先选作品，再选分集。也可以粘贴 B 站链接，或加载视频旁的同名 XML。
- **个性设置**　调整时间、速度、字体、密度和显示区域，切换简繁或按关键词过滤。显示偏好跟随账号。
- **外网播放**　浏览器通过当前 Jellyfin 地址获取弹幕，上游服务可留在内网。

## 安装插件

用管理员账号打开 **控制台 → 插件 → 管理存储库 → ＋**，名称可填 `流幕 MakuFlow`。Jellyfin 12.x 和 10.11.x（预览）共用以下存储库 URL。

```text
https://github.com/JohnathanT55/MakuFlow/releases/latest/download/manifest.json
```

保存后回到 **插件 → 查看所有插件**，找到 **MakuFlow**。保留默认版本，Jellyfin 会自动选择适合当前服务器的安装包。安装完成后重启 Jellyfin。

已经订阅过 `Jellyfin.Danmaku` 或 `LiuMuDanmaku` 的用户可以继续使用原地址，无需重复添加。

也可从 [Releases](https://github.com/JohnathanT55/MakuFlow/releases/latest) 下载对应的 ZIP，解压到插件目录。参见[手动安装和跨版本升级](docs/operations.md)与[版本验证记录](docs/compatibility.md)。

## 第一次设置

1. 在 **控制台 → 在线弹幕** 开启 **弹幕服务** 和 **Web 播放器显示**，勾选媒体库。
2. 点 **添加服务**，选择类型，分别填写服务基础地址和客户端令牌。点 **测试连接**，将它设为 **首选服务**。
3. 保持 **播放时自动匹配普通剧集** 和 **开启播放器搜索和切源** 勾选。点 **保存设置**，刷新播放器，直接播放一集正片。

| 你想怎么用 | 选择的服务 | 如何配置 |
| --- | --- | --- |
| 播放时在线搜索 | [LogVar / danmu_api](https://github.com/huangxd-/danmu_api) | 填 `https://danmu.example.org` 这样的基础地址，客户端令牌单独填。可以只配这一项 |
| 复用已有弹幕库 | [御坂网络](https://github.com/l429609201/misaka_danmu_server) | 填 Jellyfin 可达的地址，如 `http://misaka:7768`，再填客户端令牌。先在御坂收录分集 |
| 接入其他服务 | 弹弹 play 兼容 API | 需支持分集搜索和按数字分集 ID 获取 JSON 弹幕 |

![将 LogVar 设为首选弹幕服务](docs/images/setup.png)

## 没有自动选对怎么办？

打开播放条的 **弹 → 来源**，选择服务，点 **自动匹配本集**。想换个译名搜索，点 **手动搜索**，输入片名，依次选择作品、集数和 **使用所选弹幕**。

试播正确后，管理员可以点 **本季沿用此来源**。下次播放同季正片时自动沿用。已单独调整、暂停或校准的分集保持原样。只想试一集，直接关闭面板即可。

![来源、样式和显示设置](docs/images/player.png)

**新增剧集需要导入清单吗？** 不需要。LogVar 会按片名和集数查找。御坂会直接读取插件已记住的分集 ID，遇到新集再查。特殊集和电影可在播放器中手选。

**如何长期修正某一集？** 管理员点 **管理弹幕来源**，保存本集的来源和偏移。[单集与本季设置](docs/bindings.md)

**找不到「弹」按钮？** 请使用 Jellyfin 服务器自带的 Web 播放器，检查插件、Web 显示和媒体库是否开启，再强制刷新页面。[排查与外网配置](docs/operations.md)

## 项目资料

[使用指南](docs/guide.md) · [兼容性](docs/compatibility.md) · [架构](docs/architecture.md) · [验收](docs/acceptance.md) · [构建与发布](docs/releasing.md) · [反馈问题](https://github.com/JohnathanT55/MakuFlow/issues)

## 相关链接

- [御坂网络（Misaka Danmu Server）](https://github.com/l429609201/misaka_danmu_server) · 自建弹幕库，管理作品和分集
- [LogVar / danmu_api](https://github.com/huangxd-/danmu_api) · 在线搜索和聚合多平台弹幕
- [LINUX DO](https://linux.do/) · 技术交流社区

## 开源协议

插件代码采用 [GPL v3](LICENSE)。简繁字典来自 [OpenCC](src/Jellyfin.Plugin.Danmaku/Web/OpenCC/NOTICE.txt)，遵循 [Apache 2.0](src/Jellyfin.Plugin.Danmaku/Web/OpenCC/LICENSE.txt)。
