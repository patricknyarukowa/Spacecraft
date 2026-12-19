using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Projects;

/// <summary>Limits of the plot, its ground and the garden (PLAN section 21, ADR-146 to ADR-151). The engine's OUTDOOR_LIMITS mirrors these.</summary>
public static class OutdoorRules
{
    public const int LayoutSchemaVersion = 2;
    public const int GardenSchemaVersion = 1;
    public const int MaxCoordinateMm = 300_000;
    public const int MaxPlotSideMm = 500_000;
    public const int MinPlotSideMm = 1000;
    public const int MinDrawnSideMm = 100;
    public const int MinCorners = 3;
    public const int MaxCorners = 64;
    public const int MaxHeightPoints = 400;
    public const int MinHeightMm = -50_000;
    public const int MaxHeightMm = 50_000;
    public const int MaxCoverAreas = 50;
    public const int MaxSurfaces = 200;
    public const int MaxRaisedMm = 1500;
    public const int MaxPaths = 100;
    public const int MinLinePoints = 2;
    public const int MaxLinePoints = 64;
    public const int MinPathWidthMm = 300;
    public const int MaxPathWidthMm = 6000;
    public const int MaxFences = 100;
    public const int MinFenceHeightMm = 300;
    public const int MaxFenceHeightMm = 3000;
    public const int MaxGates = 10;
    public const int MinGateWidthMm = 600;
    public const int MaxGateWidthMm = 6000;
    public const int MaxPools = 10;
    public const int MinPoolSideMm = 1000;
    public const int MaxPoolSideMm = 50_000;
    public const int MinPoolDepthMm = 500;
    public const int MaxPoolDepthMm = 3000;
    public const int MaxSurroundMm = 3000;
    public const int MaxGardenItems = 400;
    public const int MaxGardenItemElevationMm = 6000;
    public const int MaxGardenJsonBytes = 512 * 1024;

    public static readonly IReadOnlySet<string> GroundModes = Set("flat", "sloped");
    public static readonly IReadOnlySet<string> GroundCovers = Set("grass", "soil", "sand", "rock");
    public static readonly IReadOnlySet<string> SurfaceMaterials =
        Set("lawn", "paving-sandstone", "paving-slate", "paving-brick", "gravel", "decking", "concrete", "tiles", "soil", "sand");
    public static readonly IReadOnlySet<string> PathMaterials =
        Set("paving-sandstone", "paving-slate", "paving-brick", "gravel", "stepping-stones", "decking", "concrete");
    public static readonly IReadOnlySet<string> FenceStyles = Set("picket", "panel", "post-and-rail", "wire", "brick-wall", "stone-wall", "hedge");
    public static readonly IReadOnlySet<string> GateTypes = Set("single", "double", "sliding");
    public static readonly IReadOnlySet<string> PoolKinds = Set("pool", "pond");
    public static readonly IReadOnlySet<string> PoolShapes = Set("rectangle", "rounded", "oval", "outline");
    public static readonly IReadOnlySet<string> PoolSurrounds = Set("paving-sandstone", "paving-slate", "concrete", "tiles", "decking");

    /// <summary>A plot with no outline yet: the editor draws one round the house when it opens (ADR-147).</summary>
    public static HousePlotDocument EmptyPlot(string groundMode) => new([], new HouseGroundDocument(groundMode, [], "grass", []));

    public static HouseGardenDocument EmptyGarden() => new(GardenSchemaVersion, [], [], [], [], []);

    private static HashSet<string> Set(params string[] values) => new(values, StringComparer.Ordinal);
}

public sealed record PlotPoint(int X, int Y);

/// <summary>The plot every version shares (ADR-147): its outline (empty until first drawn) and its ground.</summary>
public sealed record HousePlotDocument(IReadOnlyList<PlotPoint> Outline, HouseGroundDocument Ground);

/// <summary>Flat or sloped ground (ADR-148): heights at points, a natural cover and drawn areas of another cover.</summary>
public sealed record HouseGroundDocument(string Mode, IReadOnlyList<HeightPoint> Points, string Cover, IReadOnlyList<CoverArea> Areas);

