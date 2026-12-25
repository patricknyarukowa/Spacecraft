using FluentValidation;
using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Application.Projects;

// A whole house in one editor (PLAN section 20, ADR-140 to ADR-145). Owner-only: another user's ids are 404.

/// <summary>
/// A room as the house editor places it. <see cref="Placed"/> is false for rooms made before Phase 14 that have no
/// position yet; the editor lays those out (ADR-142). The plan's y runs down, so the house y is -<see cref="PlanYMm"/>.
/// </summary>
public sealed record HouseRoomResponse(
    Guid Id,
    string Name,
    int FloorLevel,
    int PlanXMm,
    int PlanYMm,
    int PlanRotationDeg,
    bool Placed,
    RoomGeometry Geometry,
    Guid? FloorPlanId,
    string Version);

/// <summary>A whole-house version (ADR-141). <see cref="UpdatedAt"/> is the latest change to it or any room's part of it.</summary>
public sealed record HouseVersionSummary(
    Guid Id,
    string Name,
    bool IsCurrentState,
    int ItemCount,
    Guid? DuplicatedFromId,
    string? ThumbnailUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary>
/// Everything the house editor opens with, apart from the furniture: the layout (with its version, null until the
/// house is first saved), the rooms and the versions.
/// </summary>
public sealed record HouseResponse(
    Guid ProjectId,
    string ProjectName,
    HouseLayoutDocument Layout,
    string? LayoutVersion,
    IReadOnlyList<HouseRoomResponse> Rooms,
    IReadOnlyList<HouseVersionSummary> Versions);

/// <summary>A room's part of a house version: its design's scene and version.</summary>
public sealed record HouseRoomScene(Guid RoomId, Guid DesignId, SceneDocument Scene, string Version);

/// <summary>
/// A house version with every room's scene and its garden. <see cref="Catalogue"/> lists every catalogue item the
/// scenes and the garden place, retired ones included, as for a design.
/// </summary>
public sealed record HouseVersionResponse(
    Guid Id,
    Guid ProjectId,
    string Name,
    bool IsCurrentState,
    HouseFinishesDocument Finishes,
    HouseGardenDocument Garden,
    IReadOnlyList<HouseRoomScene> Rooms,
    IReadOnlyList<CatalogueItemResponse> Catalogue,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary>A new version: blank (every room empty, default finishes) or a copy of <see cref="DuplicateFromId"/>.</summary>
public sealed record CreateHouseVersionRequest(string Name, Guid? DuplicateFromId);

/// <summary>Renames a version (and every room's part of it). Honours <c>If-Match</c> when sent.</summary>
public sealed record UpdateHouseVersionRequest(string Name);

/// <summary>
/// A room made in the editor. <see cref="Key"/> is the editor's own name for it until the save gives it an id. Its
/// <see cref="Scene"/> starts its design in every version.
/// </summary>
public sealed record NewHouseRoom(
    string Key,
    string Name,
    int FloorLevel,
    int PlanXMm,
    int PlanYMm,
    int PlanRotationDeg,
    RoomGeometry Geometry,
    SceneDocument Scene);

/// <summary>A saved room's new state, with the version it was read at.</summary>
public sealed record HouseRoomChange(
    Guid Id,
    string Version,
    string Name,
    int FloorLevel,
    int PlanXMm,
    int PlanYMm,
    int PlanRotationDeg,
    RoomGeometry Geometry);

/// <summary>A room's scene in the open version, with its design's version.</summary>
public sealed record HouseSceneChange(Guid RoomId, Guid DesignId, string Version, SceneDocument Scene);

public sealed record DeletedHouseRoom(Guid Id, string Version);

/// <summary>
/// A deleted room that became part of another (ADR-165). The open version already has its furniture;
/// this moves its photos, wall photos and every other version's furniture. A point of <see cref="From"/> is turned
/// anticlockwise by <see cref="RotationDeg"/>, then moved by <see cref="Dx"/> and <see cref="Dy"/>.
/// <see cref="Walls"/> gives the walls of <see cref="From"/> that are still there the ids they have in <see cref="Into"/>.
/// </summary>
public sealed record HouseRoomMerge(Guid From, Guid Into, int Dx, int Dy, int RotationDeg, IReadOnlyDictionary<string, string> Walls);

/// <summary>
/// One save for everything the editor changed (PLAN section 20.7, ADR-145), all or nothing. Every part carries the
/// version it was read at; any mismatch is a 412 naming the stale parts. <see cref="Layout"/> is null when unchanged;
/// <see cref="LayoutVersion"/> is null when the house has never had one saved. <see cref="Finishes"/> are the open
/// version's outside finishes, null when unchanged, and need <see cref="FinishesVersion"/> (the version's own).
/// <see cref="Garden"/> is the open version's garden (ADR-149), null when unchanged; it is the version's too, so it
/// also needs <see cref="FinishesVersion"/>. <see cref="Merges"/> are in the order they happened, and every
/// <see cref="HouseRoomMerge.From"/> is in <see cref="Deleted"/>.
/// </summary>
public sealed record SaveHouseRequest(
    Guid VersionId,
    HouseLayoutDocument? Layout,
    string? LayoutVersion,
    HouseFinishesDocument? Finishes,
    string? FinishesVersion,
    IReadOnlyList<NewHouseRoom> Created,
    IReadOnlyList<HouseRoomChange> Rooms,
    IReadOnlyList<HouseSceneChange> Scenes,
    IReadOnlyList<DeletedHouseRoom> Deleted,
    HouseGardenDocument? Garden = null,
    IReadOnlyList<HouseRoomMerge>? Merges = null);

/// <summary>A room the save created or changed, or whose scene it saved: its new version and its design in the open version.</summary>
public sealed record SavedHouseRoom(Guid Id, string Version, Guid DesignId, string DesignVersion);

/// <summary>The new versions of what was saved, and the ids of new rooms by their keys.</summary>
public sealed record SaveHouseResponse(
    string? LayoutVersion,
    string FinishesVersion,
    IReadOnlyList<SavedHouseRoom> Rooms,
    IReadOnlyDictionary<string, Guid> Created);

public sealed class CreateHouseVersionRequestValidator : AbstractValidator<CreateHouseVersionRequest>
{
    public CreateHouseVersionRequestValidator() => RuleFor(r => r.Name).ValidName(DesignRules.NameMaxLength);
}

public sealed class UpdateHouseVersionRequestValidator : AbstractValidator<UpdateHouseVersionRequest>
{
    public UpdateHouseVersionRequestValidator() => RuleFor(r => r.Name).ValidName(DesignRules.NameMaxLength);
}

public sealed class SaveHouseRequestValidator : AbstractValidator<SaveHouseRequest>
{
    /// <summary>A row version is 8 bytes, so its base64 form is 12 characters; anything longer is not a version.</summary>
    private const int VersionMaxLength = 64;

    /// <summary>Two rooms at opposite ends of the plan, each with its corners as far from its own origin as allowed.</summary>
    private const int MaxMergeShiftMm = 2 * (FloorPlanRules.MaxPlanCoordinateMm + RoomGeometryLimits.MaxCoordinateMm);

    private static bool IsWallId(string? id) =>
        id is { Length: > 0 and <= RoomGeometryLimits.MaxIdLength } && id.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c));

    public SaveHouseRequestValidator()
    {
        RuleFor(r => r.VersionId).NotEmpty();
        RuleFor(r => r.LayoutVersion).MaximumLength(VersionMaxLength);
        RuleFor(r => r.FinishesVersion).NotEmpty().MaximumLength(VersionMaxLength).When(r => r.Finishes is not null || r.Garden is not null)
            .WithMessage("Send the version of the outside finishes and garden you loaded.");
        RuleFor(r => r.Created).NotNull();
        RuleFor(r => r.Rooms).NotNull();
        RuleFor(r => r.Scenes).NotNull();
        RuleFor(r => r.Deleted).NotNull();
        RuleFor(r => r.Created.Count + r.Rooms.Count + r.Deleted.Count)
            .LessThanOrEqualTo(HouseRules.MaxRoomsPerSave).When(r => r.Created is not null && r.Rooms is not null && r.Deleted is not null)
            .WithName("rooms").WithMessage($"A save can change at most {HouseRules.MaxRoomsPerSave} rooms.");
        RuleFor(r => r.Scenes.Count).LessThanOrEqualTo(HouseRules.MaxRoomsPerSave).When(r => r.Scenes is not null)
            .WithName("scenes").WithMessage($"A save can change at most {HouseRules.MaxRoomsPerSave} scenes.");
        RuleForEach(r => r.Created).ChildRules(room =>
        {
            room.RuleFor(c => c.Key).NotEmpty().MaximumLength(HouseRules.MaxIdLength).Matches("^[A-Za-z0-9_-]+$");
            room.RuleFor(c => c.Name).ValidName(RoomRules.NameMaxLength);
            room.RuleFor(c => c.Geometry).NotNull();
            room.RuleFor(c => c.Scene).NotNull();
            room.RuleFor(c => c.FloorLevel).InclusiveBetween(RoomRules.MinFloorLevel, RoomRules.MaxFloorLevel);
            room.RuleFor(c => c.PlanRotationDeg).Must(HouseRules.IsQuarterTurn).WithMessage("A room turns in quarter turns.");
            room.RuleFor(c => c.PlanXMm).InclusiveBetween(-FloorPlanRules.MaxPlanCoordinateMm, FloorPlanRules.MaxPlanCoordinateMm);
            room.RuleFor(c => c.PlanYMm).InclusiveBetween(-FloorPlanRules.MaxPlanCoordinateMm, FloorPlanRules.MaxPlanCoordinateMm);
        });
        RuleFor(r => r.Created).Must(c => c.Select(x => x.Key).Distinct(StringComparer.Ordinal).Count() == c.Count)
            .When(r => r.Created is not null).WithMessage("Each new room needs its own key.");
        RuleForEach(r => r.Rooms).ChildRules(room =>
        {
            room.RuleFor(c => c.Version).NotEmpty().MaximumLength(VersionMaxLength);
            room.RuleFor(c => c.Name).ValidName(RoomRules.NameMaxLength);
            room.RuleFor(c => c.Geometry).NotNull();
            room.RuleFor(c => c.FloorLevel).InclusiveBetween(RoomRules.MinFloorLevel, RoomRules.MaxFloorLevel);
            room.RuleFor(c => c.PlanRotationDeg).Must(HouseRules.IsQuarterTurn).WithMessage("A room turns in quarter turns.");
            room.RuleFor(c => c.PlanXMm).InclusiveBetween(-FloorPlanRules.MaxPlanCoordinateMm, FloorPlanRules.MaxPlanCoordinateMm);
            room.RuleFor(c => c.PlanYMm).InclusiveBetween(-FloorPlanRules.MaxPlanCoordinateMm, FloorPlanRules.MaxPlanCoordinateMm);
        });
        RuleForEach(r => r.Scenes).ChildRules(scene =>
        {
            scene.RuleFor(c => c.Version).NotEmpty().MaximumLength(VersionMaxLength);
            scene.RuleFor(c => c.Scene).NotNull();
        });
        RuleForEach(r => r.Deleted).ChildRules(room => room.RuleFor(c => c.Version).NotEmpty().MaximumLength(VersionMaxLength));

        RuleFor(r => r.Merges!.Count).LessThanOrEqualTo(HouseRules.MaxRoomsPerSave).When(r => r.Merges is not null)
            .WithName("merges").WithMessage($"A save can merge at most {HouseRules.MaxRoomsPerSave} rooms.");
        RuleForEach(r => r.Merges).ChildRules(merge =>
        {
            merge.RuleFor(m => m.RotationDeg).Must(HouseRules.IsQuarterTurn).WithMessage("A room turns in quarter turns.");
            merge.RuleFor(m => m.Dx).InclusiveBetween(-MaxMergeShiftMm, MaxMergeShiftMm);
            merge.RuleFor(m => m.Dy).InclusiveBetween(-MaxMergeShiftMm, MaxMergeShiftMm);
            merge.RuleFor(m => m.Walls).NotNull();
            merge.RuleFor(m => m.Walls).Must(w => w.Count <= RoomGeometryLimits.MaxCorners + RoomGeometryLimits.MaxInteriorWalls && w.All(p => IsWallId(p.Key) && IsWallId(p.Value)))
                .When(m => m.Walls is not null).WithMessage("The merged room's walls are not valid.");
        });
        RuleFor(r => r).Must(r => r.Merges!.All(m => m.From != m.Into && r.Deleted.Any(d => d.Id == m.From))
                && r.Merges!.Select(m => m.From).Distinct().Count() == r.Merges!.Count)
            .When(r => r.Merges is not null && r.Deleted is not null)
            .WithName("merges").WithMessage("A merged room is deleted by the same save, and goes into one other room.");

        // One part, one change: a room is changed, deleted or has its scene saved at most once in a save.
        RuleFor(r => r).Must(r => r.Rooms.Select(x => x.Id).Concat(r.Deleted.Select(x => x.Id)).Distinct().Count() == r.Rooms.Count + r.Deleted.Count
                && r.Scenes.Select(x => x.RoomId).Distinct().Count() == r.Scenes.Count)
            .When(r => r.Rooms is not null && r.Deleted is not null && r.Scenes is not null)
            .WithName("rooms").WithMessage("A save lists each room once.");
    }
}
