using System.Text.Json;
using System.Text.Json.Serialization;

namespace Spacecraft.Domain.Scenes;

/// <summary>
/// <c>SceneDocument</c> v2 (PLAN section 5.3, ADR-018; v2 adds item labels, ADR-119): what a design adds to its room. Lengths are integer
/// millimetres in plan coordinates (the room's), angles are whole degrees counter-clockwise from the plan's x axis.
/// </summary>
public sealed record SceneDocument(
    int SchemaVersion,
    SceneFinishes Finishes,
    IReadOnlyList<SceneItem> Items,
    SceneLighting Lighting,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<SceneMeasure>? Measures = null);

/// <summary>
/// A dimension line the user drew on the 2D plan (ADR-126): from <see cref="A"/> to <see cref="B"/> in plan
/// millimetres. Optional and additive, so it needs no schema version of its own.
/// </summary>
public sealed record SceneMeasure(string Id, ScenePoint A, ScenePoint B);

public sealed record ScenePoint(int X, int Y);

/// <summary>
/// Surface finishes. A wall uses its entry in <see cref="Walls"/> if there is one, otherwise <see cref="WallDefault"/>.
/// Entries for walls that no longer exist are kept and ignored when drawing.
/// </summary>
public sealed record SceneFinishes(
    WallFinish WallDefault,
    IReadOnlyDictionary<string, WallFinish> Walls,
    FloorFinish Floor,
    CeilingFinish Ceiling);

/// <summary>
/// <c>paint</c>: <see cref="Colour"/> with a <see cref="Sheen"/>. <c>photo</c>: the wall's own photo texture (a wall
/// has at most one, ADR-082), or the paint as a fallback where the wall has none.
/// </summary>
public sealed record WallFinish(string Kind, string Colour, string Sheen);

public sealed record FloorFinish(string MaterialId, int RotationDeg);

public sealed record CeilingFinish(string Colour);

/// <summary>
/// A placed catalogue item. <see cref="Position"/> is the centre of its footprint; at rotation 0 its width runs
/// along the plan's x axis and its front faces south (towards negative y). <see cref="Label"/> (v2) is the user's
/// own name for it, such as "Fan" on a labelled box: plain text, shown only as text.
/// </summary>
public sealed record SceneItem(
    string Id,
    Guid CatalogueItemId,
    string? Variant,
    ScenePosition Position,
    int RotationDeg,
    SceneDimensions DimensionsMm,
    bool Locked,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Label = null);

public sealed record ScenePosition(int X, int Y, int ElevationMm);

public sealed record SceneDimensions(int W, int D, int H);

public sealed record SceneLighting(string Mode);

/// <summary>Limits from PLAN section 5.3, shared by the validator, the API documentation and the tests.</summary>
public static class SceneLimits
{
    public const int SchemaVersion = 2;

    /// <summary>The version before labels; read and accepted, and saved as the current version.</summary>
    public const int PreviousSchemaVersion = 1;

    public const int MaxLabelLength = 60;
    public const int MaxJsonBytes = 256 * 1024;
    public const int MaxItems = 200;
    /// <summary>64 room walls and 64 interior walls (ADR-130).</summary>
    public const int MaxWallFinishes = 128;
    public const int MaxIdLength = 16;
    public const int MaxCoordinateMm = 100_000;
    public const int MaxElevationMm = 6_000;
    public const int MaxMeasures = 50;
    public const int MinMeasureLengthMm = 10;

    /// <summary>Tolerance for rounding when an item is resized in the client.</summary>
    public const int ResizeToleranceMm = 1;

    public static readonly IReadOnlySet<string> WallFinishKinds = new HashSet<string>(StringComparer.Ordinal) { "paint", "photo" };
    public static readonly IReadOnlySet<string> Sheens = new HashSet<string>(StringComparer.Ordinal) { "matte", "satin", "gloss" };
    public static readonly IReadOnlySet<string> LightingModes = new HashSet<string>(StringComparer.Ordinal) { "day", "evening" };

