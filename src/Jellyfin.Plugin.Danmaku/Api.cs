using System.Text.Json;
using MediaBrowser.Common.Api;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.Danmaku;

[ApiController]
[Route("Danmaku")]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class DanmakuController(Storage store, Catalog catalog, Upstream upstream, WebBridge bridge,
    ILibraryManager library, ILogger<DanmakuController> logger) : ControllerBase
{
    static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    sealed record Ticket(Guid User, Guid Item, long Revision, Source Source, string? Bili = null,
        string? SeasonKey = null, string? SeriesTitle = null, int? Index = null);
    static readonly MemoryCache Temporary = new(new MemoryCacheOptions { SizeLimit = 5000 });

    IActionResult Reply(object output, int status = 200) => new JsonResult(output, JsonOptions) { StatusCode = status };
    async Task<IActionResult> Handle(Func<Task<object>> request)
    {
        try { return Reply(await request()); }
        catch (Problem p) { return Reply(new { Error = p.Message }, p.Status); }
        catch (OperationCanceledException) { return StatusCode(499); }
        catch (Exception ex)
        {
            logger.LogWarning("Danmaku request failed ({Type})", ex.GetType().Name);
            return Reply(new { Error = "server-error" }, 500);
        }
    }
    Task<IActionResult> Run(Func<object> request) => Handle(() => Task.FromResult(request()));

    [AllowAnonymous, HttpGet("start.js")]
    public IActionResult Boot()
    {
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(WebBridge.Resource("start.js"), "text/javascript; charset=utf-8");
    }

    [AllowAnonymous, HttpGet("bridge.js")]
    public IActionResult Script()
    {
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        return File(WebBridge.Resource("bridge.js"), "text/javascript; charset=utf-8");
    }

    [HttpGet("Chinese/{script}")]
    public Task<IActionResult> Chinese(string script) => Run(() =>
    {
        var user = catalog.Actor(User);
        if (!Catalog.Allowed(user, store.Settings.Options)) throw new Problem("playback-unavailable", 403);
        string prefix = script switch
        {
            "simplified" => "TS",
            "traditional" => "ST",
            _ => throw new Problem("invalid-script")
        };
        static string Read(string file)
        {
            using var reader = new StreamReader(WebBridge.Resource("OpenCC." + file + ".txt"));
            return reader.ReadToEnd();
        }
        return new { Characters = Read(prefix + "Characters"), Phrases = Read(prefix + "Phrases") };
    });

    [HttpGet("Me")]
    public Task<IActionResult> Me() => Run(() =>
    {
        var user = catalog.Actor(User);
        var cfg = store.Settings;
        var opt = cfg.Options;
        var allowed = Catalog.Allowed(user, opt) && store.Fault == "";
        var search = allowed && opt.AllowUserSearch;
        var providers = cfg.Providers.Where(p => search && p.Enabled);
        return new { Allowed = allowed, Admin = Catalog.IsAdmin(user), Preferences = store.ForUser(user.Id),
            CanSearch = search, CanReadXml = allowed && opt.AllowLocalXml,
            LinkProviders = providers.Where(p => p.Kind == "logvar").Select(p => p.Id),
            Primary = search ? opt.Primary : (Guid?)null,
            Providers = providers.Select(p => new { p.Id, p.Name }),
            Web = bridge.Status(), Version = WebBridge.Version };
    });

    [HttpPut("Me/Preferences")]
    public Task<IActionResult> Preferences([FromBody] Preferences value) => Run(() =>
    {
        var user = catalog.Actor(User);
        if (!Catalog.Allowed(user, store.Settings.Options)) throw new Problem("playback-unavailable", 403);
        store.UpdatePreferences(user.Id, value);
        return value;
    });

    [HttpDelete("Me/Preferences")]
    public Task<IActionResult> ResetPreferences() => Run(() =>
    {
        var user = catalog.Actor(User);
        if (!Catalog.Allowed(user, store.Settings.Options)) throw new Problem("playback-unavailable", 403);
        store.UpdatePreferences(user.Id, null);
        return store.ForUser(user.Id);
    });

    [HttpGet("Items/{itemId:guid}/Sources")]
    public Task<IActionResult> GetSources(Guid itemId) => Run(() =>
    {
        var user = catalog.Actor(User);
        var cfg = store.Settings;
        var v = catalog.VideoFor(itemId, user, cfg.Options);
        var b = store.Library.Items.GetValueOrDefault(itemId);
        var seasonProvider = cfg.Options.AllowUserSearch && Catalog.SeasonKey(v) is string key
            ? cfg.Seasons.GetValueOrDefault(key)?.ProviderId : null;
        return new { Name = Catalog.Label(v), Season = v.ParentIndexNumber, Episode = v.IndexNumber, SeasonProvider = seasonProvider,
            State = b == null ? "unbound" :
            !Catalog.SameMedia(b, v) ? "media-changed" : b.Paused ? "paused" : b.State,
            Sources = b?.Sources.Select((s, i) => new { Index = i, Name = cfg.Providers.FirstOrDefault(p => p.Id == s.ProviderId)?.Name,
            Title = s.Title }) };
    });

    // Canonical public Bilibili video identifiers only. No general URL forwarding.
    [HttpPost("Items/{itemId:guid}/Bilibili"), RequestSizeLimit(4096)]
    public Task<IActionResult> Bilibili(Guid itemId, [FromBody] VideoPick input) => Run(() =>
    {
        var user = catalog.Actor(User);
        var cfg = store.Settings;
        catalog.VideoFor(itemId, user, cfg.Options);
        if (!cfg.Options.AllowUserSearch) throw new Problem("forbidden", 403);
        if (!input.Direct && Catalog.Select(cfg, input.ProviderId).Kind != "logvar") throw new Problem("invalid-provider");
        var video = Upstream.BiliKey(input.Video, input.Direct);
        Throttle(user.Id);
        var ticket = Guid.NewGuid();
        Temporary.Set(ticket, new Ticket(user.Id, itemId, cfg.Revision, new Source { ProviderId = input.Direct ? Guid.Empty : input.ProviderId }, video),
            new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5) });
        return new { Ticket = ticket, Name = video };
    });

    static void Throttle(Guid userId)
    {
        var key = $"rate-{userId}";
        lock (Temporary)
        {
            if (Temporary.TryGetValue(key, out _)) throw new Problem("try-later", 429);
            Temporary.Set(key, 1, new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromSeconds(3) });
        }
    }

    [HttpGet("Items/{itemId:guid}/Search")]
    public Task<IActionResult> Find(Guid itemId, [FromQuery] Guid providerId, CancellationToken ct)
        => PlayerChoices(itemId, new PlayerSearch(providerId), false, ct);

    [HttpPost("Items/{itemId:guid}/Search"), RequestSizeLimit(4096)]
    public Task<IActionResult> SearchTitles(Guid itemId, [FromBody] PlayerSearch input, CancellationToken ct)
        => PlayerChoices(itemId, input, true, ct);

    Task<IActionResult> PlayerChoices(Guid itemId, PlayerSearch input, bool grouped, CancellationToken ct) => Handle(async () =>
    {
        var user = catalog.Actor(User);
        var cfg = store.Settings;
        var v = catalog.VideoFor(itemId, user, cfg.Options);
        if (!cfg.Options.AllowUserSearch) throw new Problem("forbidden", 403);
        var p = Catalog.Select(cfg, input.ProviderId);
        var label = Catalog.Label(v);
        var rule = cfg.Seasons.GetValueOrDefault(Catalog.SeasonKey(v) ?? "");
        if (rule?.ProviderId != p.Id) rule = null;
        var keyword = input.Keyword?.Trim() ?? (grouped ? rule?.Keyword : null) ?? label;
        if (keyword.Length is 0 or > 120 || keyword.Any(char.IsControl) ||
            keyword.Contains("://", StringComparison.Ordinal) || keyword.StartsWith("//", StringComparison.Ordinal))
            throw new Problem("invalid-keyword");
        Throttle(user.Id);
        var page = await upstream.Search(p, keyword, cfg.Revision, ct, refresh: input.Keyword != null);
        var choices = page.Items;
        var partial = page.Partial;
        if (store.Settings.Revision != cfg.Revision) throw new Problem("stale", 409);
        var eligible = choices.Where(x => p.Kind != "misaka" || x.InLibrary == true).ToArray();
        // Only a deliberate request for this video's title may change playback automatically.
        // Typed aliases and non-regular items always require explicit selection.
        Source? match = null;
        if (grouped && !partial && input.Keyword == null && Catalog.AutoBlock(v, cfg.Options with { AutoSearch = true }) == "")
        {
            match = Catalog.Match(v, p, rule, choices);
        }
        var seasonKey = grouped && !partial && Catalog.IsAdmin(user) && Catalog.AutoBlock(v, cfg.Options) == ""
            ? Catalog.SeasonKey(v) : null;
        var results = new List<object>();
        foreach (var c in eligible.Take(grouped ? 800 : 250))
        {
            var id = Guid.NewGuid();
            bool canReuse = seasonKey != null && c.Index == v.IndexNumber && Catalog.Eligible(c, p);
            Temporary.Set(id, new Ticket(user.Id, itemId, cfg.Revision, c.Source, SeasonKey: canReuse ? seasonKey : null,
                SeriesTitle: canReuse ? c.Name : null, Index: c.Index), new MemoryCacheEntryOptions
                { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5) });
            if (grouped)
                results.Add(new { Ticket = id, c.Name, c.Episode, c.Index, c.Row, c.Track, CanReuse = canReuse, Recommended = ReferenceEquals(match, c.Source) });
            else results.Add(new { Ticket = id, c.Name, c.Episode });
        }
        if (grouped) return new { Items = results, Partial = partial, NotInLibrary = choices.Count - eligible.Length };
        return results;
    });

    async Task<(Source? Source, string Status)> AutoMatch(Video video, Settings cfg, CancellationToken ct)
    {
        var block = Catalog.AutoBlock(video, cfg.Options);
        if (block.Length > 0) return (null, block);
        var season = Catalog.SeasonKey(video);
        var rule = season == null ? null : cfg.Seasons.GetValueOrDefault(season);
        var p = Catalog.Select(cfg, rule?.ProviderId ?? cfg.Options.Primary);
        if (Catalog.KnownEpisode(video, p, rule) is Source known) return (known, "season-matched");
        var keyword = rule?.Keyword ?? Catalog.Label(video);
        if (string.IsNullOrWhiteSpace(keyword)) return (null, "no-unique-match");
        var page = await upstream.Search(p, keyword, cfg.Revision, ct);
        var source = page.Partial ? null : Catalog.Match(video, p, rule, page.Items);
        // A series may have gained episodes since the previous playback.
        if (source == null && page.Cached)
        {
            page = await upstream.Search(p, keyword, cfg.Revision, ct, refresh: true);
            source = page.Partial ? null : Catalog.Match(video, p, rule, page.Items);
        }
        if (p.Kind == "misaka" && source == null && page.Items.Any(x => x.Index == video.IndexNumber)
            && !page.Items.Any(x => x.Index == video.IndexNumber && x.InLibrary == true))
            return (null, "not-in-library");
        if (rule != null) return (source, source == null ? "season-unavailable" : "season-matched");
        return (source, source == null ? "no-unique-match" : "matched");
    }

    [HttpPut("Admin/Items/{itemId:guid}/Season"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> SetSeason(Guid itemId, [FromBody] SeasonEdit edit, CancellationToken ct) => Handle(async () =>
    {
        var cfg = store.Settings;
        var video = catalog.VideoFor(itemId, catalog.Actor(User, true), cfg.Options, true);
        if (cfg.Revision != edit.Revision) throw new Problem("stale", 409);
        var key = Catalog.SeasonKey(video) ?? throw new Problem("non-regular");
        var p = Catalog.Select(cfg, edit.ProviderId);
        var found = await upstream.Search(p, edit.Keyword, cfg.Revision, ct, refresh: true);
        if (found.Partial) throw new Problem("season-uncertain", 409);
        var rule = Catalog.Confirm(video, p, edit, found.Items);
        var revision = store.SetSeason(cfg.Revision, key, rule);
        upstream.Remember(p, edit.Keyword, revision, found);
        return new { Revision = revision };
    });

    // A player can propose only a server-issued search result for this user and episode.
    // Recheck against a fresh index before saving a shared season rule.
    [HttpPut("Admin/Items/{itemId:guid}/SeasonChoice"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> SeasonChoice(Guid itemId, [FromBody] PlayerSeason input, CancellationToken ct, [FromQuery] bool preview = false) => Handle(async () =>
    {
        var user = catalog.Actor(User, true);
        var cfg = store.Settings;
        var video = catalog.VideoFor(itemId, user, cfg.Options);
        var key = Catalog.SeasonKey(video);
        if (!cfg.Options.AllowUserSearch || key == null || Catalog.AutoBlock(video, cfg.Options) != "")
            throw new Problem("non-regular", 409);
        if (!Temporary.TryGetValue(input.Ticket, out Ticket? t) || t == null || t.User != user.Id ||
            t.Item != itemId || t.SeasonKey != key || t.SeriesTitle == null || t.Index != video.IndexNumber)
            throw new Problem("ticket-expired", 403);
        if (t.Revision != cfg.Revision) throw new Problem("stale", 409);
        var s = t.Source;
        var p = Catalog.Select(cfg, s.ProviderId);
        var page = await upstream.Search(p, s.Keyword, cfg.Revision, ct, refresh: true);
        if (page.Partial) throw new Problem("season-uncertain", 409);
        var edit = new SeasonEdit(cfg.Revision, p.Id, s.Keyword, s.EpisodeId, t.SeriesTitle, s.Title, s.Reference);
        var rule = Catalog.Confirm(video, p, edit, page.Items);
        if (preview)
        {
            if (cfg.Revision != store.Settings.Revision) throw new Problem("stale", 409);
            return new { Saved = false, Verified = true, LibraryCount = rule.LibraryEpisodes?.Count ?? 0 };
        }
        ct.ThrowIfCancellationRequested();
        var revision = store.SetSeason(cfg.Revision, key, rule);
        upstream.Remember(p, s.Keyword, revision, page);
        var replacement = Guid.NewGuid();
        Temporary.Set(replacement, new Ticket(user.Id, itemId, revision, s),
            new MemoryCacheEntryOptions { Size = 1, AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5) });
        return new { Saved = true, Ticket = replacement };
    });

    [HttpDelete("Admin/Items/{itemId:guid}/Season"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> DeleteSeason(Guid itemId, [FromQuery] long revision) => Run(() =>
    {
        var video = catalog.VideoFor(itemId, catalog.Actor(User, true), store.Settings.Options, true);
        var key = Catalog.SeasonKey(video) ?? throw new Problem("non-regular");
        return new { Revision = store.SetSeason(revision, key, null) };
    });

    [HttpGet("Admin/Items/{itemId:guid}/AutoMatch"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> AutoPreview(Guid itemId, CancellationToken ct) => Handle(async () =>
    {
        var cfg = store.Settings;
        var v = catalog.VideoFor(itemId, catalog.Actor(User, true), cfg.Options, true);
        var check = await AutoMatch(v, cfg, ct);
        if (store.Settings.Revision != cfg.Revision) throw new Problem("stale", 409);
        var b = store.Library.Items.GetValueOrDefault(itemId);
        bool existing = b != null;
        bool same = existing && check.Source != null && b!.Sources.Any(s =>
            s.ProviderId == check.Source.ProviderId && (Catalog.Select(cfg, s.ProviderId).Kind == "logvar"
                ? s.Reference == check.Source.Reference && s.Title == check.Source.Title : s.EpisodeId == check.Source.EpisodeId));
        return new { check.Status, Provider = cfg.Providers.FirstOrDefault(p => p.Id == check.Source?.ProviderId)?.Name, EpisodeId = check.Source?.EpisodeId, Existing = existing, Same = same };
    });

    [HttpGet("Items/{itemId:guid}/Comments")]
    public Task<IActionResult> Comments(Guid itemId, [FromQuery] int index = 0, [FromQuery] bool local = false,
        [FromQuery] Guid? ticket = null, [FromQuery] string? mediaSourceId = null, CancellationToken ct = default) => Handle(async () =>
    {
        var user = catalog.Actor(User);
        var cfg = store.Settings;
        var opt = cfg.Options;
        var v = catalog.VideoFor(itemId, user, opt);
        if (!string.IsNullOrEmpty(mediaSourceId) && (!Guid.TryParse(mediaSourceId, out var m) || m != itemId))
            return new Results("alternate-media", "", 0, []);
        if (local)
        {
            if (!opt.AllowLocalXml) throw new Problem("xml-disabled", 403);
            var lines = Upstream.Local(v.Path);
            return new Results(lines.Length > 0 ? "local" : "empty", "XML", 0, lines);
        }
        var b = store.Library.Items.GetValueOrDefault(itemId);
        Source? source = null;
        int shift = 0;
        string state = "temporary";
        string? bili = null;
        if (ticket.HasValue)
        {
            if (!opt.AllowUserSearch || !Temporary.TryGetValue(ticket.Value, out Ticket? t) || t == null ||
                t.Item != itemId || t.User != user.Id || t.Revision != cfg.Revision)
                throw new Problem("ticket-expired", 403);
            source = t.Source;
            bili = t.Bili;
        }
        else if (b != null)
        {
            if (!Catalog.SameMedia(b, v)) return new Results("media-changed", "", 0, []);
            if (b.Paused) return new Results("paused", "", 0, []);
            if (b.Sources.Length == 0) return new Results(b.State, "", 0, []);
            if (index < 0 || index >= b.Sources.Length) throw new Problem("invalid-source");
            source = b.Sources[index];
            shift = b.OffsetMs;
            state = b.State;
        }
        else
        {
            (source, state) = await AutoMatch(v, cfg, ct);
        }
        if (source == null) return new Results(state, "", 0, []);
        bool direct = bili != null && source.ProviderId == Guid.Empty;
        var provider = direct ? new Provider { Name = "B 站直读", Kind = "direct" } : Catalog.Select(cfg, source.ProviderId);
        Parsed result;
        try { result = await upstream.Fetch(provider, source, cfg.Revision, ct, bili); }
        catch (Problem error) when (state == "season-matched" && provider.Kind == "misaka" &&
            error.Message == "source-expired")
        {
            // A library rebuild may have replaced the saved ID. Never guess a new season or provider.
            var rule = cfg.Seasons.GetValueOrDefault(Catalog.SeasonKey(v) ?? "");
            if (rule == null) throw;
            var refreshed = await upstream.Search(provider, rule.Keyword, cfg.Revision, ct, refresh: true);
            var alternative = refreshed.Partial ? null : Catalog.Match(v, provider, rule, refreshed.Items);
            if (alternative == null || alternative.EpisodeId == source.EpisodeId) throw;
            result = await upstream.Fetch(provider, alternative, cfg.Revision, ct);
        }
        if (cfg.Revision != store.Settings.Revision || !ReferenceEquals(b, store.Library.Items.GetValueOrDefault(itemId)))
            throw new Problem("stale", 409);
        return new Results(result.Lines.Length == 0 ? "empty" : state, provider.Name, shift, result.Lines, result.Stats);
    });

    object AdminView()
    {
        var cfg = store.Settings;
        var records = store.Library;
        return new
        {
            cfg.Revision, cfg.Options, SeasonCount = cfg.Seasons.Count, Web = bridge.Status(true), Version = WebBridge.Version,
            store.Fault, BindingRevision = records.Revision, Count = records.Items.Count,
            States = records.Items.Values.GroupBy(x => x.Paused ? "paused" : x.State).ToDictionary(g => g.Key, g => g.Count()),
            Providers = cfg.Providers.Select(p => new { p.Id, p.Name, p.Kind, p.Address, p.Enabled, HasToken = p.Secret != "" }),
            Libraries = library.GetVirtualFolders(false).Where(l => Guid.TryParse(l.ItemId, out _))
                .Select(l => new { Id = Guid.Parse(l.ItemId), l.Name })
        };
    }

    [HttpGet("Admin"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Admin() => Run(() => { catalog.Actor(User, true); return AdminView(); });

    [HttpPost("Admin/Providers/Test"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Test([FromBody] ProviderEdit provider, CancellationToken ct) => Handle(async () =>
    {
        catalog.Actor(User, true);
        return await upstream.Probe(store.Resolve(provider, store.Settings, true), ct);
    });

    [HttpPut("Admin"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Configure([FromBody] SettingsEdit edit, CancellationToken ct) => Handle(async () =>
    {
        catalog.Actor(User, true);
        var libraries = library.GetVirtualFolders(false).Select(l => Guid.TryParse(l.ItemId, out var g) ? g : Guid.Empty).ToHashSet();
        if (edit.Options?.Libraries == null || edit.Options.Libraries.Any(id => id == Guid.Empty || !libraries.Contains(id)))
            throw new Problem("invalid-options");
        var snapshot = store.Settings;
        if (snapshot.Revision != edit.Revision) throw new Problem("stale", 409);
        if (edit.Providers is null || edit.Providers.Length > 12) throw new Problem("invalid-options");
        foreach (var input in edit.Providers)
        {
            var candidate = store.Resolve(input, snapshot, true);
            var old = snapshot.Providers.FirstOrDefault(p => p.Id == candidate.Id);
            if (candidate.Enabled && (old is null || !old.Enabled || candidate.Secret != old.Secret ||
                candidate.Address != old.Address || candidate.Kind != old.Kind))
                await upstream.Probe(candidate, ct);
        }
        ct.ThrowIfCancellationRequested();
        store.Save(edit);
        return AdminView();
    });

    [HttpGet("Admin/Bindings/Export"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Export(CancellationToken ct) => Run(() =>
    {
        var actor = catalog.Actor(User, true);
        var cfg = store.Settings;
        var data = store.Library;
        if (store.Fault != "") throw new Problem(store.Fault, 503);
        var items = new List<Binding>(data.Items.Count);
        var skipped = new Dictionary<string, int>();
        foreach (var b in data.Items.Values.OrderBy(row => row.ItemId))
        {
            ct.ThrowIfCancellationRequested();
            try
            {
                var v = catalog.VideoFor(b.ItemId, actor, cfg.Options, true);
                if (!Catalog.SameMedia(b, v)) throw new Problem("media-changed");
                items.Add(b);
            }
            catch (Problem p)
            {
                skipped[p.Message] = skipped.GetValueOrDefault(p.Message) + 1;
            }
        }
        if (store.Settings.Revision != cfg.Revision || store.Library.Revision != data.Revision)
            throw new Problem("stale", 409);
        var used = items.SelectMany(b => b.Sources).Select(s => s.ProviderId).ToHashSet();
        return new { Schema = 1, data.Revision, Items = items, Skipped = skipped,
            Providers = cfg.Providers.Where(p => used.Contains(p.Id)).Select(p => new { p.Id, p.Name, p.Kind }) };
    });

    [HttpPost("Admin/Bindings/Preview"), Authorize(Policy = Policies.RequiresElevation), RequestSizeLimit(8388608)]
    public Task<IActionResult> Preview([FromBody] Import import, CancellationToken ct) => Run(() =>
    {
        var cfg = store.Settings;
        var data = store.Library;
        var result = catalog.Review(import, catalog.Actor(User, true), cfg, data, false, ct);
        return new { Count = result.Accepted.Length, result.Unchanged, result.Skipped, data.Revision, ConfigRevision = cfg.Revision };
    });

    [HttpPost("Admin/Bindings/Apply"), Authorize(Policy = Policies.RequiresElevation), RequestSizeLimit(8388608)]
    public Task<IActionResult> Apply([FromBody] Import import, [FromQuery] long configRevision, CancellationToken ct) => Run(() =>
    {
        var cfg = store.Settings;
        if (cfg.Revision != configRevision) throw new Problem("stale", 409);
        var result = catalog.Review(import, catalog.Actor(User, true), cfg, store.Library, false, ct);
        if (result.Skipped.Count > 0) return new { Applied = false, result.Skipped };
        ct.ThrowIfCancellationRequested();
        var rev = store.UpdateBindings(import.Revision, cfg.Revision, result.Accepted, false);
        return new { Applied = true, Count = result.Accepted.Length, Revision = rev, result.Unchanged };
    });

    [HttpGet("Admin/Items/{itemId:guid}"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Item(Guid itemId) => Run(() =>
    {
        var actor = catalog.Actor(User, true);
        var data = store.Library;
        var cfg = store.Settings;
        var v = catalog.VideoFor(itemId, actor, cfg.Options, true);
        var key = Catalog.SeasonKey(v);
        var b = data.Items.GetValueOrDefault(itemId);
        return new { Title = Catalog.Label(v), v.Name, data.Revision, Media = Catalog.Describe(v),
            CanSetSeason = key != null, Rule = key == null ? null : cfg.Seasons.GetValueOrDefault(key),
            Binding = b, Changed = b != null && !Catalog.SameMedia(b, v) };
    });

    [HttpPut("Admin/Items/{itemId:guid}"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Manual(Guid itemId, [FromBody] Import import, CancellationToken ct) => Run(() =>
    {
        var cfg = store.Settings;
        var result = catalog.Review(import, catalog.Actor(User, true), cfg, store.Library, true, ct);
        if (result.Accepted.Length != 1 || result.Accepted[0].ItemId != itemId) throw new Problem("invalid-binding", 409);
        return new { Revision = store.UpdateBindings(import.Revision, cfg.Revision, result.Accepted, true) };
    });

    [HttpGet("Admin/Search"), Authorize(Policy = Policies.RequiresElevation)]
    public Task<IActionResult> Search([FromQuery] Guid providerId, [FromQuery] string keyword, CancellationToken ct)
        => Handle(async () =>
    {
        catalog.Actor(User, true);
        var cfg = store.Settings;
        var provider = Catalog.Select(cfg, providerId);
        return (await upstream.Search(provider, keyword, cfg.Revision, ct, refresh: true)).Items;
    });
}
