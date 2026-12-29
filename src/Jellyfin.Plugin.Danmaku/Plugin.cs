using MediaBrowser.Common.Configuration;
using MediaBrowser.Common.Plugins;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Plugins;
using MediaBrowser.Model.Plugins;
using MediaBrowser.Model.Serialization;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.DependencyInjection;

namespace Jellyfin.Plugin.Danmaku;

public sealed class PluginConfiguration : BasePluginConfiguration { }

public sealed class Plugin(IApplicationPaths paths, IXmlSerializer serializer)
    : BasePlugin<PluginConfiguration>(paths, serializer), IHasWebPages
{
    public override string Name => "MakuFlow";
    public override Guid Id => new("6622d11b-15b9-4bef-aa3d-9f7bd500b62d");
    public override string Description => "在 Jellyfin 内置 Web 播放器显示弹幕。支持御坂网络、LogVar、B 站链接和本地 XML，按账号保存显示偏好。";
    public IEnumerable<PluginPageInfo> GetPages() =>
    [
        new() { Name = "JfDanmaku", DisplayName = "在线弹幕", EnableInMainMenu = true, MenuSection = "server", MenuIcon = "subtitles", EmbeddedResourcePath = "Jellyfin.Plugin.Danmaku.Web.settings.html" },
        new() { Name = "JfDanmakuJS", EmbeddedResourcePath = "Jellyfin.Plugin.Danmaku.Web.settings.js" }
    ];
}

public sealed class Registrator : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection services, IServerApplicationHost applicationHost)
    {
        services.AddSingleton<Storage>();
        services.AddSingleton<Catalog>();
        services.AddSingleton<Upstream>();
        services.AddSingleton<WebBridge>();
        services.AddSingleton<IStartupFilter, BridgeFilter>();
    }
}
