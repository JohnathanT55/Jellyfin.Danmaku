using System.Collections.Concurrent;
using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Xml;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;

namespace Jellyfin.Plugin.Danmaku;

public sealed partial class Upstream(Storage storage) : IDisposable
{
    const int MaxRows = 260000;
    const int MaxBytes = 64 * 1024 * 1024;
    readonly HttpClient http = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false, UseCookies = false, UseProxy = false,
        AutomaticDecompression = DecompressionMethods.All, MaxConnectionsPerServer = 4,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5), ConnectTimeout = TimeSpan.FromSeconds(5)
    }) { Timeout = TimeSpan.FromSeconds(35), MaxResponseContentBufferSize = MaxBytes };
    readonly MemoryCache cache = new(new MemoryCacheOptions { SizeLimit = 32 * 1024 * 1024 });
    readonly SemaphoreSlim concurrent = new(3);
    readonly ConcurrentDictionary<string, Lazy<Task<Parsed>>> pending = new();

    readonly SearchIndex searches = new();

    public void Dispose() { searches.Dispose(); http.Dispose(); biliClient.Dispose(); cache.Dispose(); concurrent.Dispose(); }

    private string Base(Provider p)
    {
        var secret = storage.Unseal(p);
        var prefix = p.Kind == "misaka" ? "/api/v1" : "";
        return p.Address + prefix + (secret.Length > 0 ? "/" + Uri.EscapeDataString(secret) : "") + "/api/v2/";
    }

    // Do not log URLs or propagate transport exceptions: some providers put tokens in their path.
    private async Task<JsonDocument> Get(Provider p, string path, CancellationToken ct)
    {
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, Base(p) + path);
            request.Headers.Accept.ParseAdd("application/json");
            request.Headers.UserAgent.ParseAdd("Jellyfin.Danmaku/" + WebBridge.Version);
            using var resp = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
            if (!resp.IsSuccessStatusCode)
                throw new Problem(resp.StatusCode switch
                {
                    HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized => "provider-denied",
                    HttpStatusCode.NotFound => "source-expired",
                    HttpStatusCode.TooManyRequests => "provider-rate-limit",
                    _ => "provider-unavailable"
                }, 502);
            var limit = path.StartsWith("comment", StringComparison.Ordinal) ? MaxBytes : 5 * 1024 * 1024;
            if (resp.Content.Headers.ContentLength > limit) throw new Problem("response-too-large", 502);
            await resp.Content.LoadIntoBufferAsync(limit, ct);
            var doc = JsonDocument.Parse(await resp.Content.ReadAsByteArrayAsync(ct), new JsonDocumentOptions { MaxDepth = 32 });
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                doc.Dispose();
                throw new Problem("provider-format", 502);
            }
            if (root.TryGetProperty("success", out var ok) && ok.ValueKind == JsonValueKind.False)
            {
                doc.Dispose();
                throw new Problem("provider-rejected", 502);
            }
            return doc;
        }
        catch (Problem) { throw; }
        catch (OperationCanceledException) { throw new Problem("provider-timeout", 504); }
        catch (JsonException) { throw new Problem("provider-format", 502); }
        catch (Exception) { throw new Problem("provider-unavailable", 502); }
    }

    static string Field(JsonElement item, string key, int max = 220)
    {
        if (item.ValueKind != JsonValueKind.Object || !item.TryGetProperty(key, out var value) ||
            value.ValueKind is not (JsonValueKind.Number or JsonValueKind.String)) return "";
        var text = value.ToString();
        return text.Length <= max ? text : text[..max];
    }

    public async Task<object> Probe(Provider provider, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(provider.Kind == "misaka" ? 12 : provider.Kind == "logvar" ? 32 : 22));
        if (provider.Kind != "misaka")
        {
            using var search = await Get(provider, "search/episodes?anime=" + Uri.EscapeDataString("86 -不存在的战区-"), timeout.Token);
            if (!search.RootElement.TryGetProperty("animes", out var rows) || rows.ValueKind != JsonValueKind.Array)
                throw new Problem("provider-format", 502);
            return new { Ok = true, Version = "", Count = rows.GetArrayLength() };
        }
        using var doc = await Get(provider, "version", timeout.Token);
        var version = Field(doc.RootElement, "version", 25);
        if (version == "" || !version.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '-' or '+'))
            throw new Problem("provider-format", 502);
        return new { Ok = true, Version = version };
    }

    static readonly Regex NumberedTitle = new(
        @"^\s*(?:【(?<track>[^】]{1,64})】\s*)?(?:(?:第\s*(?<n>[0-9]{1,5})\s*[集话話]|EP\.?\s*(?<n>[0-9]{1,5}))(?=$|\s|[:：\-]))?",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(50));

    public Task<SearchPage> Search(Provider p, string keyword, long revision, CancellationToken ct, bool refresh = false)
    {
        if (string.IsNullOrWhiteSpace(keyword) || keyword.Length > 120 || keyword.Any(char.IsControl))
            throw new Problem("invalid-keyword");
        var query = keyword.Trim();
        return searches.Get(p, query, revision, () => Query(p, query), ct, refresh);
    }

    internal void Remember(Provider provider, string keyword, long revision, SearchPage page) =>
        searches.Remember(provider, keyword.Trim(), revision, page);

    async Task<SearchPage> Query(Provider p, string keyword)
    {
        using var timeout = new CancellationTokenSource();
        timeout.CancelAfter(TimeSpan.FromSeconds(p.Kind == "logvar" ? 32 : 20));
        var path = "search/episodes?anime=" + Uri.EscapeDataString(keyword.Trim());
        using var doc = await Get(p, path, timeout.Token);
        return ReadPage(p, keyword, doc.RootElement);
    }

    internal static SearchPage ReadPage(Provider p, string keyword, JsonElement root)
    {
        if (!root.TryGetProperty("animes", out var rows) || rows.ValueKind != JsonValueKind.Array)
            throw new Problem("provider-format", 502);
        bool partial = root.TryGetProperty("hasMore", out var more) && more.ValueKind == JsonValueKind.True;
        var found = new List<Choice>();
        int group = 0;
        foreach (var row in rows.EnumerateArray())
        {
            group++;
            var name = Field(row, "animeTitle");
            partial |= name.Length >= 220 || row.TryGetProperty("hasMore", out var paged) && paged.ValueKind == JsonValueKind.True;
            if (name.Length == 0 || !row.TryGetProperty("episodes", out var episodes)
                || episodes.ValueKind != JsonValueKind.Array) continue;
            foreach (var ep in episodes.EnumerateArray())
            {
                var id = Field(ep, "episodeId");
                if (!ValidId(id)) continue;
                var title = Field(ep, "episodeTitle");
                partial |= title.Length >= 220;
                bool? available = ep.TryGetProperty("isLibrary", out var lib) &&
                    lib.ValueKind is JsonValueKind.True or JsonValueKind.False ? lib.GetBoolean() : null;
                var reference = Field(ep, "url", 8193);
                if (!ValidReference(reference))
                {
                    // LogVar can merge several upstream references or add query parameters.
                    // Compare their opaque identities without saving a URL or following it.
                    reference = p.Kind == "logvar" && reference.Length <= 8192 && !string.IsNullOrWhiteSpace(reference)
                        ? "ref:" + Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(reference))) : "";
                }
                var prefix = NumberedTitle.Match(title);
                int? index = int.TryParse(prefix.Groups["n"].Value, out var number) ? number : null;
                foreach (var field in new[] { "episodeIndex", "episodeNumber" })
                {
                    var raw = Field(ep, field);
                    if (raw.Length == 0) continue;
                    if (!int.TryParse(raw, out var n) || index != null && index != n) { index = null; break; }
                    index = n;
                }
                found.Add(new Choice(name, title, index, available,
                    new Source { ProviderId = p.Id, EpisodeId = id, Reference = reference, Keyword = keyword, Title = title },
                    group, prefix.Groups["track"].Value));
                if (found.Count >= 800) return new SearchPage(found, true);
            }
        }
        return new SearchPage(found, partial);
    }

    public static bool ValidId(string? id) => id is { Length: > 0 and <= 27 } && id.All(char.IsAsciiDigit);

    // Only compare stable references returned by the configured upstream. Never fetch a user-supplied URL.
    static bool ValidReference(string? s) => ValidId(s) || s is { Length: > 0 and <= 900 } &&
        Uri.TryCreate(s, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http"
        && uri.UserInfo.Length == 0 && uri.Query.Length == 0 && uri.Fragment.Length == 0;

    static readonly Regex VideoId = new(@"^(?:BV[0-9a-zA-Z]{10}|ep[1-9][0-9]{0,11})\z",
        RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(50));

    public static string BiliKey(string? candidate, bool direct)
    {
        var text = candidate?.Trim() ?? "";
        if (text.Length is 0 or > 1024 || text.Any(char.IsControl)) throw new Problem("invalid-video");
        if (VideoId.IsMatch(text))
        {
            if (direct && !text.StartsWith("BV", StringComparison.Ordinal)) throw new Problem("bv-only");
            return text;
        }
        if (text.StartsWith("BV", StringComparison.Ordinal) && text.Contains("?p=", StringComparison.Ordinal))
            text = "https://www.bilibili.com/video/" + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || uri.Scheme != "https" ||
            uri.Host is not ("www.bilibili.com" or "bilibili.com" or "m.bilibili.com") ||
            uri.UserInfo.Length != 0 || !uri.IsDefaultPort) throw new Problem("invalid-video");
        var path = uri.AbsolutePath.TrimEnd('/');
        var id = path[(path.LastIndexOf('/') + 1)..];
        if (!VideoId.IsMatch(id) || path != (id.StartsWith("BV", StringComparison.Ordinal)
            ? "/video/" : "/bangumi/play/") + id) throw new Problem("invalid-video");
        if (direct && !id.StartsWith("BV", StringComparison.Ordinal)) throw new Problem("bv-only");
        int? part = null;
        foreach (var entry in uri.Query.TrimStart('?').Split('&', StringSplitOptions.RemoveEmptyEntries))
        {
            var pair = entry.Split('=', 2);
            if (Uri.UnescapeDataString(pair[0]) != "p") continue;
            if (part.HasValue || pair.Length != 2 || !pair[1].All(char.IsAsciiDigit) ||
                !int.TryParse(pair[1], out var number) || number is < 1 or > 10000) throw new Problem("invalid-part");
            part = number;
        }
        if (!direct && part > 1) throw new Problem("multi-part");
        return direct && part.HasValue ? id + "?p=" + part.Value : id;
    }

    public async Task<Parsed> Fetch(Provider p, Source source, long revision, CancellationToken ct, string? bili = null)
    {
        if (bili == null && !ValidId(source.EpisodeId)) throw new Problem("invalid-episode");
        if (bili != null && p.Kind != "direct" && (p.Kind != "logvar" || !VideoId.IsMatch(bili))) throw new Problem("invalid-video");
        var key = JsonSerializer.Serialize(new { revision, source, bili });
        if (cache.TryGetValue(key, out Parsed? hit) && hit != null) return hit;
        var lazy = pending.GetOrAdd(key, _ => new Lazy<Task<Parsed>>(() => FetchCore(key, p, source, revision, bili)));
        return await lazy.Value.WaitAsync(ct);
    }

    async Task<Parsed> FetchCore(string key, Provider p, Source source, long revision, string? bili)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(38));
        var ct = timeout.Token;
        try
        {
            if (!await concurrent.WaitAsync(TimeSpan.FromSeconds(7), ct)) throw new Problem("busy", 503);
            try
            {
                if (p.Kind == "direct")
                {
                    var direct = await DirectComments(bili ?? throw new Problem("invalid-video"), ct);
                    Keep(key, direct);
                    return direct;
                }
                var id = source.EpisodeId;
                if (p.Kind == "logvar" && source.Keyword.Length != 0)
                {
                    var current = await Search(p, source.Keyword, revision, ct);
                    var match = Resolve(current.Items, source);
                    if (match == null && current.Cached)
                        match = Resolve((await Search(p, source.Keyword, revision, ct, refresh: true)).Items, source);
                    id = match ?? throw new Problem("source-expired", 409);
                }
                var route = "comment/" + id + "?format=json&withRelated=true&duration=true";
                if (bili != null)
                {
                    var target = "https://www.bilibili.com/" + (bili.StartsWith("BV", StringComparison.Ordinal)
                        ? "video/" : "bangumi/play/") + bili;
                    route = "comment?format=json&url=" + Uri.EscapeDataString(target);
                }
                using var doc = await Get(p, route, ct);
                if (!doc.RootElement.TryGetProperty("comments", out var rows) || rows.ValueKind != JsonValueKind.Array)
                    throw new Problem("provider-format", 502);
                if (rows.GetArrayLength() > MaxRows) throw new Problem("response-too-large", 502);
                var lines = new List<Line>(rows.GetArrayLength());
                int empty = 0, unsupported = 0, invalidTime = 0, invalidFormat = 0;
                foreach (var row in rows.EnumerateArray())
                {
                    switch (Add(lines, Field(row, "p", 300), Field(row, "m", 500), false, bili != null))
                    {
                        case Skip.Empty: empty++; break;
                        case Skip.Unsupported: unsupported++; break;
                        case Skip.InvalidTime: invalidTime++; break;
                        case Skip.InvalidFormat: invalidFormat++; break;
                    }
                }
                var sorted = lines.OrderBy(c => c.Time).ToArray();
                var response = new Parsed(sorted, new ParseStats(rows.GetArrayLength(), empty, unsupported, invalidTime, invalidFormat));
                Keep(key, response);
                return response;
            }
            finally { concurrent.Release(); }
        }
        catch (OperationCanceledException) { throw new Problem("provider-timeout", 504); }
        finally { pending.TryRemove(key, out _); }
    }

    internal static string? Resolve(List<Choice> choices, Source source)
    {
        var ids = choices.Where(c => c.Source.Title == source.Title &&
            (source.Reference.Length > 0 ? c.Source.Reference == source.Reference :
                c.Source.EpisodeId == source.EpisodeId)).Select(c => c.Source.EpisodeId).Take(2).ToArray();
        return ids.Length == 1 ? ids[0] : null;
    }

    private void Keep(string key, Parsed response)
    {
        long bytes = 400 + response.Lines.Sum(l => 104L + 2L * l.Text.Length);
        if (bytes < 12 * 1024 * 1024 && response.Lines.Length > 0)
            cache.Set(key, response, new MemoryCacheEntryOptions { Size = bytes, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5) });
    }

    // Only a category leaves the server. Never forward user identifiers from p.
    static int Origin(string author)
    {
        if (!author.StartsWith('[')) return 8;
        var end = author.IndexOf(']');
        if (end < 2 || end > 36) return 8;
        while (end > 1 && char.IsAsciiDigit(author[end-1])) end--;
        var tag = author[1..end].Trim().ToLowerInvariant();
        return tag switch
        {
            "bilibili" or "bili" or "b站" => 1,
            "gamer" or "bahamut" or "巴哈" or "巴哈姆特" => 2,
            "dandan" or "dandanplay" or "弹弹" or "弹弹play" => 4,
            _ => 8
        };
    }

    enum Skip { None, Empty, Unsupported, InvalidTime, InvalidFormat }
    static Skip Add(List<Line> lines, string p, string text, bool xml, bool bili = false)
    {
        var fields = p.Split(',', 5);
        int ci = xml ? 3 : 2;
        if (string.IsNullOrWhiteSpace(text)) return Skip.Empty;
        if (fields.Length <= ci || !int.TryParse(fields[1], out var mode)) return Skip.InvalidFormat;
        if (!double.TryParse(fields[0], NumberStyles.Float, CultureInfo.InvariantCulture, out var t) ||
            !double.IsFinite(t) || t < 0 || t > 604800) return Skip.InvalidTime;
        if (mode is < 1 or > 6) return Skip.Unsupported;
        int color = int.TryParse(fields[ci], out var c) && c is >= 0 and <= 16777215 ? c : 16777215;
        var origin = bili ? 1 : !xml && fields.Length > 3 ? Origin(fields[3]) : 8;
        lines.Add(new Line(Math.Round(t, 3), mode, color, text.Length > 500 ? text[..500] : text, origin));
        return Skip.None;
    }

    public static Line[] Local(string? media)
    {
        if (string.IsNullOrEmpty(media) || !Path.IsPathFullyQualified(media)) throw new Problem("local-missing", 404);
        try
        {
            var info = new FileInfo(Path.ChangeExtension(media, ".xml"));
            if (!info.Exists || info.LinkTarget != null || info.Length > MaxBytes) throw new Problem("local-missing", 404);
            using var file = info.OpenRead();
            using var reader = XmlReader.Create(file, new XmlReaderSettings
                { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = MaxBytes });
            var lines = new List<Line>();
            while (reader.ReadToFollowing("d"))
            {
                var p = reader.GetAttribute("p") ?? "";
                if (reader.Read() && reader.NodeType is XmlNodeType.Text or XmlNodeType.CDATA)
                    Add(lines, p, reader.Value, true);
                if (lines.Count > MaxRows) throw new Problem("response-too-large", 413);
            }
            return lines.OrderBy(l => l.Time).ToArray();
        }
        catch (Problem) { throw; }
        catch (Exception) { throw new Problem("local-unreadable", 422); }
    }
}