    /// <summary>
    /// Floor materials the planner ships (ADR-035). The shared fixtures pin this list for both implementations.
    /// </summary>
    public static readonly IReadOnlyList<string> FloorMaterials =
        ["oak", "walnut", "pine", "stone-tile", "marble", "black-tile", "carpet-beige", "concrete"];

    public const string DefaultWallColour = "#F2EEE8";
    public const string DefaultCeilingColour = "#FFFFFF";

    /// <summary>
    /// A new design: soft off-white walls (photo textures shown where the walls have them), oak floor, white
    /// ceiling, no furniture, daylight.
    /// </summary>
    public static SceneDocument Empty() => new(
        SchemaVersion,
        new SceneFinishes(
            new WallFinish("photo", DefaultWallColour, "matte"),
            new Dictionary<string, WallFinish>(StringComparer.Ordinal),
            new FloorFinish("oak", 0),
            new CeilingFinish(DefaultCeilingColour)),
        [],
        new SceneLighting("day"));
}

/// <summary>What the validator needs to know about a catalogue item a scene places.</summary>
public sealed record CatalogueBounds(int WidthMm, int DepthMm, int HeightMm, decimal MinScale, decimal MaxScale, IReadOnlyCollection<string> Variants);

/// <summary>Strict (de)serialisation, as for RoomGeometry.</summary>
public static class SceneDocumentJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict,
        ReadCommentHandling = JsonCommentHandling.Disallow,
        AllowTrailingCommas = false,
        MaxDepth = 8,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
    };

    public static string Serialize(SceneDocument scene) => JsonSerializer.Serialize(scene, Options);

    /// <summary>
    /// Reads a stored document. It was validated on the way in, so it is only checked for shape. A version 1 document
    /// is the same with no labels, so it is upgraded in memory and saved as version 2 the next time the design is saved.
    /// </summary>
    public static SceneDocument? Read(string json)
    {
        try
        {
            var scene = JsonSerializer.Deserialize<SceneDocument>(json, Options);
            return scene?.SchemaVersion == SceneLimits.PreviousSchemaVersion ? scene with { SchemaVersion = SceneLimits.SchemaVersion } : scene;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>Validates and normalises a bound model; returns the canonical JSON to store, or the errors.</summary>
    public static SceneDocumentResult Validate(SceneDocument? scene, Func<Guid, CatalogueBounds?> catalogue)
    {
        if (scene is null)
        {
            return SceneDocumentResult.Invalid("A scene document is required.");
        }

        var errors = SceneDocumentValidator.Validate(scene, catalogue);
        if (errors.Count > 0)
        {
            return new SceneDocumentResult(null, null, errors);
        }

        var normalised = SceneDocumentValidator.Normalise(scene);
        var json = Serialize(normalised);
        return System.Text.Encoding.UTF8.GetByteCount(json) > SceneLimits.MaxJsonBytes
            ? SceneDocumentResult.Invalid($"The scene document is larger than {SceneLimits.MaxJsonBytes / 1024} KB.")
            : new SceneDocumentResult(normalised, json, []);
    }

    /// <summary>Parses a JSON string, then validates it (used by the fixture tests).</summary>
    public static SceneDocumentResult Parse(string? json, Func<Guid, CatalogueBounds?> catalogue)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return SceneDocumentResult.Invalid("A scene document is required.");
        }

        if (System.Text.Encoding.UTF8.GetByteCount(json) > SceneLimits.MaxJsonBytes)
        {
            return SceneDocumentResult.Invalid($"The scene document is larger than {SceneLimits.MaxJsonBytes / 1024} KB.");
        }

        SceneDocument? scene;
        try
        {
            scene = JsonSerializer.Deserialize<SceneDocument>(json, Options);
        }
        catch (JsonException)
        {
            // The exception text can echo document content; report a fixed message.
            return SceneDocumentResult.Invalid("The scene document is not valid SceneDocument JSON.");
        }

        return Validate(scene, catalogue);
    }
}

public sealed record SceneDocumentResult(SceneDocument? Scene, string? CanonicalJson, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0 && Scene is not null;

    public static SceneDocumentResult Invalid(string error) => new(null, null, [error]);
}
