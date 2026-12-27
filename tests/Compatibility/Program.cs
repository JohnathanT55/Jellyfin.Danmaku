using System.Text.Json;
using Jellyfin.Plugin.Danmaku;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Entities.TV;

// These tests create only in-memory Jellyfin entities and synthetic search responses.
internal static class Program
{
    const string Series = "星海";
    const string Composite = "dandan:101|https://example.org/play/2?part=1";
    static readonly Guid SeriesId = Guid.NewGuid();
    static readonly Provider Misaka = new() { Id = Guid.NewGuid(), Kind = "misaka" };
    static readonly Provider LogVar = new() { Id = Guid.NewGuid(), Kind = "logvar" };

    static Episode Video(int number, int season = 1) => new()
    {
        SeriesName = Series, SeriesId = SeriesId, ParentIndexNumber = season, IndexNumber = number
    };

    static SearchPage Page(Provider provider, object response) =>
        Upstream.ReadPage(provider, Series, JsonSerializer.SerializeToElement(response));

    static object Row(string name, params object[] episodes) => new { animeTitle = name, episodes };

    static SearchPage Library(string suffix = "（库内：1-2）") => Page(Misaka, new { animes = new[] {
        Row(Series + suffix,
            new { episodeId = 12, episodeIndex = 2, episodeTitle = "回航", isLibrary = true },
            new { episodeId = 11, episodeIndex = 1, episodeTitle = "启程", isLibrary = true },
            new { episodeId = 13, episodeIndex = 3, episodeTitle = "外部", isLibrary = false },
            new { episodeId = 14, episodeIndex = 4, episodeTitle = "未知" })
    } });

    static SearchPage Aggregated(int first, int second) => Page(LogVar, new { animes = new[] {
        Row("星海(2025)【TV动画】from dandan",
            new { episodeId = second, episodeTitle = "【dandan】 第2话 回航", url = Composite },
            new { episodeId = first, episodeTitle = "【dandan】 第1话 启程", url = "101" })
    } });

    static SeasonEdit Edit(Choice c) => new(1, c.Source.ProviderId, c.Source.Keyword, c.Source.EpisodeId,
        c.Name, c.Episode, c.Source.Reference);

    static void Check(bool condition, string failure)
    {
        if (!condition) throw new InvalidOperationException(failure);
    }

    static async Task ReuseAndIsolation()
    {
        using var index = new SearchIndex();
        int requests = 0;
        Task<SearchPage> Load() { requests++; return Task.FromResult(Library()); }
        var a = await index.Get(Misaka, Series, 1, Load, default);
        var b = await index.Get(Misaka, Series, 1, Load, default);
        Check(!a.Cached && b.Cached && requests == 1, "Two episodes should share one complete search");
        Check(Catalog.Match(Video(1), Misaka, null, a.Items)?.EpisodeId == "11" &&
              Catalog.Match(Video(2), Misaka, null, b.Items)?.EpisodeId == "12", "Cached query reused an episode ID");
        await index.Get(Misaka with { Id = Guid.NewGuid() }, Series, 1, Load, default);
        await index.Get(Misaka, Series, 2, Load, default);
        await index.Get(Misaka, Series + " 第二季", 1, Load, default);
        Check(requests == 4, "A different service, revision or keyword must miss the cache");
    }

    static async Task SavedSeason()
    {
        using var index = new SearchIndex();
        var page = Library();
        var rule = Catalog.Confirm(Video(1), Misaka, Edit(page.Items[1]), page.Items);
        // Saving a rule increments the settings revision. The validated result can serve the next episode.
        index.Remember(Misaka, Series, 42, page);
        var next = await index.Get(Misaka, Series, 42, () => throw new InvalidOperationException("Repeated lookup"), default);
        Check(next.Cached && Catalog.Match(Video(2), Misaka, rule, next.Items)?.EpisodeId == "12",
            "Did not reuse the confirmed season");
        index.Remember(Misaka, Series, 42, page with { Partial = true });
        var reloaded = await index.Get(Misaka, Series, 42, () => Task.FromResult(page), default);
        Check(!reloaded.Cached, "Incomplete refresh left an outdated result");
        var other = await index.Get(Misaka, Series, 43, () => Task.FromResult(page), default);
        Check(!other.Cached, "A new revision received another revision's cached result");
    }

