using System.Security.Claims;
using System.Text.RegularExpressions;
using Jellyfin.Data;
using Jellyfin.Database.Implementations.Entities;
using Jellyfin.Database.Implementations.Enums;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Entities.Movies;
using MediaBrowser.Controller.Entities.TV;
using MediaBrowser.Controller.Library;
using MediaBrowser.Model.Library;

namespace Jellyfin.Plugin.Danmaku;

public sealed record ReviewResult(Binding[] Accepted, List<object> Skipped, int Unchanged);

public sealed class Catalog(ILibraryManager library, IUserManager users)
{
    public User Actor(ClaimsPrincipal principal, bool admin = false)
    {
        if (principal.Identity?.IsAuthenticated != true ||
            string.Equals(principal.FindFirst("Jellyfin-IsApiKey")?.Value, "true", StringComparison.OrdinalIgnoreCase)
            || !Guid.TryParse(principal.FindFirst("Jellyfin-UserId")?.Value, out var uid) || uid == Guid.Empty)
            throw new Problem("user-required", 403);
        var user = users.GetUserById(uid);
        if (user == null || user.HasPermission(PermissionKind.IsDisabled) ||
            (admin && !user.HasPermission(PermissionKind.IsAdministrator))) throw new Problem("forbidden", 403);
        return user;
    }
    public static bool IsAdmin(User user) => user.HasPermission(PermissionKind.IsAdministrator);
    public static bool Allowed(User user, Options opt) => opt.Enabled &&
        user.HasPermission(PermissionKind.EnableMediaPlayback);

    public Video VideoFor(Guid id, User user, Options opt, bool adminPreview = false)
    {
        if (!adminPreview && !Allowed(user, opt)) throw new Problem("playback-unavailable", 403);
        var video = library.GetItemById<Video>(id, user);
        if (video is not (Episode or Movie) || video.GetPlayAccess(user) != PlayAccess.Full)
            throw new Problem("not-visible", 404);
        if (!library.GetCollectionFolders(video).Any(f => opt.Libraries.Contains(f.Id)))
            throw new Problem("outside-library", 404);
        return video;
    }

    public static bool SameMedia(Binding b, Video v) =>
        b.ItemId == v.Id && b.Size == (v.Size ?? 0)
        && v.RunTimeTicks is > 0 && b.Ticks > 0 && Math.Abs((double)b.Ticks - v.RunTimeTicks.Value) <= 10000
        && (v is Movie ? b.Season == null && b.Episode == null :
            b.Season == v.ParentIndexNumber && b.Episode == v.IndexNumber);

    public static Binding Describe(Video v) => new()
    {
        ItemId = v.Id, Size = v.Size ?? 0, Ticks = v.RunTimeTicks ?? 0,
        Season = v is Movie ? null : v.ParentIndexNumber, Episode = v is Movie ? null : v.IndexNumber
    };
    public static string Label(Video v) => v is Episode ep ? ep.SeriesName ?? "" : v.Name;
    public static Provider Select(Settings cfg, Guid id) =>
        cfg.Providers.FirstOrDefault(p => p.Id == id && p.Enabled) ?? throw new Problem("provider-disabled", 409);

