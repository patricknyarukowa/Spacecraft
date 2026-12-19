using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Domain.Tests.Projects;

/// <summary>The scale and draft rules of a floor plan (PLAN 19.4; ADR-138). They mirror the engine's <c>draftProblems</c>.</summary>
public sealed class FloorPlanTests
{
    private static readonly DraftPoint[] Square = [new(10, 10), new(110, 10), new(110, 110), new(10, 110)];

    [Fact]
    public void A_scale_is_a_long_enough_line_on_the_image_with_a_sensible_length()
    {
        var scale = new FloorPlanScale(100, 100, 400, 500, 5000);
        scale.Problem(800, 600).Should().BeNull();
        scale.LinePixels.Should().Be(500);
        scale.MillimetresPerPixel.Should().Be(10);

        new FloorPlanScale(0, 0, 800, 600, 1000).Problem(800, 600).Should().BeNull("the image's far corner is on the image");
        new FloorPlanScale(0, 0, 801, 0, 1000).Problem(800, 600).Should().Contain("on the plan");
        new FloorPlanScale(-1, 0, 100, 0, 1000).Problem(800, 600).Should().Contain("on the plan");
        new FloorPlanScale(double.NaN, 0, 100, 0, 1000).Problem(800, 600).Should().Contain("on the plan");
        new FloorPlanScale(0, 0, double.PositiveInfinity, 0, 1000).Problem(800, 600).Should().Contain("on the plan");
        new FloorPlanScale(0, 0, 19.9, 0, 1000).Problem(800, 600).Should().Contain("longer");
        new FloorPlanScale(0, 0, 20, 0, 1000).Problem(800, 600).Should().BeNull();
        new FloorPlanScale(0, 0, 100, 0, FloorPlanRules.MinScaleLengthMm - 1).Problem(800, 600).Should().Contain("between");
        new FloorPlanScale(0, 0, 100, 0, FloorPlanRules.MaxScaleLengthMm + 1).Problem(800, 600).Should().Contain("between");
    }