    static async Task SharedRefresh()
    {
        using var index = new SearchIndex();
        using var viewer = new CancellationTokenSource();
        var pending = new TaskCompletionSource<SearchPage>(TaskCreationOptions.RunContinuationsAsynchronously);
        int requests = 0;
        Task<SearchPage> Load() { requests++; return pending.Task; }
        await index.Get(LogVar, Series, 1, () => Task.FromResult(Aggregated(1, 2)), default);
        var leaving = index.Get(LogVar, Series, 1, Load, viewer.Token, refresh: true);
        var staying = index.Get(LogVar, Series, 1, Load, default);
        var refresh = index.Get(LogVar, Series, 1, Load, default, refresh: true);
        viewer.Cancel();
        try { await leaving; throw new InvalidOperationException("Canceled viewer was not released"); }
        catch (OperationCanceledException) when (viewer.IsCancellationRequested) { }
        Check(!staying.IsCompleted && !refresh.IsCompleted && requests == 1, "Refresh did not coalesce");
        pending.SetResult(Aggregated(101, 102));
        var results = await Task.WhenAll(staying, refresh);
        Check(results.All(p => p.Items[0].Source.EpisodeId == "102"), "Canceled viewer affected the shared result");
        var cached = await index.Get(LogVar, Series, 1, Load, default);
        Check(cached.Cached && cached.Items[0].Source.EpisodeId == "102" && requests == 1, "Stale data after refresh");
    }

    static async Task IncompleteResponses()
    {
        using var index = new SearchIndex();
        var sample = new { episodeId = 12, episodeTitle = "第2集" };
        var cases = new[] {
            Page(LogVar, new { hasMore = true, animes = new[] { Row(Series, sample) } }),
            Page(LogVar, new { animes = new[] { new { animeTitle = Series, hasMore = true, episodes = new[] { sample } } } }),
            Page(LogVar, new { animes = new[] { Row(Series, new { episodeId = 1, episodeTitle = new string('x', 230) }) } }),
            Page(LogVar, new { animes = new[] { Row(Series, Enumerable.Repeat<object>(sample, 801).ToArray()) } })
        };
        Check(cases.All(p => p.Partial) && cases[^1].Items.Count == 800, "Lost pagination or truncation flag");
        foreach (var page in cases.Append(Page(LogVar, new { animes = Array.Empty<object>() })))
        {
            var result = await index.Get(LogVar, Series, 1, () => Task.FromResult(page), default);
            Check(ReferenceEquals(result, page), "Partial or empty response was cached");
        }
        try
        {
            await index.Get(LogVar, Series, 1, () => throw new Problem("provider-unavailable"), default);
            throw new InvalidOperationException("Error handling suppressed the failed request");
        }
        catch (Problem p) when (p.Message == "provider-unavailable") { }
        var fresh = await index.Get(LogVar, Series, 1, () => Task.FromResult(Aggregated(1, 2)), default);
        Check(!fresh.Cached && fresh.Items.Count == 2, "Failed lookup prevented retry");
    }