public sealed record HeightPoint(string Id, int X, int Y, int HeightMm);

public sealed record CoverArea(string Id, string Cover, IReadOnlyList<PlotPoint> Outline);

/// <summary>A version's garden (ADR-149), in house millimetres.</summary>
public sealed record HouseGardenDocument(
    int SchemaVersion,
    IReadOnlyList<GardenSurface> Surfaces,
    IReadOnlyList<GardenPath> Paths,
    IReadOnlyList<GardenFence> Fences,
    IReadOnlyList<GardenPool> Pools,
    IReadOnlyList<SceneItem> Items);

public sealed record GardenSurface(string Id, string Material, IReadOnlyList<PlotPoint> Outline, int RaisedMm, bool Edging);

public sealed record GardenPath(string Id, string Material, IReadOnlyList<PlotPoint> Points, int WidthMm);

public sealed record GardenFence(string Id, string Style, IReadOnlyList<PlotPoint> Points, int HeightMm, string Colour, IReadOnlyList<GardenGate> Gates);

public sealed record GardenGate(string Id, string Type, int AtMm, int WidthMm);

public sealed record GardenPool(
    string Id,
    string Kind,
    string Shape,
    int X,
    int Y,
    int WidthMm,
    int LengthMm,
    int RotationDeg,
    IReadOnlyList<PlotPoint> Outline,
    int DepthMm,
    int? DeepEndMm,
    int SurroundMm,
    string Surround,
    int RimMm);

public sealed record HouseGardenResult(HouseGardenDocument? Garden, string? CanonicalJson, IReadOnlyList<string> Errors)
{
    public bool IsValid => Errors.Count == 0 && Garden is not null;

    public static HouseGardenResult Invalid(string error) => new(null, null, [error]);
}