    public ReviewResult Review(Import import, User actor, Settings cfg, LibraryData catalog, bool manual, CancellationToken ct)
    {
        if (catalog.Revision != import.Revision) throw new Problem("stale", 409);
        if (import.Items is not { Length: > 0 and <= 5000 } || manual && import.Items.Length != 1)
            throw new Problem("invalid-batch");
        var accepted = new List<Binding>();
        var seen = new HashSet<Guid>();
        var skipped = new List<object>();
        int unchanged = 0;
        foreach (var b in import.Items)
        {
            ct.ThrowIfCancellationRequested();
            if (b == null || !seen.Add(b.ItemId) || b.ItemId == Guid.Empty) throw new Problem("duplicate-item");
            try
            {
                if (b.State is not ("bound" or "manual" or "calibrated" or "deferred" or "hold" or "remove") ||
                    b.State == "remove" && !manual || b.Sources == null || b.Sources.Length > 12 ||
                    b.Sources.Length == 0 && b.State is not ("deferred" or "remove") ||
                    b.State == "deferred" && (b.Paused || b.Sources.Length > 0) ||
                    b.OffsetMs is < -3600000 or > 3600000 || b.Note is not { Length: <= 180 } ||
                    b.Sources.Any(s => s is null || !Upstream.ValidId(s.EpisodeId) ||
                        s.Reference is not { Length: <= 900 } || s.Title is not { Length: <= 220 } ||
                        s.Keyword is not { Length: <= 120 } || !cfg.Providers.Any(p => p.Id == s.ProviderId)) ||
                    b.Sources.DistinctBy(s => (s.ProviderId, s.EpisodeId)).Count() != b.Sources.Length ||
                    b.Sources.Any(s => cfg.Providers.Any(p => p.Id == s.ProviderId && p.Kind == "logvar") &&
                        (string.IsNullOrWhiteSpace(s.Keyword) || string.IsNullOrWhiteSpace(s.Title))))
                    throw new Problem("invalid-binding");
                var video = VideoFor(b.ItemId, actor, cfg.Options, true);
                if (!SameMedia(b, video)) throw new Problem("media-changed");
                if (catalog.Items.TryGetValue(b.ItemId, out var old) && !manual)
                {
                    if (old with { Sources = b.Sources } == b && old.Sources.SequenceEqual(b.Sources))
                    {
                        unchanged++;
                        continue;
                    }
                    throw new Problem("binding-exists");
                }
                accepted.Add(b);
            }
            catch (Problem p) { skipped.Add(new { b.ItemId, Reason = p.Message }); }
        }
        return new ReviewResult(accepted.ToArray(), skipped, unchanged);
    }

    static readonly Regex SeasonFolder = new(@"^season[ _.-]*([0-9]{1,6})$",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(50));

    // The optional directory convention only applies to title-based searches.
    public static string AutoBlock(Video video, Options options)
    {
        if (!options.AutoSearch) return "auto-disabled";
        if (video is not Episode ep || ep.ParentIndexNumber is not > 0 || ep.IndexNumber is not > 0 ||
            ep.IndexNumberEnd > ep.IndexNumber)
            return "non-regular";
        if (!options.SeasonFoldersOnly) return "";
        var folders = (ep.Path ?? "").Replace('\\', '/').Split('/', StringSplitOptions.RemoveEmptyEntries);
        for (int i = folders.Length - 2; i >= 0; i--)
        {
            var match = SeasonFolder.Match(folders[i]);
            if (match.Success)
                return int.TryParse(match.Groups[1].Value, out int n) && n == ep.ParentIndexNumber ? "" : "season-mismatch";
        }
        return "season-folder-required";
    }

    public static string? SeasonKey(Video v) =>
        v is Episode ep && ep.SeriesId != Guid.Empty && ep.ParentIndexNumber > 0 && ep.IndexNumber > 0 &&
            !(ep.IndexNumberEnd > ep.IndexNumber)
            ? $"{ep.SeriesId:N}:{ep.ParentIndexNumber}" : null;

    static readonly Regex MisakaRange = new(@"(?:（(?:库内|搜索)：[0-9,\-，、\s]+）)+$",
        RegexOptions.CultureInvariant, TimeSpan.FromMilliseconds(50));

    static string SeriesTitle(Provider p, string name) =>
        p.Kind == "misaka" ? MisakaRange.Replace(name, "").TrimEnd() : name;

    internal static bool Eligible(Choice c, Provider p) => c.Index > 0 &&
        (p.Kind != "misaka" || c.InLibrary == true) &&
        (p.Kind != "logvar" || c.Source.Reference.Length > 0 && c.Episode.Length > 0);

    // A row number only groups episodes within one response. Re-locate the confirmed
    // episode on each lookup, even if the upstream reordered rows or rotated IDs.
    static string Anchor(Choice c, Provider p) => p.Kind == "logvar" ? c.Source.Reference : c.Source.EpisodeId;

