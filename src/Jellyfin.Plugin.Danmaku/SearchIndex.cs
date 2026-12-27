using Microsoft.Extensions.Caching.Memory;

namespace Jellyfin.Plugin.Danmaku;

// A response describes a series, not a single Jellyfin video. Keep complete results
// across episodes. Never cache an error, an empty list, a truncated page or a ticket.
public sealed record SearchPage(List<Choice> Items, bool Partial, bool Cached = false);

internal sealed class SearchIndex : IDisposable
{
    readonly record struct Key(Guid Provider, string Query, long Revision);
    readonly MemoryCache cache = new(new MemoryCacheOptions { SizeLimit = 16 * 1024 * 1024 });
    readonly Dictionary<Key, Task<SearchPage>> active = new();

    public async Task<SearchPage> Get(Provider provider, string keyword, long revision,
        Func<Task<SearchPage>> query, CancellationToken ct, bool refresh = false)
    {
        ct.ThrowIfCancellationRequested();
        var key = new Key(provider.Id, keyword, revision);
        Task<SearchPage> task;
        lock (active)
        {
            if (!active.TryGetValue(key, out task!))
            {
                if (!refresh && cache.TryGetValue(key, out SearchPage? hit) && hit != null)
                    return hit with { Cached = true };
                task = Load(key, provider.Kind, query);
                active.Add(key, task);
                _ = task.ContinueWith(t =>
                {
                    lock (active) active.Remove(key);
                    _ = t.Exception;
                }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
            }
        }
        // One viewer leaving playback must not cancel a lookup shared with another viewer.
        return await task.WaitAsync(ct);
    }

    async Task<SearchPage> Load(Key key, string kind, Func<Task<SearchPage>> query)
    {
        var page = await query();
        Remember(key, kind, page);
        return page;
    }

    public void Remember(Provider provider, string keyword, long revision, SearchPage page) =>
        Remember(new Key(provider.Id, keyword, revision), provider.Kind, page);

    void Remember(Key key, string kind, SearchPage page)
    {
        cache.Remove(key);
        if (!page.Partial && page.Items.Count != 0)
        {
            var size = page.Items.Sum(c => 400L + 2L * (c.Name.Length + c.Episode.Length +
                c.Source.EpisodeId.Length + c.Source.Reference.Length + c.Track.Length));
            cache.Set(key, page, new MemoryCacheEntryOptions
            {
                Size = size,
                AbsoluteExpirationRelativeToNow = kind == "logvar" ? TimeSpan.FromSeconds(60) :
                    kind == "misaka" ? TimeSpan.FromHours(2) : TimeSpan.FromMinutes(15)
            });
        }
    }

    public void Dispose() => cache.Dispose();
}