/// <summary>
/// The server half of the plot, ground and garden rules. The planner engine's <c>validatePlot</c>, <c>outlineErrors</c>
/// and <c>validateGarden</c> give the same messages in the same order, against the shared cases (ADR-080).
/// </summary>
public static partial class OutdoorJson
{
    [GeneratedRegex("^[A-Za-z0-9_-]+$", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    [GeneratedRegex("^[a-z0-9]{1,16}$", RegexOptions.CultureInvariant)]
    private static partial Regex ItemIdPattern();

    [GeneratedRegex("^#[0-9A-Fa-f]{6}$", RegexOptions.CultureInvariant)]
    private static partial Regex ColourPattern();

    private sealed record Words(string Subject, string Object, string Possessive, int MinSideMm);

    private static readonly Words PlotWords = new("The plot", "the plot", "The plot's", OutdoorRules.MinPlotSideMm);
    private static readonly Words AreaWords = new("A ground area", "a ground area", "A ground area's", OutdoorRules.MinDrawnSideMm);
    private static readonly Words SurfaceWords = new("A surface", "a surface", "A surface's", OutdoorRules.MinDrawnSideMm);
    private static readonly Words PoolWords = new("A drawn pool", "a drawn pool", "A drawn pool's", OutdoorRules.MinDrawnSideMm);

    /// <summary>The plot's problems, added after the layout's own (ids are shared with stairs and roofs).</summary>
    /// <summary>
    /// The lists that hold a null entry (from hand-made JSON), which the checks that read each entry's fields can't
    /// take; worded as the engine words them (ADR-080).
    /// </summary>
    internal static List<string> EmptyEntries(params (string Words, IEnumerable<object?>? List)[] lists) =>
        [.. lists.Where(l => l.List?.Any(e => e is null) == true).Select(l => $"The {l.Words} list has an empty entry.")];

    internal static void ValidatePlot(HousePlotDocument plot, Action<string?, string> checkId, List<string> errors)
    {
        if ((plot.Outline ?? []).Count > 0)
        {
            errors.AddRange(OutlineErrors(plot.Outline, PlotWords));
        }

        var ground = plot.Ground;
        if (ground is null || !OutdoorRules.GroundModes.Contains(ground.Mode ?? string.Empty))
        {
            errors.Add("The ground is flat or sloped.");
            return;
        }

        if (!OutdoorRules.GroundCovers.Contains(ground.Cover ?? string.Empty))
        {
            errors.Add("The ground is grass, soil, sand or rock.");
        }

        var empty = EmptyEntries(("height points", ground.Points), ("ground areas", ground.Areas));
        if (empty.Count > 0)
        {
            errors.AddRange(empty);
            return;
        }

        var points = ground.Points ?? [];
        if (points.Count > OutdoorRules.MaxHeightPoints)
        {
            errors.Add($"A plot has at most {OutdoorRules.MaxHeightPoints} height points.");
        }

        foreach (var p in points)
        {
            checkId(p.Id, "height point");
            if (!IsCoordinate(p.X) || !IsCoordinate(p.Y))
            {
                errors.Add("A height point is too far from the house.");
            }

            if (p.HeightMm is < OutdoorRules.MinHeightMm or > OutdoorRules.MaxHeightMm)
            {
                errors.Add($"Heights are from {OutdoorRules.MinHeightMm} to {OutdoorRules.MaxHeightMm} mm.");
            }
        }

        var areas = ground.Areas ?? [];
        if (areas.Count > OutdoorRules.MaxCoverAreas)
        {
            errors.Add($"A plot has at most {OutdoorRules.MaxCoverAreas} ground areas.");
        }

        foreach (var a in areas)
        {
            checkId(a.Id, "ground area");
            if (!OutdoorRules.GroundCovers.Contains(a.Cover ?? string.Empty))
            {
                errors.Add("The ground is grass, soil, sand or rock.");
            }

            errors.AddRange(OutlineErrors(a.Outline, AreaWords));
        }
    }

    public static IReadOnlyList<string> ValidateGarden(HouseGardenDocument garden, Func<Guid, CatalogueBounds?> catalogue)
    {
        ArgumentNullException.ThrowIfNull(garden);
        ArgumentNullException.ThrowIfNull(catalogue);
        if (garden.SchemaVersion != OutdoorRules.GardenSchemaVersion)
        {
            return ["The garden is from a newer version of Spacecraft."];
        }

        var errors = new List<string>();
        var surfaces = garden.Surfaces ?? [];
        var paths = garden.Paths ?? [];
        var fences = garden.Fences ?? [];
        var pools = garden.Pools ?? [];
        var items = garden.Items ?? [];
        if (surfaces.Count > OutdoorRules.MaxSurfaces)
        {
            errors.Add($"A garden has at most {OutdoorRules.MaxSurfaces} surfaces.");
        }

        if (paths.Count > OutdoorRules.MaxPaths)
        {
            errors.Add($"A garden has at most {OutdoorRules.MaxPaths} paths.");
        }

        if (fences.Count > OutdoorRules.MaxFences)
        {
            errors.Add($"A garden has at most {OutdoorRules.MaxFences} fences, walls and hedges.");
        }

        if (pools.Count > OutdoorRules.MaxPools)
        {
            errors.Add($"A garden has at most {OutdoorRules.MaxPools} pools and ponds.");
        }

        if (items.Count > OutdoorRules.MaxGardenItems)
        {
            errors.Add($"A garden has at most {OutdoorRules.MaxGardenItems} items.");
        }

        if (errors.Count > 0)
        {
            return errors;
        }

        var empty = EmptyEntries(("surfaces", surfaces), ("paths", paths), ("fences", fences), ("pools", pools));
        if (empty.Count > 0)
        {
            return empty;
        }

        var emptyGates = EmptyEntries([.. fences.Select(f => ("gates", (IEnumerable<object?>?)f.Gates))]);
        if (emptyGates.Count > 0)
        {
            return [emptyGates[0]];
        }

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

        foreach (var s in surfaces)
        {
            CheckId(s.Id, "surface");
            if (!OutdoorRules.SurfaceMaterials.Contains(s.Material ?? string.Empty))
            {
                errors.Add("Choose one of the surface materials.");
            }

            if (s.RaisedMm < 0 || s.RaisedMm > (s.Material == "decking" ? OutdoorRules.MaxRaisedMm : 0))
            {
                errors.Add($"Only decking can be raised, up to {OutdoorRules.MaxRaisedMm} mm.");
            }

            if (s.Edging && s.Material != "soil")
            {
                errors.Add("Only a soil bed has an edging.");
            }

            errors.AddRange(OutlineErrors(s.Outline, SurfaceWords));
        }

        foreach (var p in paths)
        {
            CheckId(p.Id, "path");
            if (!OutdoorRules.PathMaterials.Contains(p.Material ?? string.Empty))
            {
                errors.Add("Choose one of the path materials.");
            }

            LineErrors(p.Points, "A path", errors);
            if (p.WidthMm is < OutdoorRules.MinPathWidthMm or > OutdoorRules.MaxPathWidthMm)
            {
                errors.Add($"Paths are {OutdoorRules.MinPathWidthMm} to {OutdoorRules.MaxPathWidthMm} mm wide.");
            }
        }

        foreach (var f in fences)
        {
            CheckId(f.Id, "fence");
            if (!OutdoorRules.FenceStyles.Contains(f.Style ?? string.Empty))
            {
                errors.Add("Choose one of the fence, wall and hedge styles.");
            }

            var lineOk = LineErrors(f.Points, "A fence", errors);
            if (f.HeightMm is < OutdoorRules.MinFenceHeightMm or > OutdoorRules.MaxFenceHeightMm)
            {
                errors.Add($"Fences, walls and hedges are {OutdoorRules.MinFenceHeightMm} to {OutdoorRules.MaxFenceHeightMm} mm high.");
            }

            if (f.Colour is null || !ColourPattern().IsMatch(f.Colour))
            {
                errors.Add("A fence colour is a hex colour such as #8B6B4A.");
            }

            var gates = f.Gates ?? [];
            if (gates.Count > OutdoorRules.MaxGates)
            {
                errors.Add($"A fence has at most {OutdoorRules.MaxGates} gates.");
            }

            var length = lineOk ? LineLength(f.Points) : 0;
            foreach (var g in gates)
            {
                CheckId(g.Id, "gate");
                if (!OutdoorRules.GateTypes.Contains(g.Type ?? string.Empty))
                {
                    errors.Add("Gates are single, double or sliding.");
                }

                if (g.WidthMm is < OutdoorRules.MinGateWidthMm or > OutdoorRules.MaxGateWidthMm)
                {
                    errors.Add($"Gates are {OutdoorRules.MinGateWidthMm} to {OutdoorRules.MaxGateWidthMm} mm wide.");
                }
                else if (lineOk && (g.AtMm - (g.WidthMm / 2.0) < 0 || g.AtMm + (g.WidthMm / 2.0) > length + 0.5))
                {
                    errors.Add("A gate must lie on its fence.");
                }
            }
        }

        foreach (var p in pools)
        {
            ValidatePool(p, CheckId, errors);
        }

        if (items.Any(i => i?.Id is null || !ItemIdPattern().IsMatch(i.Id)))
        {
            errors.Add("Garden item ids must be 1-16 lowercase letters or digits.");
        }
        else if (items.Select(i => i.Id).Distinct(StringComparer.Ordinal).Count() != items.Count)
        {
            errors.Add("Garden item ids must be unique.");
        }
        else
        {
            foreach (var item in items)
            {
                ValidateItem(item, catalogue, errors);
            }
        }

        return [.. errors.Distinct(StringComparer.Ordinal)];
    }

    /// <summary>Validates a bound garden; it is stored with fence colours in upper case and labels trimmed.</summary>
    public static HouseGardenResult Validate(HouseGardenDocument? garden, Func<Guid, CatalogueBounds?> catalogue)
    {
        if (garden is null)
        {
            return HouseGardenResult.Invalid("The garden is required.");
        }

        var errors = ValidateGarden(garden, catalogue);
        if (errors.Count > 0)
        {
            return new HouseGardenResult(null, null, errors);
        }

        var normalised = garden with
        {
            Fences = [.. garden.Fences.Select(f => f with { Colour = f.Colour.ToUpperInvariant() })],
            Items = [.. garden.Items.Select(i => i.Label is null ? i : i with { Label = i.Label.Trim() })],
        };
        var json = JsonSerializer.Serialize(normalised, HouseJson.Options);
        return System.Text.Encoding.UTF8.GetByteCount(json) > OutdoorRules.MaxGardenJsonBytes
            ? HouseGardenResult.Invalid($"The garden is larger than {OutdoorRules.MaxGardenJsonBytes / 1024} KB.")
            : new HouseGardenResult(normalised, json, []);
    }

    /// <summary>Parses then validates a garden (the shared fixture tests).</summary>
    public static HouseGardenResult ParseGarden(string? json, Func<Guid, CatalogueBounds?> catalogue)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return HouseGardenResult.Invalid("The garden is required.");
        }

        if (System.Text.Encoding.UTF8.GetByteCount(json) > OutdoorRules.MaxGardenJsonBytes)
        {
            return HouseGardenResult.Invalid($"The garden is larger than {OutdoorRules.MaxGardenJsonBytes / 1024} KB.");
        }

        try
        {
            return Validate(JsonSerializer.Deserialize<HouseGardenDocument>(json, HouseJson.Options), catalogue);
        }
        catch (JsonException)
        {
            // The exception text can echo document content; report a fixed message.
            return HouseGardenResult.Invalid("The garden is not valid JSON.");
        }
    }