    static void MisakaSelection()
    {
        var original = Library().Items;
        var updated = Library("（库内：1，2、5-7）（搜索：3-4）").Items;
        var rule = Catalog.Confirm(Video(1), Misaka, Edit(original[1]), updated);
        Check(rule.Name == Series && rule.Anchor == "11", "Volatile episode ranges were persisted");
        var restored = JsonSerializer.Deserialize<SeasonRule>(JsonSerializer.Serialize(rule))!;
        Check(Catalog.KnownEpisode(Video(2), Misaka, restored)?.EpisodeId == "12" &&
            Catalog.KnownEpisode(Video(3), Misaka, restored) == null &&
            Catalog.KnownEpisode(Video(4), Misaka, restored) == null &&
            Catalog.KnownEpisode(Video(2, 0), Misaka, restored) == null &&
            Catalog.KnownEpisode(Video(2), LogVar, restored) == null, "Bad persistent library IDs");
        var repeated = Catalog.Confirm(Video(1), Misaka, Edit(original[1]), [.. updated, updated[0]]);
        Check(Catalog.KnownEpisode(Video(2), Misaka, repeated) == null, "Ambiguous number persisted");
        var oldRule = rule with { Name = original[0].Name };
        Check(Catalog.Match(Video(2), Misaka, oldRule, updated)?.EpisodeId == "12", "Existing rule lost a changing range");
        foreach (var i in new[] { 3, 4 })
        {
            Check(Catalog.Match(Video(i), Misaka, null, updated) == null &&
                  Catalog.Match(Video(i), Misaka, rule, updated) == null, "Selected an unavailable Misaka entry");
        }
        Check(Catalog.Match(Video(2), Misaka, null, [.. updated, updated[0]]) == null, "Ambiguous source auto-selected");
        Check(Catalog.Match(Video(2), Misaka, null, Library("（剧场版）").Items) == null, "Stripped meaningful title suffix");
    }

    static void LogVarRotation()
    {
        var original = Aggregated(1, 2).Items;
        var source = original[0].Source;
        Check(source.Reference.StartsWith("ref:", StringComparison.Ordinal) && !source.Reference.Contains("example.org"),
            "Compound reference was lost or stored in plain text");
        Check(Catalog.Match(Video(2), LogVar, null, original) == source, "Failed to parse standard LogVar TV suffix");
        var current = Aggregated(901, 902).Items;
        Check(Upstream.Resolve(current, source) == "902", "Did not resolve a rotated ID");
        Check(Upstream.Resolve([current[0], current[0]], source) == null, "Ambiguous link resolved");
        Check(Upstream.Resolve(current, source with { Reference = "different" }) == null, "Mismatched link resolved");
        Check(Upstream.Resolve(current, source with { Title = "旧标题" }) == null, "Mismatched title resolved");
        var rule = Catalog.Confirm(Video(2), LogVar, Edit(original[0]), current);
        Check(rule.LibraryEpisodes == null && Catalog.KnownEpisode(Video(2), LogVar, rule) == null,
            "Persisted a short-lived ID in a LogVar season");
        var moved = current.Select(c => c with { Row = 3 }).ToList();
        moved.Add(current[1] with { Row = 1, Source = current[1].Source with { EpisodeId = "404" } });
        Check(Catalog.Match(Video(1), LogVar, rule, moved)?.EpisodeId == "901", "Used row position instead of stable identity");
        Check(Catalog.Match(Video(1), LogVar, rule, [current[1]]) == null, "Missing anchor should stop auto-selection");
    }

    static void ExplicitNumbering()
    {
        var items = Page(LogVar, new { animes = new[] {
            Row(Series,
                new { episodeId = 10, episodeTitle = "预告", url = "10" },
                new { episodeId = 11, episodeTitle = "【dandan】 EP. 7: Arrival", url = "11" },
                new { episodeId = 12, episodeTitle = "第3集 回航", episodeIndex = 4, url = "12" },
                new { episodeId = 13, episodeTitle = "启程", episodeNumber = "2", url = "13" },
                new { episodeId = 14, episodeTitle = "第1话 无引用" },
                new { episodeId = 15, episodeTitle = "冲突", episodeNumber = 5, episodeIndex = 6, url = "15" })
        } }).Items;
        Check(items.Select(c => c.Index).SequenceEqual(new int?[] { null, 7, null, 2, 1, null }), "Guessed or conflicting episode number");
        Check(Catalog.Match(Video(1), LogVar, null, items) == null, "Matched without a stable reference");
        Check(Catalog.Match(Video(2), LogVar, null, items)?.EpisodeId == "13", "Explicit episodeNumber ignored");
        Check(Catalog.Match(Video(2, 2), LogVar, null, items) == null, "Season two matched unqualified season one");
    }

