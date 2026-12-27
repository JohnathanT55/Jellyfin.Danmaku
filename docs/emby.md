# Emby 兼容性

**目前仅提供 Jellyfin 版。** 如需在 Emby 上验证服务端插件和浏览器播放，免费版已经够用，暂时无需为此购买 Premiere。以下结论依据官方文档，尚未做 Emby 实机验收。

## 免费版可以验证什么

- [官方插件开发指南](https://dev.emby.media/doc/plugins/dev/index.html)介绍了如何构建服务端插件。按[手动安装步骤](https://www.emby.media/support/articles/Plugins.html)放入为 Emby 编译的 DLL，重启服务后即可在控制台检查插件。请勿直接安装本项目的 Jellyfin DLL。
- [Emby 功能表](https://www.emby.media/support/articles/Premiere-Feature-Matrix.html)列出免费版支持电脑和手机浏览器完整播放。可以先选浏览器可直接播放的文件，验证播放会话、账号和分集数据。硬件转码与部分原生客户端有各自的许可条件。

## 暂缓同步发布的原因

本项目的核心体验是只在服务器安装一次，普通用户播放时就能看到弹幕和控制按钮。[Emby 团队对客户端界面的答复](https://emby.media/community/topic/135614-plugin-development-front-end-interaction/)指出，服务端插件无法控制 Emby 客户端界面。[关于 PluginUI 的说明](https://emby.media/community/topic/140103-c-plugin-add-raw-htmljs/)也区分了管理配置页与面向普通用户的播放界面。购买 Premiere 不能提供缺少的播放器扩展入口。

可以复用弹幕解析、匹配规则和部分绘制逻辑。账号权限、媒体库查询、[Emby 的服务端 API](https://dev.emby.media/doc/plugins/dev/Creating-Api-Endpoints.html) 及播放器事件都需要单独适配。后续若能让普通账号在无需额外安装浏览器脚本的情况下稳定使用弹幕，再考虑分别打包、测试和[申请进入 Emby 插件目录](https://dev.emby.media/doc/plugins/dev/Getting-your-plug-in-in-the-catalog.html)。
