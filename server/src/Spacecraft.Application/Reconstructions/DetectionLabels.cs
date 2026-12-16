namespace Spacecraft.Application.Reconstructions;

public enum LabelKind
{
    /// <summary>Stands with its back to a wall (wardrobe, bed, fridge).</summary>
    AgainstWall = 1,

    /// <summary>Stands in the room (table, chair, rug); moved off the wall by how low it sits in the photo.</summary>
    FreeStanding = 2,

    Door = 3,
    Window = 4,

    /// <summary>Hangs on a wall (picture, curtains, wall cabinet); its height comes from where it sits in the photo.</summary>
    WallMounted = 5,

    /// <summary>Hangs from the ceiling (light, fan), out in the room.</summary>
    Ceiling = 6,
}

/// <summary>
/// A detection label and the catalogue items it maps to (ADR-111). <see cref="Words"/> are whole-word phrases matched
/// against catalogue item names (so "bed" matches "Double bed" but not "Bedside table"); <see cref="Except"/> removes
/// names containing any of its phrases. An empty <see cref="Words"/> means nothing in the catalogue (listed as such).
/// </summary>
public sealed record DetectionLabel(string Name, LabelKind Kind, IReadOnlyList<string> Words, IReadOnlyList<string> Except, bool Large)
{
    public bool IsOpening => Kind is LabelKind.Door or LabelKind.Window;

    /// <summary>
    /// Detections of this label scoring lower are ignored (ADR-118): labels that OWLv2 often gives to the wrong thing
    /// need more. Zero means only the vision service's own threshold applies.
    /// </summary>
    public double MinScore { get; init; }

    /// <summary>True when <paramref name="catalogueName"/> is a candidate for this label.</summary>
    public bool Matches(string catalogueName)
    {
        ArgumentNullException.ThrowIfNull(catalogueName);
        var tokens = Tokens(catalogueName);
        return Words.Any(w => ContainsPhrase(tokens, w)) && !Except.Any(e => ContainsPhrase(tokens, e));
    }

    private static string[] Tokens(string text) => [.. LabelText.Word().Matches(text.ToLowerInvariant()).Select(m => m.Value)];

    private static bool ContainsPhrase(string[] tokens, string phrase)
    {
        var words = Tokens(phrase);
        for (var i = 0; i + words.Length <= tokens.Length; i++)
        {
            if (words.Select((w, j) => string.Equals(tokens[i + j], w, StringComparison.Ordinal)).All(m => m))
            {
                return true;
            }
        }

        return false;
    }
}

internal static partial class LabelText
{
    [System.Text.RegularExpressions.GeneratedRegex("[a-z]+", System.Text.RegularExpressions.RegexOptions.CultureInvariant)]
    public static partial System.Text.RegularExpressions.Regex Word();
}

