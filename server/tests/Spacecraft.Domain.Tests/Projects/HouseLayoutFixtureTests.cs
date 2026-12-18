using System.Text.Json.Nodes;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Domain.Tests.Projects;

/// <summary>
/// Runs the shared house layout and outside finishes cases (fixtures/house-layout/cases.json) that the planner engine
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

    [Fact]
    public void The_shared_file_has_a_meaningful_set_of_cases()
    {
        Cases.Value["layout"]!["valid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(5);
        Cases.Value["layout"]!["invalid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(30);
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
