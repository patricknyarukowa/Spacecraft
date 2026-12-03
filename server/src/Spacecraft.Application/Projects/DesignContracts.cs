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

public sealed record DesignResponse(
    Guid Id,
    Guid RoomId,
    Guid ProjectId,
    string Name,
    bool IsCurrentState,
    SceneDocument Scene,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);
