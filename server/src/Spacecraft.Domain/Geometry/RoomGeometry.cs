using System.Text.Json;
using System.Text.Json.Serialization;

namespace Spacecraft.Domain.Geometry;

/// <summary>
/// <c>RoomGeometry</c> v1 (PLAN section 5.2, ADR-018): the contract every reconstruction provider produces and the
/// planner consumes. Lengths are integer millimetres; the polygon is the interior face of the walls. Interior walls
/// (ADR-130) are optional free-standing walls inside the room, full ceiling height.
/// </summary>
public sealed record RoomGeometry(
    int SchemaVersion,
    GeometrySource Source,
    int CeilingHeightMm,
    IReadOnlyList<GeometryCorner> Corners,
    IReadOnlyList<GeometryWall> Walls,
    IReadOnlyList<GeometryOpening> Openings,
    IReadOnlyList<GeometryInteriorWall>? InteriorWalls = null);

public sealed record GeometrySource(string Provider, int ProviderVersion);

public sealed record GeometryCorner(string Id, int X, int Y);

public sealed record GeometryWall(string Id, string From, string To, int ThicknessMm);

/// <summary>A point on the plan, in millimetres.</summary>
public sealed record GeometryPoint(int X, int Y);

/// <summary>A straight wall inside the room from one point to another (ADR-130). Its centre line runs between the points.</summary>
public sealed record GeometryInteriorWall(string Id, GeometryPoint From, GeometryPoint To, int ThicknessMm);

public sealed record GeometryOpening(
    string Id,
    string WallId,
    string Type,
    int OffsetMm,
    int WidthMm,
    int HeightMm,
    int SillMm,
    DoorProperties? Door = null,
    string? Style = null);

public sealed record DoorProperties(string Hinge, string Swing);

/// <summary>
/// How an opening is drawn (ADR-122, ADR-131). Optional: a door without a style is <c>single</c>, a window without one
/// <c>casement</c> and a passage without one a plain square-headed doorway, which is how every room saved before
/// styles existed is shown.
/// </summary>
public static class OpeningStyles
{
    public const string DefaultDoor = "single";
    public const string DefaultWindow = "casement";

    public static readonly IReadOnlyList<string> Door = ["single", "double", "sliding", "entry", "garage"];
    public static readonly IReadOnlyList<string> Window = ["casement", "sliding", "fixed"];
    public static readonly IReadOnlyList<string> Passage = ["arch"];
}

/// <summary>Limits from PLAN section 5.2. Shared by the validator, the API documentation and the tests.</summary>
public static class RoomGeometryLimits
{
    public const int SchemaVersion = 1;
    public const int MaxJsonBytes = 64 * 1024;
    public const int MinCorners = 3;
    public const int MaxCorners = 64;
    public const int MaxOpenings = 128;
    public const int MaxInteriorWalls = 64;
    public const int MinWallLengthMm = 100;
    public const int MinCeilingHeightMm = 1800;
    public const int MaxCeilingHeightMm = 6000;
    public const int MinWallThicknessMm = 50;
    public const int MaxWallThicknessMm = 1000;
    public const int MinOpeningSizeMm = 100;

    /// <summary>Plan coordinates stay within +/-100 m, so area arithmetic never overflows.</summary>
    public const int MaxCoordinateMm = 100_000;

    public const int MaxIdLength = 16;

    public static readonly IReadOnlySet<string> Providers = new HashSet<string>(StringComparer.Ordinal) { "manual", "photo" };
    public static readonly IReadOnlySet<string> OpeningTypes = new HashSet<string>(StringComparer.Ordinal) { "door", "window", "passage" };
    public static readonly IReadOnlySet<string> Hinges = new HashSet<string>(StringComparer.Ordinal) { "left", "right" };
    public static readonly IReadOnlySet<string> Swings = new HashSet<string>(StringComparer.Ordinal) { "in", "out" };
}

/// <summary>Strict (de)serialisation: unknown members, string numbers, comments and deep nesting are all rejected.</summary>
public static class RoomGeometryJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict,
        ReadCommentHandling = JsonCommentHandling.Disallow,
        AllowTrailingCommas = false,
        MaxDepth = 8,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
    };

    public static string Serialize(RoomGeometry geometry) => JsonSerializer.Serialize(geometry, Options);

    /// <summary>
    /// Parses, validates and normalises (counter-clockwise) a geometry document. Returns the canonical JSON to
    /// store, or the validation errors.
    /// </summary>
    public static RoomGeometryResult Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return RoomGeometryResult.Invalid("A geometry document is required.");
        }

        if (System.Text.Encoding.UTF8.GetByteCount(json) > RoomGeometryLimits.MaxJsonBytes)
        {
            return RoomGeometryResult.Invalid($"The geometry document is larger than {RoomGeometryLimits.MaxJsonBytes / 1024} KB.");
        }

        RoomGeometry? geometry;
        try
        {
            geometry = JsonSerializer.Deserialize<RoomGeometry>(json, Options);
        }
        catch (JsonException)
        {
            // The exception text can echo document content; report a fixed message.
            return RoomGeometryResult.Invalid("The geometry document is not valid RoomGeometry JSON.");
        }

        if (geometry is null)
        {
            return RoomGeometryResult.Invalid("A geometry document is required.");
        }

        return Validate(geometry);
    }

    /// <summary>Validates and normalises an already-bound model (for example an API request body).</summary>
    public static RoomGeometryResult Validate(RoomGeometry? geometry)
    {
        if (geometry is null)
        {
            return RoomGeometryResult.Invalid("A geometry document is required.");
        }

        var errors = RoomGeometryValidator.Validate(geometry);
        if (errors.Count > 0)
        {
            return new RoomGeometryResult(null, null, errors);
        }

        var normalised = RoomGeometryValidator.NormaliseCounterClockwise(geometry);
        var json = Serialize(normalised);
        return System.Text.Encoding.UTF8.GetByteCount(json) > RoomGeometryLimits.MaxJsonBytes
            ? RoomGeometryResult.Invalid($"The geometry document is larger than {RoomGeometryLimits.MaxJsonBytes / 1024} KB.")
            : new RoomGeometryResult(normalised, json, []);
    }
}

public sealed record RoomGeometryResult(RoomGeometry? Geometry, string? CanonicalJson, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0 && Geometry is not null;

    public static RoomGeometryResult Invalid(string error) => new(null, null, [error]);
}
