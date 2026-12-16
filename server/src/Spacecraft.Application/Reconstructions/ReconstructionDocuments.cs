using System.Text.Json;
using System.Text.Json.Serialization;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Application.Reconstructions;

// The JSON documents a job stores (PLAN section 15.4). They are written only by the server, so reading them back
// checks shape, not content; each carries a schema version so stored jobs can be migrated.

/// <summary>
/// What the job works from. <see cref="Geometry"/> is the validated target floor plan: the rectangle the user entered,
/// or a copy of the room's plan when they kept it (<see cref="ShapeKind"/> <c>current</c>). <see cref="RoomVersion"/>
/// is the room's version when the job started: accepting requires it unchanged, so a plan edited meanwhile isn't
/// overwritten.
/// </summary>
public sealed record PhotoJobInput(int SchemaVersion, string ShapeKind, RoomGeometry Geometry, IReadOnlyList<PhotoAssignment> Photos, string RoomVersion);

public sealed record PhotoAssignment(Guid PhotoId, string WallId);

/// <summary>The photo check (ADR-112).</summary>
public sealed record CheckResult(int SchemaVersion, CheckVerdict Verdict, IReadOnlyList<PhotoCheck> Photos, IReadOnlyList<CheckAdvice> Advice);

/// <summary>
/// One photo's result. <see cref="Codes"/> are the per-photo advice codes; <see cref="Usable"/> is false when the photo
/// can't help at all (blurry, too dark or too bright). <see cref="Quality"/> is null when the stored file couldn't be read.
/// </summary>
public sealed record PhotoCheck(Guid PhotoId, string WallId, bool Usable, PhotoQuality? Quality, IReadOnlyList<string> Codes);

/// <summary>
/// An advice code for the apps to turn into a sentence and an action. <see cref="Blocking"/> advice stops building;
/// the rest are warnings the user may build past.
/// </summary>
public sealed record CheckAdvice(string Code, bool Blocking, Guid? PhotoId, string? WallId);

/// <summary>What the job proposes; the user reviews it and accepts some or all of it.</summary>
public sealed record Proposal(
    int SchemaVersion,
    IReadOnlyList<ProposedItem> Items,
    IReadOnlyList<ProposedOpening> Openings,
    IReadOnlyList<Sighting> NotInCatalogue,
    bool DoorFound);

/// <summary>
/// A detected piece of furniture as a catalogue item. <see cref="AlongMm"/> (from the wall's start corner) and
/// <see cref="ExtraMm"/> (distance beyond standing against the wall) let the server place an alternative the same way.
/// <see cref="AnotherRoom"/>: seen through a doorway, so not kept by default. <see cref="Sightings"/>: photos it was seen
/// in (merged). <see cref="Suggested"/>: ticked in the review to start with (a confident score, not through a doorway).
/// <see cref="IsBox"/>: the catalogue has no model for <see cref="Label"/>, so this is the "Box" item at the size seen in
/// the photo, labelled with what was found (ADR-119).
/// </summary>
public sealed record ProposedItem(
    string Id,
    string Label,
    Guid PhotoId,
    PhotoBox Box,
    double Score,
    string WallId,
    int AlongMm,
    int ExtraMm,
    Guid CatalogueItemId,
    IReadOnlyList<Guid> Alternatives,
    ScenePosition Position,
    int RotationDeg,
    SceneDimensions DimensionsMm,
    bool AnotherRoom,
    int Sightings,
    bool Suggested,
    bool IsBox = false);

/// <summary>
/// A door or window found on a wall, ready to add to the floor plan. <see cref="Suggested"/> says whether it starts ticked
/// in the review; a window worked out from curtains or blinds (<see cref="BehindCurtains"/>, ADR-124) does not.
/// </summary>
public sealed record ProposedOpening(
    string Id,
    string Type,
    string WallId,
    int OffsetMm,
    int WidthMm,
    int HeightMm,
    int SillMm,
    Guid PhotoId,
    PhotoBox Box,
    double Score,
    bool Suggested = true,
    bool BehindCurtains = false);

/// <summary>
/// Something found that the catalogue has no model for (a fan, say). Listed only when there is no "Box" item to stand in
/// for it (an admin retired it).
/// </summary>
public sealed record Sighting(string Label, Guid PhotoId, PhotoBox Box, double Score);

public static class ReconstructionDocuments
{
    public const int SchemaVersion = 1;

    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict,
        MaxDepth = 12,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public static string Serialize<T>(T document) => JsonSerializer.Serialize(document, Options);

    /// <summary>Reads a stored document; a failure here means corrupt data.</summary>
    public static T Read<T>(string json) =>
        JsonSerializer.Deserialize<T>(json, Options) ?? throw new InvalidOperationException($"Stored {typeof(T).Name} is empty.");
}
