using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Designs of a room (PLAN section 6). Reads go through the Owner and SoftDelete filters, so another user's ids and
/// designs of deleted projects are "not found". Saving a scene requires the version the planner loaded (If-Match).
/// </summary>
public sealed partial class DesignService(AppDbContext db, CatalogueService catalogue, TimeProvider time, ILogger<DesignService> logger)
{
    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError DesignNotFound => AppError.NotFound("design_not_found", "The design was not found.");

    private static AppError Stale =>
        AppError.PreconditionFailed("stale_version", "This design was saved somewhere else since you opened it.");

    public async Task<Result<IReadOnlyList<DesignSummary>>> ListAsync(Guid roomId, CancellationToken cancellationToken)
    {
        if (!await db.Rooms.AnyAsync(r => r.Id == roomId, cancellationToken))
        {
            return RoomNotFound;
        }

        var designs = await db.Designs.AsNoTracking()
            .Where(d => d.RoomId == roomId)
            .OrderByDescending(d => d.IsCurrentState).ThenBy(d => d.CreatedAt)
            .ToListAsync(cancellationToken);
        return designs.Select(ToSummary).ToList();
    }

    public async Task<Result<DesignResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await db.Designs.AsNoTracking()
            .Where(d => d.Id == id)
            .Select(d => new { Design = d, ProjectId = db.Rooms.Where(r => r.Id == d.RoomId).Select(r => r.ProjectId).First() })
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            return DesignNotFound;
        }

        var scene = row.Design.Scene();
        var placed = await catalogue.ByIdsAsync([.. scene.Items.Select(i => i.CatalogueItemId).Distinct()], cancellationToken);
        return ToResponse(row.Design, scene, placed, row.ProjectId);
    }

    /// <summary>
    /// Replaces the scene. The document is validated against the catalogue items it places (sizes within each
    /// item's scale range, variants it offers); where items sit is the planner's concern (PLAN section 5.3).
    /// </summary>
    public async Task<Result<DesignResponse>> UpdateSceneAsync(Guid id, SceneDocument scene, string? ifMatch, CancellationToken cancellationToken)
    {
        var design = await db.Designs.FirstOrDefaultAsync(d => d.Id == id, cancellationToken);
        if (design is null)
        {
            return DesignNotFound;
        }

        if (ifMatch is null)
        {
            return AppError.PreconditionRequired();
        }

        if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(design.RowVersion))
        {
            return Stale;
        }

        var bounds = await CatalogueBoundsAsync(scene, cancellationToken);
        var validated = SceneDocumentJson.Validate(scene, catalogueId => bounds.GetValueOrDefault(catalogueId));
        if (!validated.IsValid)
        {
            return AppError.Validation(new Dictionary<string, string[]> { ["scene"] = [.. validated.Errors] }, "The design is not valid.");
        }

        // The UPDATE checks this version too, so a save that lands between the read and this one fails.
        db.Entry(design).Property(d => d.RowVersion).OriginalValue = expected;
        var now = time.GetUtcNow();
        design.ReplaceScene(validated, now);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale;
        }

        LogSceneSaved(logger, design.OwnerId, design.Id, validated.Scene!.Items.Count);
        return await GetAsync(id, cancellationToken);
    }

    private async Task<Dictionary<Guid, CatalogueBounds>> CatalogueBoundsAsync(SceneDocument? scene, CancellationToken cancellationToken)
    {
        var ids = (scene?.Items ?? []).Where(i => i is not null).Select(i => i.CatalogueItemId).Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        // Retired items stay valid in scenes that already place them; the planner only offers active ones.
        var items = await db.CatalogueItems.AsNoTracking().Where(c => ids.Contains(c.Id)).ToListAsync(cancellationToken);
        return items.ToDictionary(
            c => c.Id,
            c => new CatalogueBounds(c.WidthMm, c.DepthMm, c.HeightMm, c.MinScale, c.MaxScale, [.. c.Variants.Select(v => v.Name)]));
    }

    private static DesignSummary ToSummary(Design d) => new(
        d.Id,
        d.RoomId,
        d.Name,
        d.IsCurrentState,
        d.Scene().Items.Count,
        d.CreatedAt,
        d.UpdatedAt,
        Convert.ToBase64String(d.RowVersion));

    private static DesignResponse ToResponse(Design d, SceneDocument scene, IReadOnlyList<CatalogueItemResponse> placed, Guid projectId) => new(
        d.Id,
        d.RoomId,
        projectId,
        d.Name,
        d.IsCurrentState,
        scene,
        placed,
        d.CreatedAt,
        d.UpdatedAt,
        Convert.ToBase64String(d.RowVersion));

    [LoggerMessage(EventId = 4030, EventName = "DesignSceneSaved", Level = LogLevel.Information,
        Message = "User {UserId} saved design {DesignId} ({Items} items).")]
    private static partial void LogSceneSaved(ILogger logger, Guid userId, Guid designId, int items);
}