    static void Specials()
    {
        var options = new Options { AutoSearch = true };
        var special = Video(1, 0);
        var list = Library().Items;
        var rule = Catalog.Confirm(Video(1), Misaka, Edit(list[1]), list);
        Check(Catalog.AutoBlock(special, options) == "non-regular" && Catalog.SeasonKey(special) == null &&
              Catalog.Match(special, Misaka, null, list) == null && Catalog.Match(special, Misaka, rule, list) == null,
              "Specials must not fall back to regular episode one");
        var combined = Video(1);
        combined.IndexNumberEnd = 2;
        Check(Catalog.AutoBlock(combined, options) == "non-regular" && Catalog.SeasonKey(combined) == null, "Combined file accepted");
        Check(Catalog.AutoBlock(new Movie(), options) == "non-regular", "Movie auto-selection enabled");
    }

    static void Bridge()
    {
        const string index = "<html><head><script defer src=\"main.jellyfin.bundle.js\"></script></head></html>";
        var html = WebBridge.Transform(index, true, false)!;
        Check(html.IndexOf("data-jf-danmaku", StringComparison.Ordinal) >= 0 &&
              html.IndexOf("data-jf-danmaku", StringComparison.Ordinal) < html.IndexOf("main.jellyfin", StringComparison.Ordinal) &&
              WebBridge.Transform(html, true, false) == html, "Loader order or idempotence changed");
        const string config = """{"plugins":["existing","htmlVideoPlayer/plugin"],"untouched":1}""";
        var transformed = WebBridge.Transform(config, false, false)!;
        using var doc = JsonDocument.Parse(transformed);
        var plugins = doc.RootElement.GetProperty("plugins").EnumerateArray().Select(p => p.GetString());
        Check(plugins.SequenceEqual(["existing","htmlVideoPlayer/plugin","JfDanmakuFactoryV1"]) &&
              doc.RootElement.GetProperty("untouched").GetInt32() == 1 &&
              WebBridge.Transform(transformed, false, false) == transformed, "Unexpected registration or duplicate factory");
        Check(WebBridge.Transform("""{"plugins":[]}""", false, false) == null, "Missing HTML player accepted");
        Check(WebBridge.Transform("<script src=\"ede.user.js\"></script>" + index, true, false) == null, "Competing legacy script accepted");
    }

    public static async Task Main()
    {
        await ReuseAndIsolation();
        await SavedSeason();
        await SharedRefresh().WaitAsync(TimeSpan.FromSeconds(10));
        await IncompleteResponses();
        MisakaSelection();
        LogVarRotation();
        var compatible = new Provider { Kind = "dandan", Id = Guid.NewGuid() };
        var generic = Page(compatible, new { animes = new[] { Row(Series,
            new { episodeId = "601", episodeTitle = "第1集 首集" },
            new { episodeId = "602", episodeTitle = "第2集 下集" }) } });
        var chosen = Catalog.Confirm(Video(1), compatible, Edit(generic.Items[0]), generic.Items);
        Check(Catalog.Match(Video(2), compatible, chosen, generic.Items)?.EpisodeId == "602" &&
            chosen.LibraryEpisodes == null, "Compatible API requires provider-specific fields");
        ExplicitNumbering();
        Specials();
        Bridge();
        Console.WriteLine("PASS: search cache, isolation, cancellation, refresh, pagination, Misaka, LogVar, numbering, specials, Web bridge");
    }
}
