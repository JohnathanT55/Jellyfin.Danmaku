using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MediaBrowser.Common.Configuration;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.Danmaku;

public sealed class WebBridge
{
    const string Factory = "JfDanmakuFactoryV1";
    const string LegacyUrl = "https://cdn.jsdelivr.net/gh/Izumiko/jellyfin-danmaku@gh-pages/ede.user.js";
    const string LegacyTag = "<script src=\"" + LegacyUrl + "\" defer></script>";
    static readonly Regex LegacyDetector = new(@"(?:ede(?:\.local)?\.user\.js|inject-danmu\.js)",
        RegexOptions.IgnoreCase | RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(100));
    readonly Storage store;
    readonly IApplicationPaths paths;
    readonly ILogger<WebBridge> logger;
    readonly object gate = new();
    long revision = -1;
    DateTime lastCheck;
    volatile string state = "pending";
    public static readonly string Version = typeof(Plugin).Assembly.GetName().Version!.ToString();
    public static Stream Resource(string name) => typeof(Plugin).Assembly.GetManifestResourceStream(
        "Jellyfin.Plugin.Danmaku.Web." + name) ?? throw new InvalidOperationException();
    public WebBridge(Storage store, IApplicationPaths paths, ILogger<WebBridge> logger)
        => (this.store, this.paths, this.logger) = (store, paths, logger);

    public string Status(bool force = false)
    {
        if (!store.WebAllowed) return File.Exists(store.StopFile) ? "emergency-stop" : "disabled";
        var settings = store.Settings;
        lock (gate)
        {
            if (!force && revision == settings.Revision && DateTime.UtcNow - lastCheck < TimeSpan.FromSeconds(15))
                return state;
            revision = settings.Revision;
            lastCheck = DateTime.UtcNow;
            try
            {
                var index = File.ReadAllText(Path.Combine(paths.WebPath, "index.html"));
                var config = File.ReadAllText(Path.Combine(paths.WebPath, "config.json"));
                if (LegacyDetector.IsMatch(index) && (!settings.Options.ReplaceLegacy || !index.Contains(LegacyTag, StringComparison.Ordinal)))
                    return state = "legacy-conflict";
                if (!index.Contains("main.jellyfin.bundle.js", StringComparison.Ordinal) ||
                    Transform(index, true, settings.Options.ReplaceLegacy) == null ||
                    Transform(config, false, false) == null) return state = "unsupported-web";
                using var start = Resource("start.js");
                using var stream = Resource("bridge.js");
                return state = "ready";
            }
            catch (Exception e)
            {
                logger.LogWarning("Danmaku Web preflight failed ({Error})", e.GetType().Name);
                return state = "web-unavailable";
            }
        }
    }

    public static string? Transform(string text, bool html, bool replaceLegacy)
    {
        if (!html)
        {
            if (JsonNode.Parse(text) is not JsonObject root || root["plugins"] is not JsonArray plugins ||
                !plugins.Any(p => p?.GetValue<string>() == "htmlVideoPlayer/plugin")) return null;
            if (!plugins.Any(p => p?.GetValue<string>() == Factory)) plugins.Add(Factory);
            return root.ToJsonString();
        }
        if (replaceLegacy) text = text.Replace(LegacyTag, "", StringComparison.Ordinal);
        if (LegacyDetector.IsMatch(text)) return null;
        if (text.Contains("data-jf-danmaku", StringComparison.Ordinal)) return text;
        var i = text.IndexOf("<script", StringComparison.OrdinalIgnoreCase);
        if (i < 0) return null;
        // All bundles in the 12.4 Web distribution are deferred. A local deferred loader
        // precedes main; no inline script, third-party CDN or global fetch hooks.
        return text.Insert(i, $"<script defer data-jf-danmaku=\"{Version}\" src=\"../Danmaku/start.js?v={Version}\"></script>");
    }

    public async Task Invoke(HttpContext ctx, RequestDelegate next)
    {
        var req = ctx.Request;
        var path = req.Path.Value ?? "";
        bool html = path.EndsWith("/web/index.html", StringComparison.OrdinalIgnoreCase)
            || path.EndsWith("/web/", StringComparison.OrdinalIgnoreCase);
        if (!HttpMethods.IsGet(req.Method) || (!html && !path.EndsWith("/web/config.json", StringComparison.OrdinalIgnoreCase))
            || req.Headers.ContainsKey("Range") || Status() != "ready")
        {
            await next(ctx);
            return;
        }

        var response = ctx.Response;
        var original = response.Body;
        await using var buffer = new MemoryStream();
        response.Body = buffer;
        req.Headers.Remove("Accept-Encoding");
        req.Headers.Remove("If-Modified-Since");
        req.Headers.Remove("If-None-Match");
        try { await next(ctx); }
        finally { response.Body = original; }
        if (response.StatusCode == 200 && !response.HasStarted && buffer.Length is > 0 and < 1048576
            && response.Headers.ContentEncoding.Count == 0 &&
            response.ContentType?.StartsWith(html ? "text/html" : "application/json", StringComparison.OrdinalIgnoreCase) == true)
        {
            string? result = null;
            try
            {
                var content = Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length).TrimStart('\uFEFF');
                result = Transform(content, html, store.Settings.Options.ReplaceLegacy);
            }
            catch (Exception e) { logger.LogWarning("Danmaku Web fallback ({Error})", e.GetType().Name); }
            if (result != null)
            {
                var changed = Encoding.UTF8.GetBytes(result);
                response.ContentLength = changed.Length;
                response.Headers.Remove("ETag");
                response.Headers.Remove("Last-Modified");
                response.Headers.Remove("Accept-Ranges");
                response.Headers.CacheControl = "no-store";
                response.Headers["X-Jf-Danmaku"] = Version;
                await original.WriteAsync(changed, ctx.RequestAborted);
                return;
            }
        }
        buffer.Position = 0;
        await buffer.CopyToAsync(original, ctx.RequestAborted);
    }
}

public sealed class BridgeFilter(WebBridge bridge) : IStartupFilter
{
    public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
    {
        app.Use((HttpContext ctx, RequestDelegate following) => bridge.Invoke(ctx, following));
        next(app);
    };
}
