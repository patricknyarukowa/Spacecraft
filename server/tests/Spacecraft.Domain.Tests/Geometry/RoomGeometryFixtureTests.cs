using System.Text.Json.Nodes;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Tests.Geometry;

/// <summary>
/// Runs the shared RoomGeometry cases (fixtures/room-geometry/cases.json) that the planner engine's TypeScript
/// validator also runs, so the client and server agree on every rule and message (ADR-018).
/// </summary>
public sealed class RoomGeometryFixtureTests
{
    private static readonly Lazy<JsonObject> Cases = new(() =>
        JsonNode.Parse(File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", "room-geometry-cases.json")))!.AsObject());

    public static TheoryData<string> ValidNames() => Names("valid");

    public static TheoryData<string> InvalidNames() => Names("invalid");

    [Fact]
    public void The_shared_file_has_a_meaningful_set_of_cases()
    {
        Cases.Value["valid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(5);
        Cases.Value["invalid"]!.AsArray().Count.Should().BeGreaterThanOrEqualTo(25);
    }

    [Theory]
    [MemberData(nameof(ValidNames))]
    public void Accepts_and_normalises(string name)
    {
        var c = Case("valid", name);

        var result = RoomGeometryJson.Parse(c["geometry"]!.ToJsonString());

        result.Errors.Should().BeEmpty();
        RoomGeometryJson.Parse(result.CanonicalJson).Errors.Should().BeEmpty("stored geometry must load again");
        JsonNode.DeepEquals(JsonNode.Parse(result.CanonicalJson!), c["normalised"]).Should()
            .BeTrue($"the canonical JSON was {result.CanonicalJson}");
    }

    [Theory]
    [MemberData(nameof(InvalidNames))]
    public void Refuses_with_the_shared_message(string name)
    {
        var c = Case("invalid", name);

        var result = RoomGeometryJson.Parse(c["geometry"]!.ToJsonString());

        result.IsValid.Should().BeFalse();
        result.Errors[0].Should().Be(c["error"]!.GetValue<string>());
    }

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
