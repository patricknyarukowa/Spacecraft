using Spacecraft.Domain.Common;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Projects;

public static class DesignRules
{
    public const int NameMaxLength = 100;
    public const string CurrentStateName = "Current state";

    /// <summary>The current state plus proposals (Phase 7). Enforced under an application lock.</summary>
    public const int MaxDesignsPerRoom = 20;

    /// <summary>Planner renders are small; anything bigger isn't one.</summary>
    public const int MaxThumbnailBytes = 4 * 1024 * 1024;
}

/// <summary>
/// A design of a room: finishes, furniture and lighting over the room's geometry (PLAN section 5.3). Every room has
/// exactly one current-state design, created with the room and never deleted; proposals are further designs, blank or
/// duplicated from another design of the same room. <see cref="OwnerId"/> is copied from the room.
/// </summary>
public sealed class Design : IOwned
{
    private Design() { }

    public Guid Id { get; private set; }

    public Guid RoomId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public bool IsCurrentState { get; private set; }

    public string SceneJson { get; private set; } = string.Empty;

    public int SceneSchemaVersion { get; private set; }

    /// <summary>The design this one was copied from, for display only: no foreign key, so either can be deleted.</summary>
    public Guid? DuplicatedFromId { get; private set; }

    /// <summary>The house version this design is the room's part of (ADR-141); null in a Room project.</summary>
    public Guid? HouseVersionId { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    /// <summary>
    /// A room's first design. It is empty unless <paramref name="scene"/> gives it one, already validated against the
    /// catalogue (the room wizard's furniture and finishes, ADR-137).
    /// </summary>
    public static Design CreateCurrentState(Room room, DateTimeOffset now, SceneDocumentResult? scene = null)
    {
        ArgumentNullException.ThrowIfNull(room);
        if (scene is { IsValid: false })
        {
            throw new ArgumentException("Only a validated scene can be stored.", nameof(scene));
        }

        var json = scene?.CanonicalJson ?? SceneDocumentJson.Serialize(SceneLimits.Empty());
        return new Design
        {
            Id = Ids.New(now),
            RoomId = room.Id,
            OwnerId = room.OwnerId,
            Name = DesignRules.CurrentStateName,
            IsCurrentState = true,
            SceneJson = json,
            SceneSchemaVersion = scene?.Scene?.SchemaVersion ?? SceneLimits.Empty().SchemaVersion,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    /// <summary>A blank proposal: the room as it is, with default finishes and no furniture.</summary>
    public static Design CreateProposal(Room room, string name, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(room);
        var scene = SceneLimits.Empty();
        return new Design
        {
            Id = Ids.New(now),
            RoomId = room.Id,
            OwnerId = room.OwnerId,
            Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name)),
            IsCurrentState = false,
            SceneJson = SceneDocumentJson.Serialize(scene),
            SceneSchemaVersion = scene.SchemaVersion,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    /// <summary>
    /// A proposal with this design's scene. The stored scene was validated when saved, and retired catalogue items stay
    /// valid in scenes that place them (ADR-089), so the copy is taken as it is.
    /// </summary>
    public Design Duplicate(string name, DateTimeOffset now) => new()
    {
        Id = Ids.New(now),
        RoomId = RoomId,
        OwnerId = OwnerId,
        Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name)),
        IsCurrentState = false,
        SceneJson = SceneJson,
        SceneSchemaVersion = SceneSchemaVersion,
        DuplicatedFromId = Id,
        CreatedAt = now,
        UpdatedAt = now,
    };

    /// <summary>
    /// Makes this design the room's part of <paramref name="version"/>, taking the version's name (ADR-141). Used when a
    /// house is first opened and when a room is added to a house.
    /// </summary>
    public void AttachTo(HouseVersion version, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(version);
        if (version.IsCurrentState != IsCurrentState)
        {
            throw new InvalidOperationException("A room's current state belongs to the house's current state, and only there.");
        }

        HouseVersionId = version.Id;
        Name = version.Name;
        UpdatedAt = now;
    }

    /// <summary>Back to a design of its room alone, when a house becomes a Room project again.</summary>
    public void Detach(DateTimeOffset now)
    {
        HouseVersionId = null;
        UpdatedAt = now;
    }

    /// <summary>
    /// The room's part of another house version, starting as a copy of this design (a duplicated version, or a room
    /// added to a house with proposals). The stored scene was validated when saved, so it is copied as it is.
    /// </summary>
    public Design CopyFor(HouseVersion version, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(version);
        return new Design
        {
            Id = Ids.New(now),
            RoomId = RoomId,
            OwnerId = OwnerId,
            Name = version.Name,
            IsCurrentState = version.IsCurrentState,
            SceneJson = SceneJson,
            SceneSchemaVersion = SceneSchemaVersion,
            HouseVersionId = version.Id,
            CreatedAt = now,
            UpdatedAt = now,
        };
    }

    /// <summary>An empty design of the room for a blank house version.</summary>
    public static Design BlankFor(Room room, HouseVersion version, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(room);
        ArgumentNullException.ThrowIfNull(version);
        var design = CreateProposal(room, version.Name, now);
        design.HouseVersionId = version.Id;
        return design;
    }

    public void Rename(string name, DateTimeOffset now)
    {
        Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name));
        UpdatedAt = now;
    }

    /// <summary>Replaces the scene with a validated, canonical document.</summary>
    public void ReplaceScene(SceneDocumentResult scene, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(scene);
        if (!scene.IsValid)
        {
            throw new ArgumentException("Only a validated scene can be stored.", nameof(scene));
        }

        SceneJson = scene.CanonicalJson!;
        SceneSchemaVersion = scene.Scene!.SchemaVersion;
        UpdatedAt = now;
    }

    /// <summary>The stored scene. It was validated on the way in, so a parse failure here means corrupt data.</summary>
    public SceneDocument Scene() =>
        SceneDocumentJson.Read(SceneJson) ?? throw new InvalidOperationException($"Design {Id} has an invalid stored scene.");
}
