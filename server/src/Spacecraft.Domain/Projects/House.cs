using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.RegularExpressions;
using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Projects;

/// <summary>Limits of a whole house (PLAN section 20, ADR-140 to ADR-145). The planner engine's HOUSE_LIMITS mirrors these.</summary>
public static class HouseRules
{
    public const int SchemaVersion = 1;
    public const int MaxFloors = 12;
    public const int MinLevel = RoomRules.MinFloorLevel;
    public const int MaxLevel = RoomRules.MaxFloorLevel;
    public const int FloorNameMaxLength = 50;
    public const int SlabMm = 250;
    public const int MinFloorHeightMm = 2050;
    public const int MaxFloorHeightMm = 6500;
    public const int DefaultMinFloorHeightMm = 2600;
    public const int MaxStairs = 20;
    public const int MaxRoofs = 30;
    public const int MinStairWidthMm = 600;
    public const int MaxStairWidthMm = 2000;
    public const int MinRoofSideMm = 500;
    public const int MaxRoofSideMm = 60_000;
    public const int MaxRoofPitchDeg = 60;
    public const int MaxRoofOverhangMm = 1000;
    public const int MaxIdLength = 16;

    /// <summary>Layout version 2 adds the plot and its ground (ADR-150).</summary>
    public const int MaxLayoutJsonBytes = 256 * 1024;
    public const int MaxFinishesJsonBytes = 4 * 1024;

    /// <summary>Versions of one house, as for a room's designs.</summary>
    public const int MaxVersions = DesignRules.MaxDesignsPerRoom;

    /// <summary>One house save (PLAN section 20.7).</summary>
    public const long MaxSaveBytes = 8L * 1024 * 1024;

    public const int MaxRoomsPerSave = ProjectRules.MaxRoomsPerProject;

    public static readonly IReadOnlyList<int> QuarterTurns = [0, 90, 180, 270];
    public static readonly IReadOnlySet<string> StairTypes = new HashSet<string>(StringComparer.Ordinal) { "straight", "l", "u", "spiral" };
    public static readonly IReadOnlySet<string> StairTurns = new HashSet<string>(StringComparer.Ordinal) { "left", "right" };
    public static readonly IReadOnlySet<string> Handrails = new HashSet<string>(StringComparer.Ordinal) { "none", "left", "right", "both" };
    public static readonly IReadOnlySet<string> RoofTypes = new HashSet<string>(StringComparer.Ordinal) { "flat", "shed", "gable", "hip", "pyramid" };
    public static readonly IReadOnlyList<string> RoofMaterials = ["roof-tiles", "roof-metal", "roof-slate", "plain"];

    public static bool IsQuarterTurn(int degrees) => QuarterTurns.Contains(degrees);

    public static string DefaultFloorName(int level) => level switch
    {
        0 => "Ground floor",
        -1 => "Basement",
        < 0 => $"Basement {-level}",
        < 10 => $"{Ordinals[level]} floor",
        _ => $"Floor {level}",
    };

    private static readonly string[] Ordinals = ["Ground", "First", "Second", "Third", "Fourth", "Fifth", "Sixth", "Seventh", "Eighth", "Ninth"];

    /// <summary>The highest ceiling on the floor plus the slab, and never less than the usual minimum.</summary>
    public static int DefaultFloorHeight(IEnumerable<int> ceilingHeightsMm) =>
        Math.Min(MaxFloorHeightMm, Math.Max(DefaultMinFloorHeightMm, ceilingHeightsMm.DefaultIfEmpty(0).Max() + SlabMm));

    public static HouseFinishesDocument DefaultFinishes() => new(SchemaVersion, new OutsideWallsFinish("#E9E4DA"), new RoofFinish("roof-tiles", "#8A5A44"));
}

/// <summary>
/// The structure every version of a house shares (ADR-141): floors, stairs and roofs, and from version 2 the plot
/// and its ground (ADR-147, ADR-150). Rooms are rows of their own.
/// </summary>
public sealed record HouseLayoutDocument(
    int SchemaVersion,
    IReadOnlyList<HouseFloorDocument> Floors,
    IReadOnlyList<HouseStairDocument> Stairs,
    IReadOnlyList<HouseRoofDocument> Roofs,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] HousePlotDocument? Plot = null);

/// <summary>A floor: its level (0 is the ground floor), name and floor-to-floor height.</summary>
public sealed record HouseFloorDocument(int Level, string Name, int HeightMm);

