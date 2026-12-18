using System.Text.Json.Nodes;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Tests.Projects;

/// <summary>
/// Runs the shared house layout, outside finishes and garden cases (fixtures/house-layout/cases.json) that the planner engine
/// also runs, so the editor and the server agree on every rule and message (ADR-080).
/// </summary>
public sealed class HouseLayoutFixtureTests
{
    private static readonly Lazy<JsonObject> Cases = new(() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "house-layout-cases.json")))!.AsObject());

    public static TheoryData<string> ValidLayouts() => Names("layout", "valid");

    public static TheoryData<string> InvalidLayouts() => Names("layout", "invalid");

    public static TheoryData<string> ValidFinishes() => Names("finishes", "valid");

    public static TheoryData<string> InvalidFinishes() => Names("finishes", "invalid");

    public static TheoryData<string> ValidGardens() => Names("garden", "valid");

    public static TheoryData<string> InvalidGardens() => Names("garden", "invalid");

    [Fact]
    public void The_shared_file_has_a_meaningful_set_of_cases()
    {
        Cases.Value["layout"]!["valid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(5);
        Cases.Value["layout"]!["invalid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(45);
        Cases.Value["garden"]!["invalid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(40);
    }

    [Theory]
    [MemberData(nameof(ValidGardens))]
    public void Accepts_and_normalises_gardens(string name)
    {
        var c = Case("garden", "valid", name);

        var result = OutdoorJson.ParseGarden(c["document"]!.ToJsonString(), Catalogue);

        result.Errors.Should().BeEmpty();
        OutdoorJson.ParseGarden(result.CanonicalJson, Catalogue).Errors.Should().BeEmpty("a stored garden must load again");
        JsonNode.DeepEquals(JsonNode.Parse(result.CanonicalJson!), c["normalised"]).Should().BeTrue($"the canonical JSON was {result.CanonicalJson}");
    }

    [Theory]
    [MemberData(nameof(InvalidGardens))]
    public void Refuses_gardens_with_the_shared_message(string name)
    {
        var c = Case("garden", "invalid", name);

        var result = OutdoorJson.ParseGarden(c["document"]!.ToJsonString(), Catalogue);

        result.IsValid.Should().BeFalse();
        result.Errors[0].Should().Be(c["error"]!.GetValue<string>());
    }

    [Fact]
    public void Refuses_the_counts_too_bulky_for_the_shared_file()
    {
        var square = "[{\"x\":0,\"y\":0},{\"x\":1000,\"y\":0},{\"x\":0,\"y\":1000}]";
        var points = string.Join(',', Enumerable.Range(0, OutdoorRules.MaxHeightPoints + 1).Select(i => $"{{\"id\":\"h{i}\",\"x\":{i * 100},\"y\":0,\"heightMm\":0}}"));
        var areas = string.Join(',', Enumerable.Range(0, OutdoorRules.MaxCoverAreas + 1).Select(i => $"{{\"id\":\"a{i}\",\"cover\":\"sand\",\"outline\":{square}}}"));
        string Layout(string ground) =>
            "{\"schemaVersion\":2,\"floors\":[{\"level\":0,\"name\":\"G\",\"heightMm\":2800}],\"stairs\":[],\"roofs\":[],\"plot\":{\"outline\":[],\"ground\":" + ground + "}}";

        HouseJson.ParseLayout(Layout($"{{\"mode\":\"sloped\",\"points\":[{points}],\"cover\":\"grass\",\"areas\":[]}}")).Errors[0]
            .Should().Be("A plot has at most 400 height points.");
        HouseJson.ParseLayout(Layout($"{{\"mode\":\"sloped\",\"points\":[],\"cover\":\"grass\",\"areas\":[{areas}]}}")).Errors[0]
            .Should().Be("A plot has at most 50 ground areas.");

        var surfaces = string.Join(',', Enumerable.Range(0, OutdoorRules.MaxSurfaces + 1).Select(i => $"{{\"id\":\"s{i}\",\"material\":\"lawn\",\"outline\":{square},\"raisedMm\":0,\"edging\":false}}"));
        OutdoorJson.ParseGarden($"{{\"schemaVersion\":1,\"surfaces\":[{surfaces}],\"paths\":[],\"fences\":[],\"pools\":[],\"items\":[]}}", Catalogue).Errors[0]
            .Should().Be("A garden has at most 200 surfaces.");
    }

    [Theory]
    [InlineData("{\"schemaVersion\":1,\"surfaces\":[],\"paths\":[],\"fences\":[],\"pools\":[]}")]
    [InlineData("{\"schemaVersion\":1,\"surfaces\":[],\"paths\":[],\"fences\":[],\"pools\":[],\"items\":[],\"extra\":1}")]
    [InlineData("{\"schemaVersion\":1,\"surfaces\":[{\"id\":\"s\",\"material\":\"lawn\",\"outline\":[],\"raisedMm\":0.5,\"edging\":false}],\"paths\":[],\"fences\":[],\"pools\":[],\"items\":[]}")]
    [InlineData("not json")]
    public void Refuses_documents_that_are_not_gardens_without_echoing_them(string json)
    {
        OutdoorJson.ParseGarden(json, Catalogue).Errors.Should().Equal("The garden is not valid JSON.");
    }

    [Fact]
    public void Stores_a_version_1_layout_as_version_2_and_reads_it_back()
    {
        var result = HouseJson.ParseLayout("{\"schemaVersion\":1,\"floors\":[{\"level\":0,\"name\":\"G\",\"heightMm\":2800}],\"stairs\":[],\"roofs\":[]}");

        result.Layout!.SchemaVersion.Should().Be(OutdoorRules.LayoutSchemaVersion);
        result.CanonicalJson.Should().NotContain("plot");
        HouseJson.ReadLayout(result.CanonicalJson!).Plot.Should().BeNull();
    }

    private static CatalogueBounds? Catalogue(Guid id)
    {
        var entry = Cases.Value["garden"]!["catalogue"]!.AsArray().SingleOrDefault(c => Guid.Parse(c!["id"]!.GetValue<string>()) == id);
        return entry is null
            ? null
            : new CatalogueBounds(
                entry["widthMm"]!.GetValue<int>(),
                entry["depthMm"]!.GetValue<int>(),
                entry["heightMm"]!.GetValue<int>(),
                entry["minScale"]!.GetValue<decimal>(),
                entry["maxScale"]!.GetValue<decimal>(),
                [.. entry["variants"]!.AsArray().Select(v => v!.GetValue<string>())]);
    }

    [Theory]
    [MemberData(nameof(ValidLayouts))]
    public void Accepts_and_normalises_layouts(string name)
    {
        var c = Case("layout", "valid", name);

        var result = HouseJson.ParseLayout(c["document"]!.ToJsonString());

        result.Errors.Should().BeEmpty();
        HouseJson.ParseLayout(result.CanonicalJson).Errors.Should().BeEmpty("a stored layout must load again");
        JsonNode.DeepEquals(JsonNode.Parse(result.CanonicalJson!), c["normalised"]).Should().BeTrue($"the canonical JSON was {result.CanonicalJson}");
    }

    [Theory]
    [MemberData(nameof(InvalidLayouts))]
    public void Refuses_layouts_with_the_shared_message(string name)
    {
        var c = Case("layout", "invalid", name);

        var result = HouseJson.ParseLayout(c["document"]!.ToJsonString());

        result.IsValid.Should().BeFalse();
        result.Errors[0].Should().Be(c["error"]!.GetValue<string>());
    }

    [Theory]
    [MemberData(nameof(ValidFinishes))]
    public void Accepts_and_normalises_finishes(string name)
    {
        var c = Case("finishes", "valid", name);

        var result = HouseJson.ParseFinishes(c["document"]!.ToJsonString());

        result.Errors.Should().BeEmpty();
        JsonNode.DeepEquals(JsonNode.Parse(result.CanonicalJson!), c["normalised"]).Should().BeTrue($"the canonical JSON was {result.CanonicalJson}");
    }

    [Theory]
    [MemberData(nameof(InvalidFinishes))]
    public void Refuses_finishes_with_the_shared_message(string name)
    {
        var c = Case("finishes", "invalid", name);

        var result = HouseJson.ParseFinishes(c["document"]!.ToJsonString());

        result.IsValid.Should().BeFalse();
        result.Errors[0].Should().Be(c["error"]!.GetValue<string>());
    }

    [Theory]
    [InlineData("{\"schemaVersion\":1,\"floors\":[],\"stairs\":[],\"roofs\":[],\"extra\":1}")]
    [InlineData("{\"schemaVersion\":1.5,\"floors\":[],\"stairs\":[],\"roofs\":[]}")]
    [InlineData("{\"schemaVersion\":1,\"floors\":null,\"stairs\":[],\"roofs\":[]}")]
    [InlineData("not json")]
    public void Refuses_documents_that_are_not_layouts_without_echoing_them(string json)
    {
        var result = HouseJson.ParseLayout(json);

        result.Errors.Should().Equal("The house layout is not valid JSON.");
    }

    [Fact]
    public void Refuses_a_layout_over_the_size_limit()
    {
        var json = "{\"schemaVersion\":1,\"floors\":[{\"level\":0,\"name\":\"" + new string('x', HouseRules.MaxLayoutJsonBytes) + "\",\"heightMm\":2600}],\"stairs\":[],\"roofs\":[]}";

        HouseJson.ParseLayout(json).Errors.Should().Equal($"The house layout is larger than {HouseRules.MaxLayoutJsonBytes / 1024} KB.");
    }

    private static TheoryData<string> Names(string kind, string group)
    {
        var data = new TheoryData<string>();
        foreach (var c in Cases.Value[kind]![group]!.AsArray())
        {
            data.Add(c!["name"]!.GetValue<string>());
        }

        return data;
    }

    private static JsonObject Case(string kind, string group, string name) =>
        Cases.Value[kind]![group]!.AsArray().Single(c => c!["name"]!.GetValue<string>() == name)!.AsObject();
}
