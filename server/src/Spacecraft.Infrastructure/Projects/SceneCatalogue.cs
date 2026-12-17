using Microsoft.EntityFrameworkCore;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Scenes;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Checks a scene against the catalogue items it places (PLAN section 5.3), for every path that stores one: saving a
/// design, saving a room with its design, and creating a room with its first design (ADR-137).
/// </summary>
internal static class SceneCatalogue
{
    public static async Task<SceneDocumentResult> ValidateAsync(AppDbContext db, SceneDocument? scene, CancellationToken cancellationToken)
    {
        var bounds = await BoundsAsync(db, scene, cancellationToken);
        return SceneDocumentJson.Validate(scene, catalogueId => bounds.GetValueOrDefault(catalogueId));
    }

    public static AppError Invalid(SceneDocumentResult scene) =>
        AppError.Validation(new Dictionary<string, string[]> { ["scene"] = [.. scene.Errors] }, "The design is not valid.");

    public static async Task<Dictionary<Guid, CatalogueBounds>> BoundsAsync(AppDbContext db, SceneDocument? scene, CancellationToken cancellationToken)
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
}
