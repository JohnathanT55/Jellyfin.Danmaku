namespace Jellyfin.Plugin.Danmaku;

public sealed record Preferences
{
    public bool Enabled { get; init; } = true;
    public int Opacity { get; init; } = 80;
    public int Area { get; init; } = 60;
    public int FontSize { get; init; } = 25;
    public int TravelSeconds { get; init; } = 8;
    public int PerSecond { get; init; } = 10;
    public bool ShowFixed { get; init; } = true;
    public bool ShowTop { get; init; } = true;
    public bool ShowBottom { get; init; } = true;
    public bool ShowScroll { get; init; } = true;
    public bool ShowReverse { get; init; } = true;
    public bool AvoidOverlap { get; init; } = true;
    public bool Deduplicate { get; init; } = true;
    public bool Italic { get; init; }
    public bool Monochrome { get; init; }
    public int BlockOrigins { get; init; }
    public int Weight { get; init; } = 650;
    public int Outline { get; init; } = 1;
    public int FixedSeconds { get; init; } = 4;
    public string Typeface { get; init; } = "";
    public string Script { get; init; } = "original";
    public string Blocked { get; init; } = "";
    public bool Valid() => Opacity is >= 10 and <= 100 && Area is >= 10 and <= 100
        && FontSize is >= 12 and <= 64 && TravelSeconds is >= 3 and <= 20
        && PerSecond is >= 1 and <= 60 && Blocked is { Length: <= 1000 }
        && BlockOrigins is >= 0 and <= 15 && Weight is >= 100 and <= 900
        && FixedSeconds is >= 1 and <= 12 && Outline is >= 0 and <= 2
        && Script is "original" or "simplified" or "traditional"
        && Typeface is { Length: <= 80 } && Typeface.All(c => char.IsLetterOrDigit(c) || c is ' ' or '-' or '_');
}

public sealed record Provider
{
    public Guid Id { get; init; }
    public string Name { get; init; } = "";
    public string Kind { get; init; } = "misaka";
    public string Address { get; init; } = "";
    public string Secret { get; init; } = "";
    public bool Enabled { get; init; } = true;
}

public sealed record ProviderEdit
{
    public Guid Id { get; init; }
    public string Name { get; init; } = "";
    public string Kind { get; init; } = "misaka";
    public string Address { get; init; } = "";
    public string? Token { get; init; }
    public bool ClearToken { get; init; }
    public bool Enabled { get; init; } = true;
}

public sealed record Options
{
    public bool Enabled { get; init; }
    public bool WebEnabled { get; init; }
    public bool ReplaceLegacy { get; init; }
    public Guid[] Libraries { get; init; } = [];
    public Guid Primary { get; init; }
    public bool AutoSearch { get; init; }
    public bool SeasonFoldersOnly { get; init; }
    public bool AllowLocalXml { get; init; }
    public bool AllowUserSearch { get; init; }
    public Preferences Defaults { get; init; } = new();
}

public sealed record Settings
{
    public int Schema { get; init; } = 1;
    public long Revision { get; init; }
    public Options Options { get; init; } = new();
    public Provider[] Providers { get; init; } = [];
    public Dictionary<string, SeasonRule> Seasons { get; init; } = new();
}

public sealed record SettingsEdit(long Revision, Options Options, ProviderEdit[] Providers);
public sealed record Source
{
    public Guid ProviderId { get; init; }
    public string EpisodeId { get; init; } = "";
    public string Reference { get; init; } = "";
    public string Keyword { get; init; } = "";
    public string Title { get; init; } = "";
}

public sealed record Binding
{
    public Guid ItemId { get; init; }
    public long Size { get; init; }
    public long Ticks { get; init; }
    public int? Season { get; init; }
    public int? Episode { get; init; }
    public string State { get; init; } = "bound";
    public Source[] Sources { get; init; } = [];
    public bool Paused { get; init; }
    public int OffsetMs { get; init; }
    public string Note { get; init; } = "";
}

public sealed record Import(long Revision, Binding[] Items);
public sealed record LibraryData(int Schema, long Revision, Dictionary<Guid, Binding> Items);
public sealed record Personal(int Schema, Dictionary<Guid, Preferences> Users);
public sealed record Line(double Time, int Mode, int Color, string Text, int Origin);
public sealed record VideoPick(Guid ProviderId, string Video, bool Direct = false);
public sealed record PlayerSeason(Guid Ticket);
public sealed record PlayerSearch(Guid ProviderId, string? Keyword = null);
public sealed record Choice(string Name, string Episode, int? Index, bool? InLibrary, Source Source, int Row, string Track);
public sealed record SeasonRule(Guid ProviderId, string Keyword, string Name, string Track, int Index, string Anchor)
{
    // Only Misaka library episode IDs survive across sessions. Never persist a LogVar cache ID here.
    public Dictionary<int, string>? LibraryEpisodes { get; init; }
}
public sealed record SeasonEdit(long Revision, Guid ProviderId, string Keyword, string EpisodeId, string Name, string Title, string Reference);
public sealed record ParseStats(int Received, int Empty, int Unsupported, int InvalidTime, int InvalidFormat);
public sealed record Parsed(Line[] Lines, ParseStats Stats);
public sealed record Results(string Status, string Provider, int OffsetMs, Line[] Lines, ParseStats? Stats = null);
public sealed class Problem(string code, int status = 400) : Exception(code)
{
    public int Status { get; } = status;
}
