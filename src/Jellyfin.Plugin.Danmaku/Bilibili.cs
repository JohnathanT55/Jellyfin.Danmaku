using System.IO.Compression;
using System.Net;
using System.Text.Json;
using System.Xml;

namespace Jellyfin.Plugin.Danmaku;

// Direct access is an explicit per-play action. The only external values used
// in a URI are a validated BV identifier or a positive content ID from Bilibili.
public sealed partial class Upstream
{
    private readonly HttpClient biliClient = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false, UseCookies = false, UseProxy = false,
        AutomaticDecompression = DecompressionMethods.None, MaxConnectionsPerServer = 2,
        PooledConnectionLifetime = TimeSpan.FromMinutes(5), ConnectTimeout = TimeSpan.FromSeconds(5)
    })
    {
        BaseAddress = new Uri("https://api.bilibili.com/"),
        Timeout = TimeSpan.FromSeconds(15)
    };

    private async Task<byte[]> PublicData(string route, int limit, CancellationToken ct)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, route);
        request.Headers.UserAgent.ParseAdd("Jellyfin.Danmaku/" + WebBridge.Version);
        request.Headers.AcceptEncoding.ParseAdd("identity");
        using var reply = await biliClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, ct);
        if (!reply.IsSuccessStatusCode) throw new Problem(reply.StatusCode switch
        {
            HttpStatusCode.Forbidden or HttpStatusCode.Unauthorized => "provider-denied",
            HttpStatusCode.TooManyRequests or HttpStatusCode.PreconditionFailed => "provider-rate-limit",
            _ => "provider-unavailable"
        }, 502);
        if (reply.Content.Headers.ContentLength > limit) throw new Problem("response-too-large", 502);
        using var input = await reply.Content.ReadAsStreamAsync(ct);
        var coding = reply.Content.Headers.ContentEncoding.FirstOrDefault()?.ToLowerInvariant();
        // list.so may send a raw DEFLATE stream even for Accept-Encoding: identity.
        using Stream data = coding switch
        {
            "gzip" => new GZipStream(input, CompressionMode.Decompress),
            "deflate" => new DeflateStream(input, CompressionMode.Decompress),
            null or "identity" => input,
            _ => throw new Problem("provider-format", 502)
        };
        using var output = new MemoryStream();
        var buffer = new byte[32768];
        int read;
        while ((read = await data.ReadAsync(buffer, ct)) != 0)
        {
            if (output.Length + read > limit) throw new Problem("response-too-large", 502);
            output.Write(buffer, 0, read);
        }
        return output.ToArray();
    }

    private async Task<Parsed> DirectComments(string key, CancellationToken ct)
    {
        try
        {
            var pieces = key.Split("?p=", StringSplitOptions.None);
            if (pieces.Length > 2 || !pieces[0].StartsWith("BV", StringComparison.Ordinal) ||
                !VideoId.IsMatch(pieces[0])) throw new Problem("invalid-video");
            int part = 1;
            if (pieces.Length == 2 && (!int.TryParse(pieces[1], out part) || part is < 1 or > 10000))
                throw new Problem("invalid-video");

            using var doc = JsonDocument.Parse(await PublicData("x/web-interface/view?bvid=" + pieces[0], 2*1024*1024, ct));
            var root = doc.RootElement;
            if (!root.TryGetProperty("code", out var code) || code.GetInt32() != 0)
                throw new Problem("bili-unavailable", 502);
            var info = root.GetProperty("data");
            if (info.GetProperty("bvid").GetString() != pieces[0]) throw new Problem("bili-unavailable", 502);
            var parts = info.GetProperty("pages");
            if (parts.GetArrayLength() > 1 && pieces.Length == 1) throw new Problem("multi-part");
            if (part > parts.GetArrayLength()) throw new Problem("invalid-part");
            var page = parts[part - 1];
            if (page.GetProperty("page").GetInt32() != part || !page.GetProperty("cid").TryGetInt64(out long cid) || cid <= 0)
                throw new Problem("invalid-part");
            using var bytes = new MemoryStream(await PublicData("x/v1/dm/list.so?oid=" +
                cid.ToString(System.Globalization.CultureInfo.InvariantCulture), 12*1024*1024, ct));
            using var reader = XmlReader.Create(bytes, new XmlReaderSettings
                { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 12*1024*1024 });
            reader.MoveToContent();
            if (reader.LocalName != "i") throw new Problem("provider-format", 502);
            var rows = new List<Line>();
            int total = 0, empty = 0, unsupported = 0, invalidTime = 0, invalidFormat = 0;
            while (reader.ReadToFollowing("d"))
            {
                if (++total > MaxRows) throw new Problem("response-too-large", 502);
                var p = reader.GetAttribute("p") ?? "";
                if (reader.IsEmptyElement || !reader.Read() || reader.NodeType is not (XmlNodeType.Text or XmlNodeType.CDATA))
                {
                    empty++;
                    continue;
                }
                switch (Add(rows, p, reader.Value, true, true))
                {
                    case Skip.Empty: empty++; break;
                    case Skip.Unsupported: unsupported++; break;
                    case Skip.InvalidTime: invalidTime++; break;
                    case Skip.InvalidFormat: invalidFormat++; break;
                }
            }
            return new Parsed(rows.OrderBy(l => l.Time).ToArray(), new ParseStats(total, empty, unsupported, invalidTime, invalidFormat));
        }
        catch (Problem) { throw; }
        catch (OperationCanceledException) { throw new Problem("provider-timeout", 504); }
        catch (HttpRequestException) { throw new Problem("provider-unavailable", 502); }
        catch (Exception) { throw new Problem("provider-format", 502); }
    }
}
