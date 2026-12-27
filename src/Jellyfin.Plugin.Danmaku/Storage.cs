using System.Text.Json;
using System.Text.Json.Serialization;
using System.Security.Cryptography;
using MediaBrowser.Common.Configuration;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Logging;

namespace Jellyfin.Plugin.Danmaku;

// Snapshots are immutable after publication. A failed read must never overwrite an existing store.
public sealed class Storage
{
    static readonly JsonSerializerOptions Disk = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };
    readonly object gate = new();
    readonly string folder;
    readonly ILogger<Storage> logger;
    readonly IDataProtector? protector;
    volatile Settings settings = new();
    volatile LibraryData catalog = new(1, 0, new());
    volatile Personal personal = new(1, new());
    public string Fault { get; private set; } = "";
    public Settings Settings => settings;
    public LibraryData Library => catalog;
    public string StopFile => Path.Combine(folder, "disable-web");
    public bool WebAllowed => Fault == "" && settings.Options is { Enabled: true, WebEnabled: true }
        && !File.Exists(StopFile);
    public Preferences ForUser(Guid user) => personal.Users.GetValueOrDefault(user) ?? settings.Options.Defaults;

    public Storage(IApplicationPaths paths, ILogger<Storage> logger)
    {
        this.logger = logger;
        folder = Path.Combine(paths.DataPath, "Jellyfin.Danmaku");
        try
        {
            Directory.CreateDirectory(folder);
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            var keyDir = Directory.CreateDirectory(Path.Combine(folder, "keys"));
            protector = DataProtectionProvider.Create(keyDir,
                builder => builder.SetApplicationName("Jellyfin.Danmaku.V1")).CreateProtector("ProviderSecret");
            var cfg = Read("settings", settings);
            var bindings = Read("bindings", catalog);
            var prefs = Read("preferences", personal);
            if (cfg.Schema != 1 || bindings.Schema != 1 || prefs.Schema != 1 || cfg.Options is null ||
                cfg.Providers is null || cfg.Seasons is null || bindings.Items is null || prefs.Users is null ||
                cfg.Options.Libraries is null || cfg.Options.Defaults?.Valid() != true ||
                bindings.Items.Any(b => b.Key != b.Value.ItemId || b.Value.Sources is null) ||
                prefs.Users.Any(u => !u.Value.Valid()))
                throw new InvalidDataException();
            foreach (var p in cfg.Providers)
                if (p.Secret.Length > 0) Unseal(p);
            settings = cfg;
            catalog = bindings;
            personal = prefs;
        }
        catch (Exception ex)
        {
            Fault = ex is CryptographicException ? "key-unavailable" : "storage-unavailable";
            logger.LogError("Danmaku storage unavailable ({Reason}). Existing files have been preserved.", Fault);
        }
    }

    T Read<T>(string name, T fallback) where T : class
    {
        var file = Path.Combine(folder, name + ".json");
        try
        {
            using var input = File.OpenRead(file);
            return JsonSerializer.Deserialize<T>(input, Disk) ?? throw new InvalidDataException();
        }
        catch (FileNotFoundException) { return fallback; }
    }

    void Write<T>(string name, T data)
    {
        if (Fault.Length != 0) throw new Problem(Fault, 503);
        var file = Path.Combine(folder, name + ".json");
        var temp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                JsonSerializer.Serialize(output, data, Disk);
                output.Flush(true);
            }
            using (var verify = File.OpenRead(temp))
                if (JsonSerializer.Deserialize<T>(verify, Disk) is null) throw new InvalidDataException();
            File.Move(temp, file, true);
        }
        catch (Exception e)
        {
            logger.LogError("Danmaku {Name} write failed ({Kind})", name, e.GetType().Name);
            throw new Problem("write-failed", 500);
        }
        finally
        {
            try { File.Delete(temp); } catch (IOException) { }
        }
    }

    internal string Unseal(Provider p) => p.Secret.Length == 0 ? "" :
        protector!.CreateProtector(p.Id.ToString("N")).Unprotect(p.Secret);

    public Provider Resolve(ProviderEdit edit, Settings cfg, bool testing = false)
    {
        if (Fault.Length != 0) throw new Problem(Fault, 503);
        if (edit is null || edit.Id == Guid.Empty || string.IsNullOrWhiteSpace(edit.Name)
            || edit.Name.Length > 50 || edit.Kind is not ("misaka" or "logvar" or "dandan")
            || string.IsNullOrWhiteSpace(edit.Address) || edit.Address.Length > 500
            || !Uri.TryCreate(edit.Address.Trim(), UriKind.Absolute, out var uri)
            || uri.Scheme is not ("http" or "https") || uri.UserInfo != "" || uri.Fragment != ""
            || uri.Query != "" || uri.AbsolutePath.Contains("/api/v1/", StringComparison.OrdinalIgnoreCase))
            throw new Problem("invalid-provider");
        var address = uri.AbsoluteUri.TrimEnd('/');
        if (address.EndsWith("/api/v2", StringComparison.OrdinalIgnoreCase)) address = address[..^7];
        if (edit.Kind == "misaka" && address.EndsWith("/api/v1", StringComparison.OrdinalIgnoreCase)) address = address[..^7];
        var original = cfg.Providers.FirstOrDefault(p => p.Id == edit.Id);
        if (original is not null && (original.Address != address || original.Kind != edit.Kind))
        {
            if (!testing && (cfg.Seasons.Values.Any(r => r.ProviderId == edit.Id) ||
                catalog.Items.Values.Any(b => b.Sources.Any(s => s.ProviderId == edit.Id))))
                throw new Problem("provider-in-use", 409);
            if (original.Secret.Length != 0 && string.IsNullOrEmpty(edit.Token) && !edit.ClearToken)
                throw new Problem("new-token-required");
        }
        var secret = edit.ClearToken ? "" : original?.Secret ?? "";
        if (!string.IsNullOrEmpty(edit.Token))
        {
            if (edit.Token.Length > 1024 || edit.Token is "." or ".." ||
                edit.Token.Any(c => char.IsControl(c) || char.IsWhiteSpace(c) || c is '/' or '\\'))
                throw new Problem("invalid-token");
            secret = protector!.CreateProtector(edit.Id.ToString("N")).Protect(edit.Token);
        }
        if (edit.ClearToken && !string.IsNullOrEmpty(edit.Token)) throw new Problem("invalid-token");
        if (edit.Enabled && edit.Kind == "misaka" && secret == "") throw new Problem("token-required");
        return new Provider { Id = edit.Id, Name = edit.Name.Trim(), Kind = edit.Kind, Address = address,
            Secret = secret, Enabled = edit.Enabled };
    }

    public Settings Save(SettingsEdit edit)
    {
        lock (gate)
        {
            if (edit.Revision != settings.Revision) throw new Problem("stale", 409);
            var opt = edit.Options;
            if (opt is null || opt.Libraries is null || opt.Defaults?.Valid() != true ||
                edit.Providers is null || edit.Providers.Length > 12 || edit.Providers.Any(p => p is null) ||
                edit.Providers.Select(p => p.Id).Distinct().Count() != edit.Providers.Length ||
                opt.Enabled && (opt.Libraries.Length == 0 || !edit.Providers.Any(p => p.Id == opt.Primary && p.Enabled)))
                throw new Problem("invalid-options");
            var providers = edit.Providers.Select(p => Resolve(p, settings)).ToArray();
            if (settings.Seasons.Values.Any(r => !providers.Any(p => p.Id == r.ProviderId)) ||
                catalog.Items.Values.Any(b => b.Sources.Any(s => !providers.Any(p => p.Id == s.ProviderId))))
                throw new Problem("provider-in-use", 409);
            var updated = settings with { Revision = settings.Revision + 1, Providers = providers, Options = opt };
            Write("settings", updated);
            return settings = updated;
        }
    }

    public long SetSeason(long revision, string key, SeasonRule? rule)
    {
        lock (gate)
        {
            if (revision != settings.Revision) throw new Problem("stale", 409);
            var seasons = new Dictionary<string, SeasonRule>(settings.Seasons);
            if (rule == null) seasons.Remove(key);
            else seasons[key] = rule;
            var updated = settings with { Revision = revision + 1, Seasons = seasons };
            Write("settings", updated);
            settings = updated;
            return updated.Revision;
        }
    }

    public void UpdatePreferences(Guid user, Preferences? preferences)
    {
        lock (gate)
        {
            var users = new Dictionary<Guid, Preferences>(personal.Users);
            if (preferences is null) users.Remove(user);
            else if (preferences.Valid()) users[user] = preferences;
            else throw new Problem("invalid-preferences");
            var updated = new Personal(1, users);
            Write("preferences", updated);
            personal = updated;
        }
    }

    public long UpdateBindings(long revision, long configRevision, ICollection<Binding> rows, bool replace)
    {
        lock (gate)
        {
            if (settings.Revision != configRevision || catalog.Revision != revision) throw new Problem("stale", 409);
            var items = new Dictionary<Guid, Binding>(catalog.Items);
            foreach (var row in rows)
            {
                if (!replace && items.ContainsKey(row.ItemId)) throw new Problem("binding-exists", 409);
                if (row.State == "remove") items.Remove(row.ItemId);
                else items[row.ItemId] = row;
            }
            if (rows.Count == 0) return revision;
            var updated = new LibraryData(1, revision + 1, items);
            Write("bindings", updated);
            catalog = updated;
            return updated.Revision;
        }
    }
}
