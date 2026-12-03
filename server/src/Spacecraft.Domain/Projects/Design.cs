using Spacecraft.Domain.Common;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Projects;

public static class DesignRules
{
    public const int NameMaxLength = 100;
    public const string CurrentStateName = "Current state";
}

/// <summary>
/// A design of a room: finishes, furniture and lighting over the room's geometry (PLAN section 5.3). Every room has
/// exactly one current-state design, created with the room; proposals (Phase 7) are further designs.
/// <see cref="OwnerId"/> is copied from the room.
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

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public static Design CreateCurrentState(Room room, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(room);
        var scene = SceneLimits.Empty();
        return new Design
        {
            Id = Ids.New(now),
            RoomId = room.Id,
            OwnerId = room.OwnerId,
            Name = DesignRules.CurrentStateName,
            IsCurrentState = true,
            SceneJson = SceneDocumentJson.Serialize(scene),
            SceneSchemaVersion = scene.SchemaVersion,
            CreatedAt = now,
            UpdatedAt = now,
        };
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
