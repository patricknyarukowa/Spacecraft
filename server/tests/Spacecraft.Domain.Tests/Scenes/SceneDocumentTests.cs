using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Tests.Scenes;

public sealed class SceneDocumentTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 3, 9, 0, 0, TimeSpan.Zero);
    private static readonly Guid Lamp = new("0193a4f0-0000-7000-8000-00000000c002");
    private static readonly CatalogueBounds LampBounds = new(400, 400, 1600, 0.75m, 1.5m, []);

    private static CatalogueBounds? Lookup(Guid id) => id == Lamp ? LampBounds : null;

    private static SceneItem LampAt(int index) =>
        new($"i{index}", Lamp, null, new ScenePosition(0, 0, 0), 0, new SceneDimensions(400, 400, 1600), false);

    [Fact]
    public void A_design_holds_up_to_200_items()
    {
        var scene = SceneLimits.Empty() with { Items = [.. Enumerable.Range(0, SceneLimits.MaxItems).Select(LampAt)] };

        SceneDocumentJson.Validate(scene, Lookup).IsValid.Should().BeTrue();
        SceneDocumentJson.Validate(scene with { Items = [.. scene.Items, LampAt(SceneLimits.MaxItems)] }, Lookup)
            .Errors.Should().Equal("A design can have at most 200 items.");
    }

    [Fact]
    public void The_empty_scene_is_the_designs_migration_backfill_upgraded_to_version_2()
    {
        // The literal in the 20261203102104_Designs migration (version 1); reading it upgrades it (ADR-119).
        const string Backfill = """{"schemaVersion":1,"finishes":{"wallDefault":{"kind":"photo","colour":"#F2EEE8","sheen":"matte"},"walls":{},"floor":{"materialId":"oak","rotationDeg":0},"ceiling":{"colour":"#FFFFFF"}},"items":[],"lighting":{"mode":"day"}}""";
        SceneDocumentJson.Serialize(SceneLimits.Empty()).Should().Be(Backfill.Replace("\"schemaVersion\":1", "\"schemaVersion\":2", StringComparison.Ordinal));
        SceneDocumentJson.Read(Backfill).Should().BeEquivalentTo(SceneLimits.Empty());
    }

    [Fact]
    public void A_stored_version_1_scene_is_read_as_version_2_and_labels_are_left_out_when_absent()
    {
        var item = new SceneItem("i1", Guid.NewGuid(), null, new ScenePosition(1000, 1000, 0), 0, new SceneDimensions(500, 500, 500), false);
        var v1 = SceneDocumentJson.Serialize(SceneLimits.Empty() with { SchemaVersion = 1, Items = [item] });
        v1.Should().NotContain("label");

        var read = SceneDocumentJson.Read(v1)!;
        read.SchemaVersion.Should().Be(2);
        read.Items.Single().Label.Should().BeNull();
        SceneDocumentJson.Serialize(read with { Items = [item with { Label = "Fan" }] }).Should().Contain("\"label\":\"Fan\"");
    }

    [Fact]
    public void The_empty_scene_is_valid()
    {
        SceneDocumentJson.Validate(SceneLimits.Empty(), Lookup).IsValid.Should().BeTrue();
    }

    [Fact]
    public void A_missing_document_or_bad_json_gets_a_fixed_message()
    {
        SceneDocumentJson.Validate(null, Lookup).Errors.Should().Equal("A scene document is required.");
        SceneDocumentJson.Parse("  ", Lookup).Errors.Should().Equal("A scene document is required.");
        SceneDocumentJson.Parse("""{"schemaVersion":1,"secret":"<script>"}""", Lookup).Errors
            .Should().Equal("The scene document is not valid SceneDocument JSON.");
        SceneDocumentJson.Parse(new string(' ', SceneLimits.MaxJsonBytes) + "{}", Lookup).Errors
            .Should().Equal("The scene document is larger than 256 KB.");
    }

    [Fact]
    public void A_null_part_of_a_bound_model_is_refused_rather_than_crashing()
    {
        var scene = SceneLimits.Empty() with { Finishes = null!, Lighting = null! };

        SceneDocumentJson.Validate(scene, Lookup).Errors.Should().Equal("finishes is required.", "lighting.mode must be day or evening.");
    }

    [Fact]
    public void A_room_gets_a_current_state_design_with_the_empty_scene()
    {
        var project = Project.Create(Guid.NewGuid(), "Flat", ProjectType.House, null, Now);
        var room = Room.Create(project, "Lounge", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, Now);

        var design = Design.CreateCurrentState(room, Now);

        design.RoomId.Should().Be(room.Id);
        design.OwnerId.Should().Be(project.OwnerId);
        design.IsCurrentState.Should().BeTrue();
        design.Name.Should().Be("Current state");
        design.Scene().Should().BeEquivalentTo(SceneLimits.Empty());
        design.SceneSchemaVersion.Should().Be(2);
    }

    [Fact]
    public void Only_a_validated_scene_replaces_the_stored_one()
    {
        var project = Project.Create(Guid.NewGuid(), "Flat", ProjectType.House, null, Now);
        var design = Design.CreateCurrentState(Room.Create(project, "Lounge", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, Now), Now);

        FluentActions.Invoking(() => design.ReplaceScene(SceneDocumentResult.Invalid("bad"), Now)).Should().Throw<ArgumentException>();

        var later = Now.AddMinutes(5);
        design.ReplaceScene(SceneDocumentJson.Validate(SceneLimits.Empty() with { Items = [LampAt(1)] }, Lookup), later);
        design.Scene().Items.Should().ContainSingle();
        design.UpdatedAt.Should().Be(later);
    }

    [Fact]
    public void Recent_colours_are_upper_cased_deduplicated_and_capped()
    {
        var colours = new[] { "#7a8f7b", "#7A8F7B", "#ffffff" }.Concat(Enumerable.Range(0, 20).Select(i => $"#0000{i:00}"));

        var normalised = RecentColours.Normalise(colours);

        normalised.Should().HaveCount(ProjectRules.MaxRecentColours);
        normalised.Take(2).Should().Equal("#7A8F7B", "#FFFFFF");
        RecentColours.Read(RecentColours.Serialize(colours)).Should().Equal(normalised);
        RecentColours.Read("not json").Should().BeEmpty();
    }
}