/// <summary>A stair from <see cref="Level"/> to the floor above (ADR-143), centred on (X, Y) in the house.</summary>
public sealed record HouseStairDocument(
    string Id,
    int Level,
    string Type,
    int X,
    int Y,
    int RotationDeg,
    int WidthMm,
    string Turn,
    string Handrails,
    string Colour);

/// <summary>A rectangle of roof on top of <see cref="Level"/> (ADR-144), centred on (X, Y), its ridge along its width.</summary>
public sealed record HouseRoofDocument(
    string Id,
    int Level,
    string Type,
    int X,
    int Y,
    int WidthMm,
    int DepthMm,
    int RotationDeg,
    int PitchDeg,
    int OverhangMm);

/// <summary>What a house version adds outside the rooms (ADR-141).</summary>
public sealed record HouseFinishesDocument(int SchemaVersion, OutsideWallsFinish OutsideWalls, RoofFinish Roof);

public sealed record OutsideWallsFinish(string Colour);

public sealed record RoofFinish(string MaterialId, string Colour);

public sealed record HouseLayoutResult(HouseLayoutDocument? Layout, string? CanonicalJson, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0 && Layout is not null;

    public static HouseLayoutResult Invalid(string error) => new(null, null, [error]);
}

public sealed record HouseFinishesResult(HouseFinishesDocument? Finishes, string? CanonicalJson, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0 && Finishes is not null;

    public static HouseFinishesResult Invalid(string error) => new(null, null, [error]);
}

