namespace Spacecraft.Application.Reconstructions;

public enum LabelKind
{
    /// <summary>Stands with its back to a wall (wardrobe, bed, fridge).</summary>
    AgainstWall = 1,

    /// <summary>Stands in the room (table, chair, rug); moved off the wall by how low it sits in the photo.</summary>
    FreeStanding = 2,

    Door = 3,
    Window = 4,
}

/// <summary>
/// A detection label and the catalogue items it maps to (ADR-111). <see cref="Words"/> are whole-word phrases matched
/// against catalogue item names (so "bed" matches "Double bed" but not "Bedside table"); <see cref="Except"/> removes
/// names containing any of its phrases. An empty <see cref="Words"/> means nothing in the catalogue (listed as such).
/// </summary>
public sealed record DetectionLabel(string Name, LabelKind Kind, IReadOnlyList<string> Words, IReadOnlyList<string> Except, bool Large)
{
    public bool IsOpening => Kind is LabelKind.Door or LabelKind.Window;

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
        new("wardrobe", LabelKind.AgainstWall, ["wardrobe"], [], true),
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
        new("mirror", LabelKind.AgainstWall, ["mirror"], [], false),
        new("lamp", LabelKind.FreeStanding, ["lamp"], [], false),
        new("fan", LabelKind.FreeStanding, [], [], false),
        new("rug", LabelKind.FreeStanding, ["rug", "doormat"], [], false),
        new("plant", LabelKind.FreeStanding, ["plant", "cactus"], [], false),
        new("clothes rack", LabelKind.FreeStanding, ["coat stand"], [], false),
        new("bin", LabelKind.FreeStanding, ["bin"], [], false),
        new("washing machine", LabelKind.AgainstWall, ["washing machine", "dryer"], [], false),
        new("door", LabelKind.Door, [], [], false),
        new("window", LabelKind.Window, [], [], false),
    ];

    private static readonly Dictionary<string, DetectionLabel> ByName = All.ToDictionary(l => l.Name, StringComparer.Ordinal);

    public static DetectionLabel? Find(string name) => ByName.GetValueOrDefault(name);
}
