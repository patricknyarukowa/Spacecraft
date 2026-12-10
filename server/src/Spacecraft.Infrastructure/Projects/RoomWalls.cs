using Microsoft.EntityFrameworkCore;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>What happens to things attached to walls that a new floor plan no longer has.</summary>
internal static class RoomWalls
{
    /// <summary>
    /// Clears photo wall tags and deletes wall textures (their files go to the deletion outbox) for
    /// <paramref name="removedWalls"/>. Runs inside the caller's transaction.
    /// </summary>
    public static async Task ClearRemovedAsync(AppDbContext db, Guid roomId, IReadOnlyList<string> removedWalls, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (removedWalls.Count == 0)
        {
            return;
        }

        await db.Photos.Where(p => p.RoomId == roomId && p.WallTag != null && removedWalls.Contains(p.WallTag))
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.WallTag, (string?)null), cancellationToken);
        var textures = await db.WallTextures.Where(t => t.RoomId == roomId && removedWalls.Contains(t.WallId)).ToListAsync(cancellationToken);
        foreach (var texture in textures)
        {
            db.StorageDeletions.Add(StorageDeletion.ForKey(texture.StorageKey, "WallRemoved", now));
            db.WallTextures.Remove(texture);
        }

        await db.SaveChangesAsync(cancellationToken);
    }
}