/// <summary>
/// The server half of the house layout and outside finishes rules. The planner engine's <c>validateHouseLayout</c> and
/// <c>validateHouseFinishes</c> implement the same rules with the same messages, against the shared cases in
/// fixtures/house-layout (ADR-080). Structure and bounds only: where rooms and stairs sit is the editor's concern, as
/// it is for furniture (PLAN section 5.3).
/// </summary>
public static partial class HouseJson
{
    [GeneratedRegex("^[A-Za-z0-9_-]+$", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    [GeneratedRegex("^#[0-9A-Fa-f]{6}$", RegexOptions.CultureInvariant)]
    private static partial Regex ColourPattern();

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

    public static IReadOnlyList<string> ValidateLayout(HouseLayoutDocument layout)
    {
        ArgumentNullException.ThrowIfNull(layout);
        var errors = new List<string>();
        if (layout.SchemaVersion is not (HouseRules.SchemaVersion or OutdoorRules.LayoutSchemaVersion))
        {
            return ["The house layout is from a newer version of Spacecraft."];
        }

        var empty = OutdoorJson.EmptyEntries(("floors", layout.Floors), ("stairs", layout.Stairs), ("roofs", layout.Roofs));
        if (empty.Count > 0)
        {
            return empty;
        }

        var floors = layout.Floors ?? [];
        if (floors.Count is < 1 or > HouseRules.MaxFloors)
        {
            errors.Add($"A house has 1 to {HouseRules.MaxFloors} floors.");
        }

        var levels = floors.Select(f => f.Level).ToList();
        if (levels.Distinct().Count() != levels.Count)
        {
            errors.Add("Each floor level can appear only once.");
        }

        var sorted = levels.Order().ToList();
        if (sorted.Where((level, i) => i > 0 && level != sorted[i - 1] + 1).Any())
        {
            errors.Add("Floors must follow on from each other with no gaps.");
        }

        foreach (var f in floors)
        {
            if (f.Level is < HouseRules.MinLevel or > HouseRules.MaxLevel)
            {
                errors.Add($"Floor levels are from {HouseRules.MinLevel} to {HouseRules.MaxLevel}.");
            }

            if (string.IsNullOrWhiteSpace(f.Name) || f.Name.Length > HouseRules.FloorNameMaxLength)
            {
                errors.Add($"Each floor needs a name of up to {HouseRules.FloorNameMaxLength} characters.");
            }

            if (f.HeightMm is < HouseRules.MinFloorHeightMm or > HouseRules.MaxFloorHeightMm)
            {
                errors.Add($"Floor heights are from {HouseRules.MinFloorHeightMm} to {HouseRules.MaxFloorHeightMm} mm.");
            }
        }

        var levelSet = levels.ToHashSet();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        void CheckId(string? id, string what)
        {
            if (string.IsNullOrEmpty(id) || id.Length > HouseRules.MaxIdLength || !IdPattern().IsMatch(id))
            {
                errors.Add($"Each {what} needs a short id of letters, digits, - or _.");
            }
            else if (!ids.Add(id))
            {
                errors.Add($"The id {id} is used twice.");
            }
        }

        var stairs = layout.Stairs ?? [];
        if (stairs.Count > HouseRules.MaxStairs)
        {
            errors.Add($"A house has at most {HouseRules.MaxStairs} stairs.");
        }

        foreach (var s in stairs)
        {
            CheckId(s.Id, "stair");
            if (!levelSet.Contains(s.Level) || !levelSet.Contains(s.Level + 1))
            {
                errors.Add("A stair needs its floor and the floor above it.");
            }

            if (!HouseRules.StairTypes.Contains(s.Type ?? string.Empty))
            {
                errors.Add("Stairs are straight, L-shaped, U-shaped or spiral.");
            }

            if (!IsCoordinate(s.X) || !IsCoordinate(s.Y))
            {
                errors.Add("A stair is placed too far from the house.");
            }

            if (s.RotationDeg is < 0 or > 359)
            {
                errors.Add("A stair turns 0 to 359 degrees.");
            }

            if (s.WidthMm is < HouseRules.MinStairWidthMm or > HouseRules.MaxStairWidthMm)
            {
                errors.Add($"Stairs are {HouseRules.MinStairWidthMm} to {HouseRules.MaxStairWidthMm} mm wide.");
            }

            if (!HouseRules.StairTurns.Contains(s.Turn ?? string.Empty) || !HouseRules.Handrails.Contains(s.Handrails ?? string.Empty))
            {
                errors.Add("A stair has a turn of left or right and handrails on none, one or both sides.");
            }

            if (s.Colour is null || !ColourPattern().IsMatch(s.Colour))
            {
                errors.Add("A stair colour is a hex colour such as #A0522D.");
            }
        }

        var roofs = layout.Roofs ?? [];
        if (roofs.Count > HouseRules.MaxRoofs)
        {
            errors.Add($"A house has at most {HouseRules.MaxRoofs} roof pieces.");
        }

        foreach (var r in roofs)
        {
            CheckId(r.Id, "roof piece");
            if (!levelSet.Contains(r.Level))
            {
                errors.Add("A roof sits on one of the house’s floors.");
            }

            if (!HouseRules.RoofTypes.Contains(r.Type ?? string.Empty))
            {
                errors.Add("Roofs are flat, shed, gable, hip or pyramid.");
            }

            if (!IsCoordinate(r.X) || !IsCoordinate(r.Y))
            {
                errors.Add("A roof is placed too far from the house.");
            }

            if (r.WidthMm is < HouseRules.MinRoofSideMm or > HouseRules.MaxRoofSideMm || r.DepthMm is < HouseRules.MinRoofSideMm or > HouseRules.MaxRoofSideMm)
            {
                errors.Add($"A roof piece is {HouseRules.MinRoofSideMm} to {HouseRules.MaxRoofSideMm} mm on each side.");
            }

            if (!HouseRules.IsQuarterTurn(r.RotationDeg))
            {
                errors.Add("A roof piece turns in 90 degree steps.");
            }

            if (r.PitchDeg is < 0 or > HouseRules.MaxRoofPitchDeg)
            {
                errors.Add($"A roof's pitch is 0 to {HouseRules.MaxRoofPitchDeg} degrees.");
            }

            if (r.OverhangMm is < 0 or > HouseRules.MaxRoofOverhangMm)
            {
                errors.Add($"A roof's overhang is 0 to {HouseRules.MaxRoofOverhangMm} mm.");
            }
        }

        if (layout.Plot is not null)
        {
            OutdoorJson.ValidatePlot(layout.Plot, CheckId, errors);
        }

        return [.. errors.Distinct(StringComparer.Ordinal)];
    }

    public static IReadOnlyList<string> ValidateFinishes(HouseFinishesDocument finishes)
    {
        ArgumentNullException.ThrowIfNull(finishes);
        if (finishes.SchemaVersion != HouseRules.SchemaVersion)
        {
            return ["The outside finishes are from a newer version of Spacecraft."];
        }

        var errors = new List<string>();
        if (finishes.OutsideWalls?.Colour is not { } wall || !ColourPattern().IsMatch(wall))
        {
            errors.Add("The outside wall colour is a hex colour such as #E9E4DA.");
        }

        if (!HouseRules.RoofMaterials.Contains(finishes.Roof?.MaterialId ?? string.Empty))
        {
            errors.Add("Choose one of the roof materials.");
        }

        if (finishes.Roof?.Colour is not { } roof || !ColourPattern().IsMatch(roof))
        {
            errors.Add("The roof colour is a hex colour such as #8A5A44.");
        }

        return errors;
    }

    /// <summary>
    /// Validates a bound layout. It is stored as version 2, floors lowest first with trimmed names, colours in upper case.
    /// </summary>
    public static HouseLayoutResult Validate(HouseLayoutDocument? layout)
    {
        if (layout is null)
        {
            return HouseLayoutResult.Invalid("A house layout is required.");
        }

        var errors = ValidateLayout(layout);
        if (errors.Count > 0)
        {
            return new HouseLayoutResult(null, null, errors);
        }

        var normalised = layout with
        {
            SchemaVersion = OutdoorRules.LayoutSchemaVersion,
            Floors = [.. layout.Floors.OrderBy(f => f.Level).Select(f => f with { Name = f.Name.Trim() })],
            Stairs = [.. layout.Stairs.Select(s => s with { Colour = s.Colour.ToUpperInvariant() })],
            Roofs = [.. layout.Roofs],
        };
        var json = JsonSerializer.Serialize(normalised, Options);
        return System.Text.Encoding.UTF8.GetByteCount(json) > HouseRules.MaxLayoutJsonBytes
            ? HouseLayoutResult.Invalid($"The house layout is larger than {HouseRules.MaxLayoutJsonBytes / 1024} KB.")
            : new HouseLayoutResult(normalised, json, []);
    }

    public static HouseFinishesResult Validate(HouseFinishesDocument? finishes)
    {
        if (finishes is null)
        {
            return HouseFinishesResult.Invalid("The outside finishes are required.");
        }

        var errors = ValidateFinishes(finishes);
        if (errors.Count > 0)
        {
            return new HouseFinishesResult(null, null, errors);
        }

        var normalised = finishes with
        {
            OutsideWalls = new OutsideWallsFinish(finishes.OutsideWalls.Colour.ToUpperInvariant()),
            Roof = finishes.Roof with { Colour = finishes.Roof.Colour.ToUpperInvariant() },
        };
        return new HouseFinishesResult(normalised, JsonSerializer.Serialize(normalised, Options), []);
    }

    /// <summary>Parses then validates a layout (the shared fixture tests).</summary>
    public static HouseLayoutResult ParseLayout(string? json) =>
        Parse<HouseLayoutDocument, HouseLayoutResult>(json, HouseRules.MaxLayoutJsonBytes, Validate, HouseLayoutResult.Invalid, "house layout");

    public static HouseFinishesResult ParseFinishes(string? json) =>
        Parse<HouseFinishesDocument, HouseFinishesResult>(json, HouseRules.MaxFinishesJsonBytes, Validate, HouseFinishesResult.Invalid, "outside finishes");

    /// <summary>A stored layout; it was validated on the way in.</summary>
    public static HouseLayoutDocument ReadLayout(string json) =>
        JsonSerializer.Deserialize<HouseLayoutDocument>(json, Options) ?? throw new InvalidOperationException("Invalid stored house layout.");

    public static HouseFinishesDocument ReadFinishes(string json) =>
        JsonSerializer.Deserialize<HouseFinishesDocument>(json, Options) ?? throw new InvalidOperationException("Invalid stored outside finishes.");

    public static string Serialize(HouseFinishesDocument finishes) => JsonSerializer.Serialize(finishes, Options);

    public static string Serialize(HouseLayoutDocument layout) => JsonSerializer.Serialize(layout, Options);

    private static bool IsCoordinate(int value) => Math.Abs(value) <= RoomGeometryLimits.MaxCoordinateMm;

    private static TResult Parse<TDocument, TResult>(string? json, int maxBytes, Func<TDocument?, TResult> validate, Func<string, TResult> invalid, string what)
        where TDocument : class
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return invalid($"The {what} is required.");
        }

        if (System.Text.Encoding.UTF8.GetByteCount(json) > maxBytes)
        {
            return invalid($"The {what} is larger than {maxBytes / 1024} KB.");
        }

        try
        {
            return validate(JsonSerializer.Deserialize<TDocument>(json, Options));
        }
        catch (JsonException)
        {
            // The exception text can echo document content; report a fixed message.
            return invalid($"The {what} is not valid JSON.");
        }
    }
}