/// <summary>
/// The labels OWLv2 is asked for (the same names, in the same order, as <c>tools/model-export/export.py</c>; the
/// model manifest records them and start-up refuses a mismatch).
/// </summary>
public static class DetectionLabels
{
    public static readonly IReadOnlyList<DetectionLabel> All =
    [
        new("bed", LabelKind.AgainstWall, ["bed"], ["bench", "pet"], true),
        new("sofa", LabelKind.AgainstWall, ["sofa"], [], true),
        new("armchair", LabelKind.FreeStanding, ["armchair", "recliner"], [], false),
        new("chair", LabelKind.FreeStanding, ["chair"], [], false),
        new("desk", LabelKind.AgainstWall, ["desk"], ["lamp"], true),
        new("table", LabelKind.FreeStanding, ["table"], ["bedside", "coffee", "lamp", "dressing"], true),
        new("coffee table", LabelKind.FreeStanding, ["coffee table"], [], false),
        new("wardrobe", LabelKind.AgainstWall, ["wardrobe", "tall cupboard"], [], true),
        new("cabinet", LabelKind.AgainstWall, ["cabinet"], ["mirror", "sink", "tv", "filing"], false),
        new("bookcase", LabelKind.AgainstWall, ["bookcase", "shelving"], [], false),
        new("television", LabelKind.AgainstWall, ["television"], [], false),
        new("monitor", LabelKind.AgainstWall, ["monitor"], [], false),
        new("laptop", LabelKind.AgainstWall, ["laptop"], [], false),
        new("refrigerator", LabelKind.AgainstWall, ["fridge"], [], true),
        new("stove", LabelKind.AgainstWall, ["stove"], [], true),
        new("microwave", LabelKind.AgainstWall, ["microwave"], [], false),
        new("kitchen counter", LabelKind.AgainstWall, ["base cabinet", "drawer cabinet"], [], false),
        new("sink", LabelKind.AgainstWall, ["sink cabinet"], [], false),
        new("toilet", LabelKind.AgainstWall, ["toilet"], [], true),
        new("bathtub", LabelKind.AgainstWall, ["bath"], ["mat"], true),
        new("shower", LabelKind.AgainstWall, ["shower"], [], true),
        new("washbasin", LabelKind.AgainstWall, ["basin", "vanity unit"], [], false),
        new("mirror", LabelKind.WallMounted, ["mirror"], ["dressing"], false),
        new("lamp", LabelKind.FreeStanding, ["lamp", "wall light"], [], false),
        new("fan", LabelKind.FreeStanding, ["floor fan"], [], false),
        new("rug", LabelKind.FreeStanding, ["rug", "doormat", "bath mat"], [], false),
        new("plant", LabelKind.FreeStanding, ["plant", "cactus", "succulent", "tree"], [], false),
        new("clothes rack", LabelKind.FreeStanding, ["coat stand", "coat rack", "clothes rail"], [], false),
        new("bin", LabelKind.FreeStanding, ["bin"], [], false),
        new("washing machine", LabelKind.AgainstWall, ["washing machine", "dryer"], [], false),

        // Phase 10 (ADR-118). Minimum scores come from the owner's photos (2026-12-11): each sits just above the wrong
        // guesses seen there (shower taps as towel rails, a door edge as a TV stand, a sofa arm as a bench).
        new("bedside table", LabelKind.AgainstWall, ["bedside table", "bedside chest"], [], false) { MinScore = 0.4 },
        new("chest of drawers", LabelKind.AgainstWall, ["chest of drawers"], [], false),
        new("dressing table", LabelKind.AgainstWall, ["dressing table"], [], false),
        new("side table", LabelKind.FreeStanding, ["side table", "hall table"], [], false) { MinScore = 0.4 },
        new("tv stand", LabelKind.AgainstWall, ["tv unit", "tv cabinet"], [], false) { MinScore = 0.5 },
        new("shelf", LabelKind.WallMounted, ["wall shelf", "corner shelf"], [], false) { MinScore = 0.45 },
        new("bench", LabelKind.FreeStanding, ["bench"], [], false) { MinScore = 0.45 },
        new("stool", LabelKind.FreeStanding, ["stool"], [], false),
        new("pouf", LabelKind.FreeStanding, ["pouf", "ottoman", "floor cushion"], [], false) { MinScore = 0.45 },
        new("dishwasher", LabelKind.AgainstWall, ["dishwasher"], [], false) { MinScore = 0.45 },
        new("oven", LabelKind.AgainstWall, ["built in oven"], [], false),
        new("kettle", LabelKind.AgainstWall, ["kettle"], [], false),
        new("toaster", LabelKind.AgainstWall, ["toaster"], [], false),
        new("coffee machine", LabelKind.AgainstWall, ["coffee machine"], [], false),
        new("wall cabinet", LabelKind.WallMounted, ["wall cabinet"], [], false),
        new("cooker hood", LabelKind.WallMounted, ["cooker hood"], [], false),
        new("curtains", LabelKind.WallMounted, ["curtains"], [], false),
        new("blinds", LabelKind.WallMounted, ["blind"], [], false),
        new("picture", LabelKind.WallMounted, ["picture"], [], false),
        new("clock", LabelKind.WallMounted, ["clock"], [], false),
        new("vase", LabelKind.FreeStanding, ["vase"], [], false),
        new("radiator", LabelKind.WallMounted, ["radiator"], [], false) { MinScore = 0.45 },
        new("air conditioner", LabelKind.WallMounted, ["air conditioner"], [], false),
        new("towel rail", LabelKind.WallMounted, ["towel rail"], [], false) { MinScore = 0.45 },
        new("laundry basket", LabelKind.FreeStanding, ["basket"], [], false),
        new("ironing board", LabelKind.FreeStanding, ["ironing board"], [], false),
        new("shoe rack", LabelKind.AgainstWall, ["shoe rack"], [], false),
        new("ceiling light", LabelKind.Ceiling, ["ceiling light", "pendant light"], [], false),
        new("ceiling fan", LabelKind.Ceiling, ["ceiling fan"], [], false),
        new("speaker", LabelKind.AgainstWall, ["speaker"], [], false),
        new("printer", LabelKind.AgainstWall, ["printer"], [], false),
        new("whiteboard", LabelKind.WallMounted, ["whiteboard"], [], false),
        new("storage box", LabelKind.FreeStanding, ["storage box"], [], false) { MinScore = 0.45 },
        new("suitcase", LabelKind.FreeStanding, [], [], false) { MinScore = 0.4 },

        // Phase 11 (ADR-124): on the owner's two rooms every wrong door that passed the shape rules scored 0.43 or less
        // (wardrobe and cabinet doors) and every real one 0.52 or more.
        new("door", LabelKind.Door, [], [], false) { MinScore = 0.48 },
        new("window", LabelKind.Window, [], [], false),
    ];

    private static readonly Dictionary<string, DetectionLabel> ByName = All.ToDictionary(l => l.Name, StringComparer.Ordinal);

    public static DetectionLabel? Find(string name) => ByName.GetValueOrDefault(name);
}
