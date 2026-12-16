using System.Globalization;
using System.Text.RegularExpressions;

namespace Spacecraft.Domain.Scenes;

/// <summary>
/// The server half of SceneDocument v2 validation (PLAN section 5.3). The planner engine implements the same rules,
/// in the same order and with the same messages, against the shared fixtures (ADR-080). Structure and bounds only:
/// whether an item fits inside the walls or overlaps another is a warning in the planner, never a rejection.
/// </summary>
public static partial class SceneDocumentValidator
{
    [GeneratedRegex("^[a-z0-9]{1,16}$", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    [GeneratedRegex("^#[0-9A-Fa-f]{6}$", RegexOptions.CultureInvariant)]
    private static partial Regex ColourPattern();

    public static IReadOnlyList<string> Validate(SceneDocument scene, Func<Guid, CatalogueBounds?> catalogue)
    {
        ArgumentNullException.ThrowIfNull(scene);
        ArgumentNullException.ThrowIfNull(catalogue);
        var errors = new List<string>();

        if (scene.SchemaVersion != SceneLimits.SchemaVersion && scene.SchemaVersion != SceneLimits.PreviousSchemaVersion)
        {
            errors.Add($"schemaVersion must be {SceneLimits.PreviousSchemaVersion} or {SceneLimits.SchemaVersion}.");
            return errors;
        }

        var items = scene.Items ?? [];
        if (items.Count > SceneLimits.MaxItems)
        {
            errors.Add($"A design can have at most {SceneLimits.MaxItems} items.");
            return errors;
        }

        if (items.Any(i => i?.Id is null || !IdPattern().IsMatch(i.Id)))
        {
            errors.Add("Item ids must be 1-16 lowercase letters or digits.");
            return errors;
        }

        if (items.Select(i => i.Id).Distinct(StringComparer.Ordinal).Count() != items.Count)
        {
            errors.Add("Item ids must be unique.");
            return errors;
        }

        ValidateFinishes(scene.Finishes, errors);
        foreach (var item in items)
        {
            ValidateItem(item, catalogue, errors);
        }

        if (scene.Lighting is null || !SceneLimits.LightingModes.Contains(scene.Lighting.Mode ?? string.Empty))
        {
            errors.Add("lighting.mode must be day or evening.");
        }

        ValidateMeasures(scene.Measures, errors);
        return errors;
    }

    private static void ValidateMeasures(IReadOnlyList<SceneMeasure>? measures, List<string> errors)
    {
        if (measures is null)
        {
            return;
        }

        if (measures.Count > SceneLimits.MaxMeasures)
        {
            errors.Add($"A design can have at most {SceneLimits.MaxMeasures} measurements.");
            return;
        }

        if (measures.Any(m => m?.Id is null || !IdPattern().IsMatch(m.Id)))
        {
            errors.Add("Measurement ids must be 1-16 lowercase letters or digits.");
            return;
        }

        if (measures.Select(m => m.Id).Distinct(StringComparer.Ordinal).Count() != measures.Count)
        {
            errors.Add("Measurement ids must be unique.");
            return;
        }

        foreach (var measure in measures)
        {
            if (measure.A is null || measure.B is null
                || Math.Abs(measure.A.X) > SceneLimits.MaxCoordinateMm || Math.Abs(measure.A.Y) > SceneLimits.MaxCoordinateMm
                || Math.Abs(measure.B.X) > SceneLimits.MaxCoordinateMm || Math.Abs(measure.B.Y) > SceneLimits.MaxCoordinateMm)
            {
                errors.Add($"Measurement {measure.Id} is more than {SceneLimits.MaxCoordinateMm / 1000} m from the origin.");
            }
            else if (Math.Sqrt(Math.Pow(measure.B.X - measure.A.X, 2) + Math.Pow(measure.B.Y - measure.A.Y, 2)) < SceneLimits.MinMeasureLengthMm)
            {
                errors.Add($"Measurement {measure.Id} must be at least {SceneLimits.MinMeasureLengthMm} mm long.");
            }
        }
    }

    /// <summary>
    /// The current schema version, colours in upper case and labels without surrounding spaces; everything else is
    /// kept as sent.
    /// </summary>
    public static SceneDocument Normalise(SceneDocument scene)
    {
        ArgumentNullException.ThrowIfNull(scene);
        static WallFinish Wall(WallFinish f) => f with { Colour = f.Colour.ToUpperInvariant() };
        var finishes = scene.Finishes;
        return scene with
        {
            SchemaVersion = SceneLimits.SchemaVersion,
            Items = [.. scene.Items.Select(i => i.Label is null ? i : i with { Label = i.Label.Trim() })],
            Finishes = finishes with
            {
                WallDefault = Wall(finishes.WallDefault),
                Walls = finishes.Walls.ToDictionary(p => p.Key, p => Wall(p.Value), StringComparer.Ordinal),
                Ceiling = new CeilingFinish(finishes.Ceiling.Colour.ToUpperInvariant()),
            },
        };
    }

    private static void ValidateFinishes(SceneFinishes? finishes, List<string> errors)
    {
        if (finishes is null)
        {
            errors.Add("finishes is required.");
            return;
        }

        ValidateWallFinish(finishes.WallDefault, "The default wall finish", errors);

        var walls = finishes.Walls ?? new Dictionary<string, WallFinish>();
        if (walls.Count > SceneLimits.MaxWallFinishes)
        {
            errors.Add($"A design can set at most {SceneLimits.MaxWallFinishes} wall finishes.");
        }
        else if (walls.Keys.Any(k => !IdPattern().IsMatch(k)))
        {
            errors.Add("Wall finish keys must be wall ids.");
        }
        else
        {
            foreach (var (wallId, finish) in walls.OrderBy(p => p.Key, StringComparer.Ordinal))
            {
                ValidateWallFinish(finish, $"The finish for wall {wallId}", errors);
            }
        }

        if (finishes.Floor is null || !SceneLimits.FloorMaterials.Contains(finishes.Floor.MaterialId ?? string.Empty, StringComparer.Ordinal))
        {
            errors.Add("The floor material is not available.");
        }
        else if (finishes.Floor.RotationDeg is < 0 or > 359)
        {
            errors.Add("The floor rotation must be between 0 and 359 degrees.");
        }

        if (finishes.Ceiling is null || !IsColour(finishes.Ceiling.Colour))
        {
            errors.Add("The ceiling colour must be a hex colour like #FFFFFF.");
        }
    }

    private static void ValidateWallFinish(WallFinish? finish, string label, List<string> errors)
    {
        if (finish is null || !SceneLimits.WallFinishKinds.Contains(finish.Kind ?? string.Empty))
        {
            errors.Add($"{label} must be paint or photo.");
        }
        else if (!IsColour(finish.Colour))
        {
            errors.Add($"{label} needs a hex colour like #F2EEE8.");
        }
        else if (!SceneLimits.Sheens.Contains(finish.Sheen ?? string.Empty))
        {
            errors.Add($"{label} needs a sheen of matte, satin or gloss.");
        }
    }

    private static void ValidateItem(SceneItem item, Func<Guid, CatalogueBounds?> catalogue, List<string> errors)
    {
        var bounds = catalogue(item.CatalogueItemId);
        if (bounds is null)
        {
            errors.Add($"Item {item.Id} uses a catalogue item that does not exist.");
            return;
        }

        if (item.Variant is not null && !bounds.Variants.Contains(item.Variant, StringComparer.Ordinal))
        {
            errors.Add($"Item {item.Id} uses a variant its catalogue item does not offer.");
        }

        var position = item.Position;
        if (position is null || Math.Abs(position.X) > SceneLimits.MaxCoordinateMm || Math.Abs(position.Y) > SceneLimits.MaxCoordinateMm)
        {
            errors.Add($"Item {item.Id} is more than {SceneLimits.MaxCoordinateMm / 1000} m from the origin.");
        }
        else if (position.ElevationMm is < 0 or > SceneLimits.MaxElevationMm)
        {
            errors.Add($"Item {item.Id} must be between 0 and {SceneLimits.MaxElevationMm} mm above the floor.");
        }

        if (item.RotationDeg is < 0 or > 359)
        {
            errors.Add($"Item {item.Id} rotation must be between 0 and 359 degrees.");
        }

        var size = item.DimensionsMm;
        if (size is null
            || !WithinScale(size.W, bounds.WidthMm, bounds)
            || !WithinScale(size.D, bounds.DepthMm, bounds)
            || !WithinScale(size.H, bounds.HeightMm, bounds))
        {
            errors.Add(string.Create(
                CultureInfo.InvariantCulture,
                $"Item {item.Id} must stay between {bounds.MinScale:0.##}x and {bounds.MaxScale:0.##}x its catalogue size."));
        }

        if (item.Label is not null)
        {
            var label = item.Label.Trim();
            if (label.Length is 0 or > SceneLimits.MaxLabelLength)
            {
                errors.Add($"Item {item.Id} label must be 1 to {SceneLimits.MaxLabelLength} characters.");
            }
            else if (label.Any(c => char.IsControl(c) || c is '<' or '>'))
            {
                errors.Add($"Item {item.Id} label must be plain text, without < or > or control characters.");
            }
        }
    }

    private static bool WithinScale(int value, int baseMm, CatalogueBounds bounds) =>
        value >= baseMm * bounds.MinScale - SceneLimits.ResizeToleranceMm
        && value <= baseMm * bounds.MaxScale + SceneLimits.ResizeToleranceMm;

    private static bool IsColour(string? value) => value is not null && ColourPattern().IsMatch(value);
}