/// <summary>A house project's shared structure (ADR-141), one per house; its rooms are rows of their own.</summary>
public sealed class HouseLayout : IOwned
{
    private HouseLayout() { }

    public Guid Id { get; private set; }

    public Guid ProjectId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string LayoutJson { get; private set; } = string.Empty;

    public int SchemaVersion { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public static HouseLayout Create(Project project, HouseLayoutResult layout, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(project);
        var created = new HouseLayout { Id = Ids.New(now), ProjectId = project.Id, OwnerId = project.OwnerId };
        created.Replace(layout, now);
        return created;
    }

    public void Replace(HouseLayoutResult layout, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(layout);
        if (!layout.IsValid)
        {
            throw new ArgumentException("Only a validated layout can be stored.", nameof(layout));
        }

        LayoutJson = layout.CanonicalJson!;
        SchemaVersion = layout.Layout!.SchemaVersion;
        UpdatedAt = now;
    }

    public HouseLayoutDocument Layout() => HouseJson.ReadLayout(LayoutJson);
}

/// <summary>
/// A version of a whole house (ADR-141): "Current state", "Proposal A" and so on. Each room has one design per
/// version (<see cref="Design.HouseVersionId"/>); the version itself holds the outside finishes and, from Phase 15,
/// the garden (ADR-149; null until one is saved).
/// </summary>
public sealed class HouseVersion : IOwned
{
    private HouseVersion() { }

