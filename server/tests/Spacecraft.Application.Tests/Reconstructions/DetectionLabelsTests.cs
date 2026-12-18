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
        // The processor never offers Construction (ADR-131) or Outdoor (ADR-151) items to a label, so neither does this
        // list: rooms from photos are indoors, and "bed" must not become a raised bed.
        return [.. json.RootElement.GetProperty("items").EnumerateArray()
            .Where(i => i.GetProperty("category").GetString() is not ("Construction" or "Outdoor"))
            .Select(i => i.GetProperty("name").GetString()!)];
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
    [InlineData("clothes rack", new[] { "Coat stand", "Wall coat rack", "Clothes rail" })]
    [InlineData("mirror", new[] { "Mirror cabinet", "Mirror with shelf", "Full-length mirror", "Round mirror" })]
    [InlineData("fan", new[] { "Floor fan" })]
    [InlineData("side table", new[] { "Hall table", "Side table" })]
    [InlineData("bedside table", new[] { "Bedside table", "Bedside chest", "Bedside table with drawer" })]
    [InlineData("wall cabinet", new[] { "Wall cabinet", "Double wall cabinet", "Low wall cabinet" })]
    [InlineData("ceiling light", new[] { "Ceiling light", "Pendant light" })]
    [InlineData("picture", new[] { "Picture", "Large picture" })]
    [InlineData("laundry basket", new[] { "Laundry basket", "Basket" })]
    [InlineData("rug", new[] { "Rectangular rug", "Oval rug", "Rounded rug", "Square rug", "Doormat", "Runner rug", "Bath mat" })]
    public void Labels_match_whole_words_of_the_shipped_items(string label, string[] expected) =>
        Matches(label).Should().BeEquivalentTo(expected);

    [Fact]
    public void Every_furniture_label_but_the_suitcase_has_a_shipped_model()
    {
        foreach (var label in DetectionLabels.All.Where(l => !l.IsOpening))
        {
            if (label.Name == "suitcase")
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
            "bed", "sofa", "armchair", "chair", "desk", "table", "coffee table", "wardrobe", "cabinet", "bookcase", "television",
            "monitor", "laptop", "refrigerator", "stove", "microwave", "kitchen counter", "sink", "toilet", "bathtub", "shower",
            "washbasin", "mirror", "lamp", "fan", "rug", "plant", "clothes rack", "bin", "washing machine", "bedside table",
            "chest of drawers", "dressing table", "side table", "tv stand", "shelf", "bench", "stool", "pouf", "dishwasher", "oven",
            "kettle", "toaster", "coffee machine", "wall cabinet", "cooker hood", "curtains", "blinds", "picture", "clock", "vase",
            "radiator", "air conditioner", "towel rail", "laundry basket", "ironing board", "shoe rack", "ceiling light", "ceiling fan",
            "speaker", "printer", "whiteboard", "storage box", "suitcase", "door", "window");
        DetectionLabels.Find("door")!.IsOpening.Should().BeTrue();

        // The committed model manifest, which the API embeds and checks at start-up, was exported with the same list.
        using var file = File.OpenRead(Path.Combine(AppContext.BaseDirectory, "Fixtures", "model-manifest.json"));
        using var json = JsonDocument.Parse(file);
        json.RootElement.GetProperty("labels").EnumerateArray().Select(l => l.GetString()).Should().Equal(DetectionLabels.All.Select(l => l.Name));
        DetectionLabels.Find("nope").Should().BeNull();
    }

    [Fact]
    public void Labels_often_given_to_the_wrong_thing_need_a_higher_score()
    {
        // From the owner's photos (ADR-118): shower taps scored 0.30 and 0.37 as towel rails, a real towel ring 0.77.
        DetectionLabels.Find("towel rail")!.MinScore.Should().Be(0.45);
        DetectionLabels.Find("bed")!.MinScore.Should().Be(0, "most labels rely on the vision threshold alone");
        DetectionLabels.All.Should().OnlyContain(l => l.MinScore >= 0 && l.MinScore < 0.7);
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
