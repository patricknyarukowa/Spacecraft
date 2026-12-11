using System.Text.Json;
using Spacecraft.Application.Reconstructions;

namespace Spacecraft.Application.Tests.Reconstructions;

/// <summary>The label word lists against the catalogue we ship (assets/catalogue/manifest.json), so a rename is caught.</summary>
public sealed class DetectionLabelsTests
{
    private static readonly IReadOnlyList<string> SeedNames = LoadSeedNames();

    private static IReadOnlyList<string> LoadSeedNames()
    {
        using var file = File.OpenRead(Path.Combine(AppContext.BaseDirectory, "Fixtures", "catalogue-manifest.json"));
        using var json = JsonDocument.Parse(file);
        return [.. json.RootElement.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("name").GetString()!)];
    }

    private static IEnumerable<string> Matches(string label) => SeedNames.Where(DetectionLabels.Find(label)!.Matches);

    [Theory]
    [InlineData("bed", new[] { "Double bed", "Single bed", "Bunk bed" })]
    [InlineData("table", new[] { "Hall table", "Console table", "Dining table", "Round table", "Glass dining table", "Trestle table", "Side table" })]
    [InlineData("chair", new[] { "Dining chair", "Cushioned dining chair", "Office chair", "Arched dining chair", "Modern dining chair", "Cantilever chair" })]
    [InlineData("armchair", new[] { "Armchair", "Recliner", "Modern armchair" })]
    [InlineData("cabinet", new[] { "Base cabinet", "Drawer cabinet", "Wall cabinet", "Double wall cabinet", "Corner base cabinet", "Rounded end cabinet", "Low wall cabinet" })]
    [InlineData("kitchen counter", new[] { "Base cabinet", "Drawer cabinet", "Corner base cabinet" })]
    [InlineData("washbasin", new[] { "Pedestal basin", "Square basin", "Vanity unit", "Wall-hung basin" })]
    [InlineData("bathtub", new[] { "Bath" })]
    [InlineData("refrigerator", new[] { "Double-door fridge", "Fridge freezer", "Integrated fridge", "Under-counter fridge" })]
    [InlineData("clothes rack", new[] { "Coat stand" })]
    [InlineData("rug", new[] { "Rectangular rug", "Oval rug", "Rounded rug", "Square rug", "Doormat", "Runner rug" })]
    public void Labels_match_whole_words_of_the_shipped_items(string label, string[] expected) =>
        Matches(label).Should().BeEquivalentTo(expected);

    [Fact]
    public void Every_furniture_label_but_the_fan_has_a_shipped_model()
    {
        foreach (var label in DetectionLabels.All.Where(l => !l.IsOpening))
        {
            if (label.Name == "fan")
            {
                Matches(label.Name).Should().BeEmpty();
            }
            else
            {
                Matches(label.Name).Should().NotBeEmpty($"'{label.Name}' should map to a catalogue item");
            }
        }
    }

    [Fact]
    public void The_labels_are_the_ones_the_model_was_exported_with()
    {
        // tools/model-export/export.py QUERIES, in order; the server refuses a manifest that differs.
        DetectionLabels.All.Select(l => l.Name).Should().Equal(
            "bed", "sofa", "armchair", "chair", "desk", "table", "coffee table", "wardrobe", "cabinet", "bookcase", "television", "monitor",
            "laptop", "refrigerator", "stove", "microwave", "kitchen counter", "sink", "toilet", "bathtub", "shower", "washbasin", "mirror",
            "lamp", "fan", "rug", "plant", "clothes rack", "bin", "washing machine", "door", "window");
        DetectionLabels.Find("door")!.IsOpening.Should().BeTrue();
        DetectionLabels.Find("nope").Should().BeNull();
    }

    [Fact]
    public void Matching_ignores_case_and_punctuation()
    {
        var bed = DetectionLabels.Find("bed")!;
        bed.Matches("KING-SIZE BED").Should().BeTrue();
        bed.Matches("Bedside lamp").Should().BeFalse();
        bed.Matches("Sofa bed (grey)").Should().BeTrue();
    }
}