    public Guid Id { get; private set; }

    public Guid ProjectId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public bool IsCurrentState { get; private set; }

    public string FinishesJson { get; private set; } = string.Empty;

    public string? GardenJson { get; private set; }

    public Guid? DuplicatedFromId { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public static HouseVersion CreateCurrentState(Project project, DateTimeOffset now) => Create(project, DesignRules.CurrentStateName, isCurrentState: true, now);

    public static HouseVersion CreateProposal(Project project, string name, DateTimeOffset now) => Create(project, name, isCurrentState: false, now);

    /// <summary>A proposal with this version's outside finishes; the caller copies every room's design.</summary>
    public HouseVersion Duplicate(string name, DateTimeOffset now) => new()
    {
        Id = Ids.New(now),
        ProjectId = ProjectId,
        OwnerId = OwnerId,
        Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name)),
        IsCurrentState = false,
        FinishesJson = FinishesJson,
        GardenJson = GardenJson,
        DuplicatedFromId = Id,
        CreatedAt = now,
        UpdatedAt = now,
    };

    public void Rename(string name, DateTimeOffset now)
    {
        Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name));
        UpdatedAt = now;
    }

    public void ReplaceFinishes(HouseFinishesResult finishes, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(finishes);
        if (!finishes.IsValid)
        {
            throw new ArgumentException("Only validated finishes can be stored.", nameof(finishes));
        }

        FinishesJson = finishes.CanonicalJson!;
        UpdatedAt = now;
    }

    public void ReplaceGarden(HouseGardenResult garden, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(garden);
        if (!garden.IsValid)
        {
            throw new ArgumentException("Only a validated garden can be stored.", nameof(garden));
        }

        GardenJson = garden.CanonicalJson!;
        UpdatedAt = now;
    }

    /// <summary>The version's garden; an empty one until a garden is saved.</summary>
    public HouseGardenDocument Garden() => GardenJson is null ? OutdoorRules.EmptyGarden() : OutdoorJson.ReadGarden(GardenJson);

    /// <summary>Marks the version changed (a room's scene in it was saved), so its row version moves on.</summary>
    public void Touch(DateTimeOffset now) => UpdatedAt = now;

    public HouseFinishesDocument Finishes() => HouseJson.ReadFinishes(FinishesJson);

    private static HouseVersion Create(Project project, string name, bool isCurrentState, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(project);
        return new HouseVersion
        {
            Id = Ids.New(now),
            ProjectId = project.Id,
            OwnerId = project.OwnerId,
            Name = TextRules.RequireName(name, DesignRules.NameMaxLength, nameof(name)),
            IsCurrentState = isCurrentState,
            FinishesJson = HouseJson.Serialize(HouseRules.DefaultFinishes()),
            CreatedAt = now,
            UpdatedAt = now,
        };
    }
}

/// <summary>The latest render of a house version (as <see cref="DesignThumbnail"/> is for a design, ADR-095).</summary>
public sealed class HouseVersionThumbnail : IOwned
{
    private HouseVersionThumbnail() { }

    public Guid HouseVersionId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string StorageKey { get; private set; } = string.Empty;

    public int Width { get; private set; }

    public int Height { get; private set; }

    public DateTimeOffset RenderedAt { get; private set; }

    public static HouseVersionThumbnail Create(HouseVersion version, string storageKey, int width, int height, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(version);
        return new HouseVersionThumbnail { HouseVersionId = version.Id, OwnerId = version.OwnerId, StorageKey = storageKey, Width = width, Height = height, RenderedAt = now };
    }

    public void Replace(string storageKey, int width, int height, DateTimeOffset now)
    {
        StorageKey = storageKey;
        Width = width;
        Height = height;
        RenderedAt = now;
    }
}