    /// <summary>A stored garden; it was validated on the way in.</summary>
    public static HouseGardenDocument ReadGarden(string json) =>
        JsonSerializer.Deserialize<HouseGardenDocument>(json, HouseJson.Options) ?? throw new InvalidOperationException("Invalid stored garden.");

    public static string Serialize(HouseGardenDocument garden) => JsonSerializer.Serialize(garden, HouseJson.Options);

    private static void ValidatePool(GardenPool p, Action<string?, string> checkId, List<string> errors)
    {
        checkId(p.Id, "pool");
        if (!OutdoorRules.PoolKinds.Contains(p.Kind ?? string.Empty))
        {
            errors.Add("A pool is a pool or a pond.");
        }

        if (!OutdoorRules.PoolShapes.Contains(p.Shape ?? string.Empty))
        {
            errors.Add("Pools are rectangles, rounded rectangles, ovals or drawn outlines.");
        }

        if (!IsCoordinate(p.X) || !IsCoordinate(p.Y))
        {
            errors.Add("A pool is too far from the house.");
        }

        if (p.Shape == "outline")
        {
            errors.AddRange(OutlineErrors(p.Outline, PoolWords));
        }
        else
        {
            if (p.WidthMm is < OutdoorRules.MinPoolSideMm or > OutdoorRules.MaxPoolSideMm || p.LengthMm is < OutdoorRules.MinPoolSideMm or > OutdoorRules.MaxPoolSideMm)
            {
                errors.Add($"A pool is {OutdoorRules.MinPoolSideMm} to {OutdoorRules.MaxPoolSideMm} mm on each side.");
            }

            if ((p.Outline ?? []).Count > 0)
            {
                errors.Add("Only a drawn pool has an outline.");
            }
        }

        if (p.RotationDeg is < 0 or > 359)
        {
            errors.Add("A pool turns 0 to 359 degrees.");
        }

        if (p.DepthMm is < OutdoorRules.MinPoolDepthMm or > OutdoorRules.MaxPoolDepthMm)
        {
            errors.Add($"Pools are {OutdoorRules.MinPoolDepthMm} to {OutdoorRules.MaxPoolDepthMm} mm deep.");
        }
        else if (p.DeepEndMm is { } deep && (deep <= p.DepthMm || deep > OutdoorRules.MaxPoolDepthMm))
        {
            errors.Add($"A deep end is deeper than the pool, up to {OutdoorRules.MaxPoolDepthMm} mm.");
        }

        if (p.SurroundMm < 0 || p.SurroundMm > (p.Kind == "pond" ? 0 : OutdoorRules.MaxSurroundMm))
        {
            errors.Add(p.Kind == "pond" ? "A pond has no surround." : $"A pool's surround is 0 to {OutdoorRules.MaxSurroundMm} mm wide.");
        }

        if (!OutdoorRules.PoolSurrounds.Contains(p.Surround ?? string.Empty))
        {
            errors.Add("Choose one of the pool surround materials.");
        }

        if (p.RimMm is < OutdoorRules.MinHeightMm or > OutdoorRules.MaxHeightMm)
        {
            errors.Add($"A pool's rim is from {OutdoorRules.MinHeightMm} to {OutdoorRules.MaxHeightMm} mm.");
        }
    }

