using System.Text.Json.Nodes;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Tests.Scenes;

/// <summary>
/// Runs the shared SceneDocument cases (fixtures/scene-document/cases.json) that the planner engine's TypeScript
/// validator also runs, so the client and server agree on every rule and message (ADR-080).
/// </summary>
public sealed class SceneDocumentFixtureTests
{
    private static readonly Lazy<JsonObject> Cases = new(() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "scene-document-cases.json")))!.AsObject());

    private static readonly Lazy<Dictionary<Guid, CatalogueBounds>> Catalogue = new(() =>
        Cases.Value["catalogue"]!.AsArray().ToDictionary(
            c => Guid.Parse(c!["id"]!.GetValue<string>()),
            c => new CatalogueBounds(
                c!["widthMm"]!.GetValue<int>(),
                c["depthMm"]!.GetValue<int>(),
                c["heightMm"]!.GetValue<int>(),
                c["minScale"]!.GetValue<decimal>(),
                c["maxScale"]!.GetValue<decimal>(),
                [.. c["variants"]!.AsArray().Select(v => v!.GetValue<string>())])));

    public static TheoryData<string> ValidNames() => Names("valid");

    public static TheoryData<string> InvalidNames() => Names("invalid");

    [Fact]
    public void The_shared_file_has_a_meaningful_set_of_cases()
    {
        Cases.Value["valid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(5);
        Cases.Value["invalid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(25);
    }

    [Fact]
    public void The_floor_materials_match_the_shared_list()
    {
        var shared = Cases.Value["floorMaterials"]!.AsArray().Select(m => m!.GetValue<string>());

        SceneLimits.FloorMaterials.Should().Equal(shared);
    }

    [Theory]
    [MemberData(nameof(ValidNames))]
    public void Accepts_and_normalises(string name)
    {
        var c = Case("valid", name);

        var result = SceneDocumentJson.Parse(c["document"]!.ToJsonString(), Lookup);

        result.Errors.Should().BeEmpty();
        SceneDocumentJson.Parse(result.CanonicalJson, Lookup).Errors.Should().BeEmpty("a stored scene must load again");
        JsonNode.DeepEquals(JsonNode.Parse(result.CanonicalJson!), c["normalised"]).Should()
            .BeTrue($"the canonical JSON was {result.CanonicalJson}");
    }

    [Theory]
    [MemberData(nameof(InvalidNames))]
    public void Refuses_with_the_shared_message(string name)
    {
        var c = Case("invalid", name);

        var result = SceneDocumentJson.Parse(c["document"]!.ToJsonString(), Lookup);

        result.IsValid.Should().BeFalse();
        result.Errors[0].Should().Be(c["error"]!.GetValue<string>());
    }

    private static CatalogueBounds? Lookup(Guid id) => Catalogue.Value.GetValueOrDefault(id);

    private static TheoryData<string> Names(string group)
    {
        var data = new TheoryData<string>();
        foreach (var c in Cases.Value[group]!.AsArray())
        {
            data.Add(c!["name"]!.GetValue<string>());
        }

        return data;
    }

    private static JsonObject Case(string group, string name) =>
        Cases.Value[group]!.AsArray().Single(c => c!["name"]!.GetValue<string>() == name)!.AsObject();
}
