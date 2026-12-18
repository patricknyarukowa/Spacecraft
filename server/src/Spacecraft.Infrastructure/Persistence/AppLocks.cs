using Microsoft.EntityFrameworkCore;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// SQL Server application locks (<c>sp_getapplock</c>) held until the current transaction ends. Used to make
/// count-then-insert limits exact under concurrency (projects per user, rooms per project, photos per room): without
/// the lock, N parallel requests could all see "under the limit" and all insert (the Phase 3 lockout lesson, ADR-066).
/// </summary>
public static class AppLocks
{
    public static string Projects(Guid ownerId) => $"spacecraft:projects:{ownerId:N}";

    public static string Rooms(Guid projectId) => $"spacecraft:rooms:{projectId:N}";

    public static string Photos(Guid roomId) => $"spacecraft:photos:{roomId:N}";

    public static string FloorPlans(Guid projectId) => $"spacecraft:floor-plans:{projectId:N}";

    public static string Designs(Guid roomId) => $"spacecraft:designs:{roomId:N}";

    /// <summary>Serialises replacing a design's thumbnail (one row per design).</summary>
    public static string DesignThumbnail(Guid designId) => $"spacecraft:design-thumbnail:{designId:N}";

    /// <summary>Serialises replacing a house version's thumbnail (one row per version).</summary>
    public static string HouseVersionThumbnail(Guid versionId) => $"spacecraft:house-version-thumbnail:{versionId:N}";

    /// <summary>Serialises replacing a wall's texture (one per wall, enforced by a unique index as well).</summary>
    public static string WallTextures(Guid roomId) => $"spacecraft:wall-textures:{roomId:N}";

    /// <summary>Serialises starting rooms-from-photos jobs for a user (per-room, per-user and daily limits).</summary>
    public static string Reconstructions(Guid ownerId) => $"spacecraft:reconstructions:{ownerId:N}";

    /// <summary>Serialises changes to a user's favourites and recent items (the favourite limit, trimming recent).</summary>
    public static string CatalogueLists(Guid userId) => $"spacecraft:catalogue-lists:{userId:N}";

    /// <summary>Takes an exclusive lock on <paramref name="resource"/>. Requires an open transaction.</summary>
    public static async Task AcquireAsync(AppDbContext db, string resource, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(db);
        if (db.Database.CurrentTransaction is null)
        {
            throw new InvalidOperationException("An application lock needs an open transaction.");
        }

        // Parameterised (EF turns the interpolated value into @p0); the resource is built from GUIDs by the helpers above.
        var result = (await db.Database
            .SqlQuery<int>($"DECLARE @r int; EXEC @r = sp_getapplock @Resource = {resource}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 15000; SELECT @r AS [Value]")
            .ToListAsync(cancellationToken)).Single();
        if (result < 0)
        {
            throw new TimeoutException($"Timed out waiting for application lock ({result}).");
        }
    }
}