    private static void ValidateItem(SceneItem item, Func<Guid, CatalogueBounds?> catalogue, List<string> errors)
    {
        var bounds = catalogue(item.CatalogueItemId);
        if (bounds is null)
        {
            errors.Add($"Garden item {item.Id} uses a catalogue item that does not exist.");
            return;
        }

        if (item.Variant is not null && !bounds.Variants.Contains(item.Variant, StringComparer.Ordinal))
        {
            errors.Add($"Garden item {item.Id} uses a variant its catalogue item does not offer.");
        }

        var position = item.Position;
        if (position is null || !IsCoordinate(position.X) || !IsCoordinate(position.Y))
        {
            errors.Add($"Garden item {item.Id} is more than {OutdoorRules.MaxCoordinateMm / 1000} m from the house.");
        }
        else if (position.ElevationMm is < 0 or > OutdoorRules.MaxGardenItemElevationMm)
        {
            errors.Add($"Garden item {item.Id} must be between 0 and {OutdoorRules.MaxGardenItemElevationMm} mm above the ground.");
        }

        if (item.RotationDeg is < 0 or > 359)
        {
            errors.Add($"Garden item {item.Id} rotation must be between 0 and 359 degrees.");
        }

        var size = item.DimensionsMm;
        if (size is null || !WithinScale(size.W, bounds.WidthMm, bounds) || !WithinScale(size.D, bounds.DepthMm, bounds) || !WithinScale(size.H, bounds.HeightMm, bounds))
        {
            errors.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"Garden item {item.Id} must stay between {bounds.MinScale:0.##}x and {bounds.MaxScale:0.##}x its catalogue size."));
        }

        if (item.Label is not null)
        {
            var label = item.Label.Trim();
            if (label.Length is 0 or > SceneLimits.MaxLabelLength || label.Any(c => char.IsControl(c) || c is '<' or '>'))
            {
                errors.Add($"Garden item {item.Id} label must be 1 to {SceneLimits.MaxLabelLength} characters of plain text.");
            }
        }
    }

    private static bool WithinScale(int value, int baseMm, CatalogueBounds bounds) =>
        value >= baseMm * bounds.MinScale - SceneLimits.ResizeToleranceMm
        && value <= baseMm * bounds.MaxScale + SceneLimits.ResizeToleranceMm;

    /// <summary>The outline's problems, first the corner count (alone), then the reach (alone).</summary>
    private static List<string> OutlineErrors(IReadOnlyList<PlotPoint>? points, Words words)
    {
        var outline = points ?? [];
        if (outline.Count is < OutdoorRules.MinCorners or > OutdoorRules.MaxCorners)
        {
            return [$"{words.Subject} has {OutdoorRules.MinCorners} to {OutdoorRules.MaxCorners} corners."];
        }

        if (outline.Any(p => p is null || !IsCoordinate(p.X) || !IsCoordinate(p.Y)))
        {
            return [$"{words.Subject} is too far from the house."];
        }

        var errors = new List<string>();
        var n = outline.Count;
        if (Enumerable.Range(0, n).Any(i => Distance(outline[i], outline[(i + 1) % n]) < words.MinSideMm))
        {
            errors.Add($"Each side of {words.Object} is at least {words.MinSideMm} mm.");
        }
        else if (!IsSimple(outline))
        {
            errors.Add($"{words.Possessive} sides can't cross.");
        }

        if (outline.Max(p => p.X) - outline.Min(p => p.X) > OutdoorRules.MaxPlotSideMm || outline.Max(p => p.Y) - outline.Min(p => p.Y) > OutdoorRules.MaxPlotSideMm)
        {
            errors.Add($"{words.Subject} fits in {OutdoorRules.MaxPlotSideMm / 1000} by {OutdoorRules.MaxPlotSideMm / 1000} m.");
        }

        return errors;
    }

    /// <summary>A path's or fence's line; false when its points can't be measured.</summary>
    private static bool LineErrors(IReadOnlyList<PlotPoint>? points, string subject, List<string> errors)
    {
        var line = points ?? [];
        if (line.Count is < OutdoorRules.MinLinePoints or > OutdoorRules.MaxLinePoints)
        {
            errors.Add($"{subject} has {OutdoorRules.MinLinePoints} to {OutdoorRules.MaxLinePoints} points.");
            return false;
        }

        if (line.Any(p => p is null || !IsCoordinate(p.X) || !IsCoordinate(p.Y)))
        {
            errors.Add($"{subject} is too far from the house.");
            return false;
        }

        if (Enumerable.Range(1, line.Count - 1).Any(i => line[i].X == line[i - 1].X && line[i].Y == line[i - 1].Y))
        {
            errors.Add($"{subject}'s points must be apart.");
            return false;
        }

        return true;
    }

    private static double LineLength(IReadOnlyList<PlotPoint> points) =>
        Enumerable.Range(1, points.Count - 1).Sum(i => Distance(points[i - 1], points[i]));

    private static double Distance(PlotPoint a, PlotPoint b) => Math.Sqrt(((double)(b.X - a.X) * (b.X - a.X)) + ((double)(b.Y - a.Y) * (b.Y - a.Y)));

    private static bool IsCoordinate(int value) => value is >= -OutdoorRules.MaxCoordinateMm and <= OutdoorRules.MaxCoordinateMm;

    private static bool IsSimple(IReadOnlyList<PlotPoint> points)
    {
        var n = points.Count;
        for (var i = 0; i < n; i++)
        {
            for (var j = i + 1; j < n; j++)
            {
                var adjacent = j == i + 1 || (i == 0 && j == n - 1);
                if (!adjacent && SegmentsIntersect(points[i], points[(i + 1) % n], points[j], points[(j + 1) % n]))
                {
                    return false;
                }
            }
        }

        return true;
    }

    private static long Cross(PlotPoint o, PlotPoint a, PlotPoint b) => ((long)(a.X - o.X) * (b.Y - o.Y)) - ((long)(a.Y - o.Y) * (b.X - o.X));

    private static bool SegmentsIntersect(PlotPoint p1, PlotPoint p2, PlotPoint q1, PlotPoint q2)
    {
        var d1 = Math.Sign(Cross(q1, q2, p1));
        var d2 = Math.Sign(Cross(q1, q2, p2));
        var d3 = Math.Sign(Cross(p1, p2, q1));
        var d4 = Math.Sign(Cross(p1, p2, q2));
        if (d1 != d2 && d3 != d4 && d1 != 0 && d2 != 0 && d3 != 0 && d4 != 0)
        {
            return true;
        }

        return (d1 == 0 && OnSegment(q1, q2, p1)) || (d2 == 0 && OnSegment(q1, q2, p2)) || (d3 == 0 && OnSegment(p1, p2, q1)) || (d4 == 0 && OnSegment(p1, p2, q2));
    }

    private static bool OnSegment(PlotPoint a, PlotPoint b, PlotPoint p) =>
        p.X >= Math.Min(a.X, b.X) && p.X <= Math.Max(a.X, b.X) && p.Y >= Math.Min(a.Y, b.Y) && p.Y <= Math.Max(a.Y, b.Y);
}
