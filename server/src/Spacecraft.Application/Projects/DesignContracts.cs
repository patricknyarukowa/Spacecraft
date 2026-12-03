using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Application.Projects;

// Designs (PLAN section 6). Phase 6 reads designs and saves scenes; Phase 7 adds creating, duplicating, renaming and
// deleting proposals. Owner-only: another user's ids return 404.

public sealed record DesignSummary(
    Guid Id,
    Guid RoomId,
    string Name,
    bool IsCurrentState,
    int ItemCount,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary>
/// A design with its scene. <see cref="Catalogue"/> lists every catalogue item the scene places, retired ones
/// included (the public catalogue hides those), so the planner can draw and check the whole design.
/// </summary>
public sealed record DesignResponse(
    Guid Id,
    Guid RoomId,
    Guid ProjectId,
    string Name,
    bool IsCurrentState,
    SceneDocument Scene,
    IReadOnlyList<CatalogueItemResponse> Catalogue,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);