    [Fact]
    public void A_draft_needs_known_version_unique_safe_ids_and_names_and_points_on_the_image()
    {
        Draft(Room("r1", "Kitchen", Square)).Problems(800, 600).Should().BeEmpty();
        FloorPlanDraft.Empty().Problems(1, 1).Should().BeEmpty();

        new FloorPlanDraft(2, []).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("version");
        Draft(Room("r1", "A", Square), Room("r1", "B", Square)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("bad id");
        Draft(Room("r 1", "A", Square)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("bad id");
        Draft(Room(new string('r', 17), "A", Square)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("bad id");
        Draft(Room("r1", " ", Square)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("name");
        Draft(Room("r1", "Hall‮gnp", Square)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("name");
        Draft(Room("r1", new string('a', RoomRules.NameMaxLength + 1), Square)).Problems(800, 600).Should().ContainSingle();
        Draft(Room("r1", "A", [new(0, 0), new(800, 600)])).Problems(800, 600).Should().BeEmpty("the image's edges are on the image");
        Draft(Room("r1", "A", [new(0, 0), new(800.5, 0)])).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("outside the image");
        Draft(Room("r1", "A", [new(double.NaN, 0)])).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("outside the image");
        Draft(Room("r1", "A", [null!])).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("outside the image");
        Draft([null!]).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("empty");

        // Lists left out of a request body arrive as null; they are problems, not a failure when the draft is stored.
        new FloorPlanDraft(1, null!).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("room list");
        Draft(new TracedRoomDraft("r1", "A", null!, [])).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("corner or opening list");
        Draft(new TracedRoomDraft("r1", "A", Square, null!)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("corner or opening list");
    }

    [Fact]
    public void Openings_sit_on_one_of_the_rooms_walls_as_a_known_type_between_its_ends()
    {
        Draft(Room("r1", "A", Square, new DraftOpening(3, "window", 0, 1))).Problems(800, 600).Should().BeEmpty();

        Draft(Room("r1", "A", Square, new DraftOpening(4, "door", 0, 0.5))).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("door or window");
        Draft(Room("r1", "A", Square, new DraftOpening(-1, "door", 0, 0.5))).Problems(800, 600).Should().ContainSingle();
        Draft(Room("r1", "A", Square, new DraftOpening(0, "hatch", 0, 0.5))).Problems(800, 600).Should().ContainSingle();
        Draft(Room("r1", "A", Square, new DraftOpening(0, "door", 0.5, 0.5))).Problems(800, 600).Should().ContainSingle();
        Draft(Room("r1", "A", Square, new DraftOpening(0, "door", 0.2, 1.01))).Problems(800, 600).Should().ContainSingle();
        Draft(Room("r1", "A", Square, new DraftOpening(0, "door", double.NaN, 0.5))).Problems(800, 600).Should().ContainSingle();
    }

    [Fact]
    public void A_draft_is_bounded_in_rooms_corners_openings_and_bytes()
    {
        Draft([.. Enumerable.Range(0, FloorPlanDraft.MaxRooms).Select(i => Room($"r{i}", "Room", Square))]).Problems(800, 600).Should().BeEmpty();
        Draft([.. Enumerable.Range(0, FloorPlanDraft.MaxRooms + 1).Select(i => Room($"r{i}", "Room", Square))]).Problems(800, 600).Should().Contain(p => p.Contains("at most"));

        var tooManyCorners = Enumerable.Range(0, RoomGeometryLimits.MaxCorners + 1).Select(i => new DraftPoint(i, i)).ToArray();
        Draft(Room("r1", "A", tooManyCorners)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("corners");
        var tooManyOpenings = Enumerable.Range(0, FloorPlanDraft.MaxOpeningsPerRoom + 1).Select(_ => new DraftOpening(0, "door", 0, 0.1)).ToArray();
        Draft(Room("r1", "A", Square, tooManyOpenings)).Problems(800, 600).Should().ContainSingle().Which.Should().Contain("too many");

        // Each room within its limits, but all of them at once over 64 KB.
        var detailed = Enumerable.Range(0, RoomGeometryLimits.MaxCorners).Select(i => new DraftPoint(123.456789 + i, 234.567891 + i)).ToArray();
        var huge = Draft([.. Enumerable.Range(0, FloorPlanDraft.MaxRooms).Select(i => Room($"r{i}", new string('n', RoomRules.NameMaxLength), detailed))]);
        huge.Problems(6000, 6000).Should().ContainSingle().Which.Should().Contain("too large");
    }

    [Fact]
    public void Drafts_round_trip_and_stored_drafts_are_read_strictly()
    {
        var draft = Draft(Room("r1", "Kitchen", Square, new DraftOpening(0, "door", 0.25, 0.5)));

        FloorPlanDraft.Parse(FloorPlanDraft.Serialize(draft)).Should().BeEquivalentTo(draft);
        FloorPlanDraft.EmptyJson.Should().Be("""{"schemaVersion":1,"rooms":[]}""");

        // The server writes the draft itself, so anything else in the column means it was changed outside the app.
        var parseExtra = () => FloorPlanDraft.Parse("""{"schemaVersion":1,"rooms":[],"extra":1}""");
        parseExtra.Should().Throw<System.Text.Json.JsonException>();
        var parseQuoted = () => FloorPlanDraft.Parse("""{"schemaVersion":"1","rooms":[]}""");
        parseQuoted.Should().Throw<System.Text.Json.JsonException>();
    }

    [Fact]
    public void A_suggested_room_keeps_its_flag_and_older_drafts_store_unchanged()
    {
        var suggested = Room("s1", "Room 1", Square) with { Suggested = true };
        var kept = Room("r1", "Kitchen", Square);

        var json = FloorPlanDraft.Serialize(Draft(suggested, kept));

        json.Should().Contain("\"suggested\":true").And.NotContain("\"suggested\":false");
        FloorPlanDraft.Parse(json).Rooms.Select(r => r.Suggested).Should().Equal(true, false);
        FloorPlanDraft.Parse("""{"schemaVersion":1,"rooms":[{"id":"r1","name":"Hall","points":[],"openings":[]}]}""").Rooms[0].Suggested.Should().BeFalse();
        var quoted = () => FloorPlanDraft.Parse("""{"schemaVersion":1,"rooms":[{"id":"r1","name":"Hall","points":[],"openings":[],"suggested":"yes"}]}""");
        quoted.Should().Throw<System.Text.Json.JsonException>();
    }

    private static FloorPlanDraft Draft(params TracedRoomDraft[] rooms) => new(FloorPlanDraft.CurrentSchemaVersion, rooms);

    private static TracedRoomDraft Room(string id, string name, DraftPoint[] points, params DraftOpening[] openings) => new(id, name, points, openings);
}
