using Microsoft.EntityFrameworkCore;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Projects;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Rooms of a house have one design per house version (ADR-141), so a design of their own is refused wherever one
/// could be made: the design endpoints and accepting rooms from photos into a new design.
/// </summary>
internal static class HouseRooms
{
    public static AppError Refusal => AppError.Conflict(
        "house_room",
        "This room is part of a house, whose versions cover every room. Add, copy, rename or delete versions from the house.");

    /// <summary>Whether the room (seen through the owner filter) belongs to a House project.</summary>
    public static Task<bool> IsInHouseAsync(AppDbContext db, Guid roomId, CancellationToken cancellationToken) =>
        db.Rooms.Where(r => r.Id == roomId).AnyAsync(r => db.Projects.Any(p => p.Id == r.ProjectId && p.Type == ProjectType.House), cancellationToken);
}
