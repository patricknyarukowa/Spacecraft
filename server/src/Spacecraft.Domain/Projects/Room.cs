using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Projects;

public static class RoomRules
{
    public const int NameMaxLength = 100;
    public const int MinFloorLevel = -5;
    public const int MaxFloorLevel = 100;

    /// <summary>A new room without a template: 3 m × 4 m, the default ceiling (PLAN section 6).</summary>
    public static RoomGeometry DefaultGeometry() => RoomShapes.Rectangle(3000, 4000);
}

/// <summary>
/// A room in a project. <see cref="OwnerId"/> is copied from the project when the room is created (PLAN section 4.4),
/// so ownership filters need no join. Geometry is stored as canonical RoomGeometry v1 JSON; the floor-plan editor
/// (Phase 5) replaces it through the reconstruction provider.
/// </summary>
public sealed class Room : IOwned
{
    private Room() { }

    public Guid Id { get; private set; }

    public Guid ProjectId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public int FloorLevel { get; private set; }

    public int SortOrder { get; private set; }

    public string GeometryJson { get; private set; } = string.Empty;

    public int GeometrySchemaVersion { get; private set; }

    public Guid? TemplateId { get; private set; }

    /// <summary>
    /// Where the room's origin (its geometry's 0,0) sits on its floor, in millimetres from the plan's top-left, y down;
    /// set for rooms traced from a floor plan (ADR-139). Phase 14 joins rooms from these positions.
    /// </summary>
    public int? PlanXMm { get; private set; }

    public int? PlanYMm { get; private set; }

    /// <summary>The plan the room was traced from; cleared when the plan is deleted, and the position kept.</summary>
    public Guid? FloorPlanId { get; private set; }

    /// <summary>The room's turn in its house, anticlockwise about its position: 0, 90, 180 or 270 (ADR-142).</summary>
    public int PlanRotationDeg { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public static Room Create(Project project, string name, int floorLevel, int sortOrder, RoomGeometryResult geometry, Guid? templateId, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(project);
        ArgumentNullException.ThrowIfNull(geometry);
        if (project.IsDeleted)
        {
            throw new InvalidOperationException("Rooms cannot be added to a deleted project.");
        }

        if (!geometry.IsValid)
        {
            throw new ArgumentException("Only validated geometry can be stored.", nameof(geometry));
        }

        ArgumentOutOfRangeException.ThrowIfNegative(sortOrder);
        var room = new Room
        {
            Id = Ids.New(now),
            ProjectId = project.Id,
            OwnerId = project.OwnerId,
            SortOrder = sortOrder,
            GeometryJson = geometry.CanonicalJson!,
            GeometrySchemaVersion = geometry.Geometry!.SchemaVersion,
            TemplateId = templateId,
            CreatedAt = now,
        };
        room.Rename(name, floorLevel, now);
        return room;
    }

    /// <summary>Records where the room sits on its floor, and the plan it was traced from (ADR-139).</summary>
    public void PlaceOnPlan(Guid? floorPlanId, int planXMm, int planYMm)
    {
        ArgumentOutOfRangeException.ThrowIfGreaterThan(Math.Abs(planXMm), FloorPlanRules.MaxPlanCoordinateMm, nameof(planXMm));
        ArgumentOutOfRangeException.ThrowIfGreaterThan(Math.Abs(planYMm), FloorPlanRules.MaxPlanCoordinateMm, nameof(planYMm));
        FloorPlanId = floorPlanId;
        PlanXMm = planXMm;
        PlanYMm = planYMm;
    }

    /// <summary>
    /// Places the room in its house (ADR-142): its floor, where its geometry's origin sits on the plan (whose y runs
    /// down, ADR-139) and its turn.
    /// </summary>
    public void PlaceInHouse(int floorLevel, int planXMm, int planYMm, int rotationDeg, DateTimeOffset now)
    {
        if (!HouseRules.IsQuarterTurn(rotationDeg))
        {
            throw new ArgumentOutOfRangeException(nameof(rotationDeg), "A room turns in quarter turns.");
        }

        ArgumentOutOfRangeException.ThrowIfGreaterThan(Math.Abs(planXMm), FloorPlanRules.MaxPlanCoordinateMm, nameof(planXMm));
        ArgumentOutOfRangeException.ThrowIfGreaterThan(Math.Abs(planYMm), FloorPlanRules.MaxPlanCoordinateMm, nameof(planYMm));
        Rename(Name, floorLevel, now);
        PlanXMm = planXMm;
        PlanYMm = planYMm;
        PlanRotationDeg = rotationDeg;
    }

    public void Rename(string name, int floorLevel, DateTimeOffset now)
    {
        Name = TextRules.RequireName(name, RoomRules.NameMaxLength, nameof(name));
        ArgumentOutOfRangeException.ThrowIfLessThan(floorLevel, RoomRules.MinFloorLevel);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(floorLevel, RoomRules.MaxFloorLevel);
        FloorLevel = floorLevel;
        UpdatedAt = now;
    }

    public void MoveTo(int sortOrder, DateTimeOffset now)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(sortOrder);
        if (SortOrder != sortOrder)
        {
            SortOrder = sortOrder;
            UpdatedAt = now;
        }
    }

    /// <summary>
    /// Replaces the geometry with a validated, canonical document from a reconstruction provider (PLAN section 5.2).
    /// Returns the ids of walls that no longer exist, whose photo tags and wall textures the caller must clear.
    /// </summary>
    public IReadOnlyList<string> ReplaceGeometry(RoomGeometryResult geometry, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        if (!geometry.IsValid)
        {
            throw new ArgumentException("Only validated geometry can be stored.", nameof(geometry));
        }

        var before = Geometry().Walls.Select(w => w.Id).ToList();
        var after = geometry.Geometry!.Walls.Select(w => w.Id).ToHashSet(StringComparer.Ordinal);
        GeometryJson = geometry.CanonicalJson!;
        GeometrySchemaVersion = geometry.Geometry.SchemaVersion;
        UpdatedAt = now;
        return before.Where(id => !after.Contains(id)).ToList();
    }

    /// <summary>The stored geometry. It was validated on the way in, so a parse failure here means corrupt data.</summary>
    public RoomGeometry Geometry() =>
        RoomGeometryJson.Parse(GeometryJson).Geometry ?? throw new InvalidOperationException($"Room {Id} has invalid stored geometry.");

    /// <summary>True when <paramref name="wallId"/> names a wall in the current geometry.</summary>
    public bool HasWall(string wallId) => Geometry().Walls.Any(w => string.Equals(w.Id, wallId, StringComparison.Ordinal));
}