    public static SeasonRule Confirm(Video v, Provider p, SeasonEdit edit, List<Choice> found)
    {
        var choices = found.Where(c => Eligible(c, p) && SeriesTitle(p, c.Name) == SeriesTitle(p, edit.Name) && c.Episode == edit.Title &&
            c.Index == v.IndexNumber && Anchor(c, p) == (p.Kind == "logvar" ? edit.Reference : edit.EpisodeId)).ToArray();
        if (choices.Length != 1) throw new Problem("season-uncertain", 409);
        var sample = choices[0];
        var rule = new SeasonRule(p.Id, edit.Keyword, SeriesTitle(p, sample.Name), sample.Track, sample.Index!.Value, Anchor(sample, p));
        if (Match(v, p, rule, found) == null) throw new Problem("season-uncertain", 409);
        if (p.Kind == "misaka")
        {
            var candidates = found.Where(c => c.Row == sample.Row && c.Track == sample.Track &&
                Eligible(c, p) && SeriesTitle(p, c.Name) == rule.Name).ToArray();
            var uniqueIds = candidates.GroupBy(c => c.Source.EpisodeId)
                .Where(g => g.Count() == 1).Select(g => g.Key).ToHashSet();
            var ids = candidates.GroupBy(c => c.Index!.Value)
                .Where(g => g.Count() == 1 && uniqueIds.Contains(g.First().Source.EpisodeId))
                .ToDictionary(g => g.Key, g => g.First().Source.EpisodeId);
            rule = rule with { LibraryEpisodes = ids };
        }
        return rule;
    }

    internal static Source? KnownEpisode(Video v, Provider p, SeasonRule? rule)
    {
        if (p.Kind != "misaka" || rule?.ProviderId != p.Id || v is not Episode ep ||
            ep.ParentIndexNumber is not > 0 || ep.IndexNumber is not > 0 || ep.IndexNumberEnd > ep.IndexNumber ||
            rule.LibraryEpisodes == null || !rule.LibraryEpisodes.TryGetValue(ep.IndexNumber.Value, out var id) ||
            !Upstream.ValidId(id)) return null;
        return new Source { ProviderId = p.Id, EpisodeId = id };
    }

    static readonly Regex TvSuffix = new(@"\([0-9]{4}\)【(?:TV动画|TV动画片|动画|电视剧)】from\s+[\w.-]+$",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase, TimeSpan.FromMilliseconds(50));

    public static Source? Match(Video video, Provider p, SeasonRule? rule, List<Choice> found)
    {
        if (video is not Episode ep || ep.ParentIndexNumber is not > 0 || ep.IndexNumber is not > 0)
            return null;
        var usable = found.Where(c => Eligible(c, p));
        var target = usable.Where(c => c.Index == ep.IndexNumber);
        if (rule != null)
        {
            var anchors = usable.Where(c => SeriesTitle(p, c.Name) == SeriesTitle(p, rule.Name) && c.Track == rule.Track &&
                c.Index == rule.Index && Anchor(c, p) == rule.Anchor).ToArray();
            if (anchors.Length != 1) return null;
            target = target.Where(c => c.Row == anchors[0].Row && c.Track == rule.Track);
        }
        else
        {
            string title = Label(video);
            if (string.IsNullOrWhiteSpace(title)) return null;
            var titles = new List<string> { $"{title} 第{ep.ParentIndexNumber}季", $"{title} Season {ep.ParentIndexNumber}" };
            string[] nums = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
            if (ep.ParentIndexNumber < nums.Length) titles.Add($"{title} 第{nums[ep.ParentIndexNumber.Value]}季");
            if (ep.ParentIndexNumber == 1) titles.Add(title);
            static string Normalize(string s) => string.Concat(s.Where(c => !char.IsWhiteSpace(c)));
            var exact = titles.Select(Normalize).ToHashSet(StringComparer.OrdinalIgnoreCase);
            target = target.Where(c => exact.Contains(Normalize(TvSuffix.Replace(SeriesTitle(p, c.Name), ""))));
        }
        var matches = target.Take(2).ToArray();
        return matches.Length == 1 ? matches[0].Source : null;
    }
}
