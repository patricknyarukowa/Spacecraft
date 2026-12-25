using Microsoft.EntityFrameworkCore;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Queues the files of a room being deleted. A room's files sit under its own prefix, except that a merged room's
/// photos keep the files they had (ADR-165): so a room can own files under another room's prefix, and a room that went
/// into another leaves files under its prefix that must stay.
/// </summary>
internal static class RoomFiles
{
    private const string Reason = "RoomDeleted";

    /// <summary>Call before the room is removed, with any moved photos already saved.</summary>
    public static async Task QueueDeletionAsync(AppDbContext db, Room room, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var prefix = StorageKeys.RoomPrefix(room.OwnerId, room.ProjectId, room.Id);
        var own = await db.Photos.AsNoTracking().Where(p => p.RoomId == room.Id).ToListAsync(cancellationToken);
        var othersHere = await db.Photos.AsNoTracking().AnyAsync(p => p.RoomId != room.Id && p.StorageKey.StartsWith(prefix), cancellationToken);
        if (othersHere)
        {
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(prefix + "designs/", Reason, now));
        }
        else
        {
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(prefix, Reason, now));
        }

        foreach (var photo in own.Where(p => othersHere || !p.StorageKey.StartsWith(prefix, StringComparison.Ordinal)))
        {
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(photo.StoragePrefix, Reason, now));
        }
    }
}
