using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>What access-token validation needs to know about a user (ADR-015).</summary>
public sealed record UserSessionState(string SecurityStamp, UserStatus Status, bool MustChangePassword);

/// <summary>
/// Caches <see cref="UserSessionState"/> for 30 seconds so validating the <c>sstamp</c> claim costs one
/// cached lookup per request. Anything that rotates the stamp or changes status calls <see cref="Invalidate"/>,
/// so revocation is immediate on this instance and at most 30 seconds late on others.
/// </summary>
public sealed class UserSessionCache(IMemoryCache cache)
{
    public static readonly TimeSpan Lifetime = TimeSpan.FromSeconds(30);

    private static readonly object Missing = new();

    public async Task<UserSessionState?> GetAsync(Guid userId, AppDbContext db, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        var key = Key(userId);
        if (cache.TryGetValue(key, out var cached))
        {
            return cached as UserSessionState;
        }

        var state = await db.Users.AsNoTracking()
            .Where(u => u.Id == userId)
            .Select(u => new UserSessionState(u.SecurityStamp ?? string.Empty, u.Status, u.MustChangePassword))
            .SingleOrDefaultAsync(cancellationToken);

        // Missing users are cached too, so a token for a deleted account cannot force a query per request.
        cache.Set(key, (object?)state ?? Missing, new MemoryCacheEntryOptions
        {
            AbsoluteExpirationRelativeToNow = Lifetime,
            Size = 1,
        });
        return state;
    }

    public void Invalidate(Guid userId) => cache.Remove(Key(userId));

    private static string Key(Guid userId) => $"session-state:{userId:N}";
}
