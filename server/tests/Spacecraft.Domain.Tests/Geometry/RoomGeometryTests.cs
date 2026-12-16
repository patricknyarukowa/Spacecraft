using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Tests.Geometry;

public sealed class RoomGeometryTests
{
    private static RoomGeometry Rect(params GeometryOpening[] openings) => RoomShapes.Rectangle(4000, 3000, openings: openings);

    private static IReadOnlyList<string> Errors(RoomGeometry g) => RoomGeometryValidator.Validate(g);

    [Fact]
    public void Built_in_shapes_are_valid()
    {
        RoomGeometryJson.Validate(Rect()).IsValid.Should().BeTrue();
        RoomGeometryJson.Validate(RoomShapes.LShape(5000, 4000, 2000, 1500)).IsValid.Should().BeTrue();
        RoomGeometryJson.Validate(Rect(RoomShapes.Door("d1", "w1", 300), RoomShapes.Window("n1", "w3", 1000))).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Clockwise_input_is_normalised_to_counter_clockwise_with_openings_and_hinges_mirrored()
    {
        // Same 4 x 3 m room, corners listed clockwise; a door 300 mm from the start of wall w1 (c1 -> c2, 4 m long).
        var corners = new List<GeometryCorner> { new("c1", 0, 0), new("c2", 0, 3000), new("c3", 4000, 3000), new("c4", 4000, 0) };
        var walls = new List<GeometryWall> { new("w1", "c1", "c2", 100), new("w2", "c2", "c3", 100), new("w3", "c3", "c4", 100), new("w4", "c4", "c1", 100) };
        var door = RoomShapes.Door("d1", "w1", 300, widthMm: 800, hinge: "left");
        var geometry = new RoomGeometry(1, new GeometrySource("manual", 1), 2500, corners, walls, [door]);

        var result = RoomGeometryJson.Validate(geometry);

        result.IsValid.Should().BeTrue(string.Join("; ", result.Errors));
        var normalised = result.Geometry!;
        SignedArea(normalised).Should().BePositive();
        var wall = normalised.Walls.Single(w => w.Id == "w1");
        (wall.From, wall.To).Should().Be(("c2", "c1"));
        var moved = normalised.Openings.Single();
        moved.OffsetMm.Should().Be(3000 - 300 - 800); // w1 is 3 m long: measured from the other end now
        moved.Door!.Hinge.Should().Be("right");

        // The normalised document is what gets stored, so it must pass validation itself (a Phase 5 regression).
        normalised.Corners.Select(c => c.Id).Should().Equal("c1", "c4", "c3", "c2");
        RoomGeometryValidator.Validate(normalised).Should().BeEmpty();
        RoomGeometryJson.Parse(result.CanonicalJson).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Already_counter_clockwise_input_is_unchanged()
    {
        var geometry = Rect(RoomShapes.Door("d1", "w1", 300));
        var normalised = RoomGeometryValidator.NormaliseCounterClockwise(geometry);

        SignedArea(geometry).Should().BePositive();
        normalised.Should().BeEquivalentTo(geometry);
    }

    [Theory]
    [InlineData(1799)]
    [InlineData(6001)]
    public void Ceiling_height_is_bounded(int ceiling) =>
        Errors(RoomShapes.Rectangle(4000, 3000, ceiling)).Should().ContainMatch("ceilingHeightMm*");

    [Fact]
    public void Self_intersecting_bow_tie_is_rejected()
    {
        var corners = new List<GeometryCorner> { new("c1", 0, 0), new("c2", 4000, 3000), new("c3", 4000, 0), new("c4", 0, 3000) };
        var walls = corners.Select((c, i) => new GeometryWall($"w{i + 1}", c.Id, corners[(i + 1) % 4].Id, 100)).ToList();

        Errors(new RoomGeometry(1, new GeometrySource("manual", 1), 2500, corners, walls, [])).Should().Contain(e => e.Contains("cross or touch"));
    }

    [Fact]
    public void Walls_must_close_the_polygon_in_order()
    {
        var geometry = Rect();
        var broken = geometry with { Walls = [.. geometry.Walls.Take(3), new GeometryWall("w4", "c4", "c2", 100)] };

        Errors(broken).Should().Contain(e => e.Contains("must run from corner"));
    }

    [Fact]
    public void Too_short_walls_and_duplicate_or_malformed_ids_are_rejected()
    {
        Errors(RoomShapes.Rectangle(50, 3000)).Should().Contain(e => e.Contains("shorter than"));

        var geometry = Rect();
        Errors(geometry with { Corners = [geometry.Corners[0] with { Id = "w1" }, .. geometry.Corners.Skip(1)] })
            .Should().Contain(e => e.Contains("more than once"));
        Errors(geometry with { Openings = [RoomShapes.Window("<script>", "w1", 100)] })
            .Should().Contain(e => e.Contains("lowercase letters or digits"));
    }

    [Fact]
    public void Coordinates_far_from_the_origin_are_rejected() =>
        Errors(RoomShapes.Rectangle(200_000, 3000)).Should().Contain(e => e.Contains("from the origin"));

    [Fact]
    public void Openings_must_fit_their_wall_and_not_overlap()
    {
        Errors(Rect(RoomShapes.Window("n1", "w1", 3500))).Should().Contain(e => e.Contains("does not fit"));
        Errors(Rect(RoomShapes.Window("n1", "w9", 100))).Should().Contain(e => e.Contains("does not exist"));
        Errors(Rect(RoomShapes.Window("n1", "w1", 100), RoomShapes.Window("n2", "w1", 500))).Should().Contain(e => e.Contains("overlap"));
        Errors(Rect(RoomShapes.Window("n1", "w1", 100, heightMm: 2000, sillMm: 900))).Should().Contain(e => e.Contains("above the ceiling"));
    }

    [Fact]
    public void Doors_need_hinge_swing_and_floor_level_and_windows_cannot_have_door_properties()
    {
        Errors(Rect(new GeometryOpening("d1", "w1", "door", 100, 800, 2000, 0))).Should().Contain(e => e.Contains("needs a hinge"));
        Errors(Rect(RoomShapes.Door("d1", "w1", 100) with { SillMm = 100 })).Should().Contain(e => e.Contains("floor level"));
        Errors(Rect(RoomShapes.Window("n1", "w1", 100) with { Door = new DoorProperties("left", "in") })).Should().Contain(e => e.Contains("cannot have door"));
        Errors(Rect(new GeometryOpening("x1", "w1", "skylight", 100, 800, 800, 900))).Should().Contain(e => e.Contains("a door, a window or a passage"));
    }

    [Fact]
    public void Unknown_provider_and_schema_version_are_rejected()
    {
        var geometry = Rect();

        Errors(geometry with { SchemaVersion = 2 }).Should().ContainMatch("schemaVersion*");
        Errors(geometry with { Source = new GeometrySource("depth", 1) }).Should().ContainMatch("source.provider*");
    }

    [Fact]
    public void Parse_round_trips_canonical_json()
    {
        var first = RoomGeometryJson.Validate(Rect(RoomShapes.Door("d1", "w1", 300)));
        var second = RoomGeometryJson.Parse(first.CanonicalJson);

        second.IsValid.Should().BeTrue();
        second.CanonicalJson.Should().Be(first.CanonicalJson);
    }

    [Theory]
    [InlineData("")]
    [InlineData("null")]
    [InlineData("{")]
    [InlineData("[]")]
    public void Parse_rejects_empty_and_malformed_documents(string json) =>
        RoomGeometryJson.Parse(json).IsValid.Should().BeFalse();

    [Fact]
    public void Parse_rejects_unknown_members_string_numbers_and_comments_with_a_fixed_message()
    {
        var json = RoomGeometryJson.Validate(Rect()).CanonicalJson!;

        foreach (var bad in new[]
        {
            json.Replace("{\"schemaVersion\"", "{\"evil\":1,\"schemaVersion\"", StringComparison.Ordinal),
            json.Replace("\"ceilingHeightMm\":2500", "\"ceilingHeightMm\":\"2500\"", StringComparison.Ordinal),
            "/* hi */" + json,
        })
        {
            var result = RoomGeometryJson.Parse(bad);
            result.IsValid.Should().BeFalse();
            result.Errors.Should().ContainSingle().Which.Should().Be("The geometry document is not valid RoomGeometry JSON.");
        }
    }

    [Fact]
    public void Interior_walls_round_trip_and_stay_out_of_older_documents()
    {
        var plain = RoomGeometryJson.Validate(Rect()).CanonicalJson!;
        plain.Should().NotContain("interiorWalls"); // a room without them serialises as before (ADR-130)

        var withWall = Rect() with { InteriorWalls = [new GeometryInteriorWall("i1", new GeometryPoint(2000, 0), new GeometryPoint(2000, 1500), 100)] };
        var first = RoomGeometryJson.Validate(withWall);
        first.IsValid.Should().BeTrue(string.Join("; ", first.Errors));
        first.CanonicalJson.Should().Contain("\"interiorWalls\":[{\"id\":\"i1\",\"from\":{\"x\":2000,\"y\":0}");

        var second = RoomGeometryJson.Parse(first.CanonicalJson);
        second.IsValid.Should().BeTrue();
        second.CanonicalJson.Should().Be(first.CanonicalJson);
    }

    [Fact]
    public void Clockwise_input_keeps_its_interior_walls()
    {
        var corners = new List<GeometryCorner> { new("c1", 0, 0), new("c2", 0, 3000), new("c3", 4000, 3000), new("c4", 4000, 0) };
        var walls = new List<GeometryWall> { new("w1", "c1", "c2", 100), new("w2", "c2", "c3", 100), new("w3", "c3", "c4", 100), new("w4", "c4", "c1", 100) };
        var inner = new GeometryInteriorWall("i1", new GeometryPoint(1000, 500), new GeometryPoint(1000, 2500), 75);
        var geometry = new RoomGeometry(1, new GeometrySource("manual", 1), 2500, corners, walls, [], [inner]);

        RoomGeometryJson.Validate(geometry).Geometry!.InteriorWalls.Should().Equal(inner);
    }

    [Fact]
    public void Parse_rejects_unknown_members_and_missing_ends_inside_interior_walls()
    {
        var json = RoomGeometryJson.Validate(Rect() with
        {
            InteriorWalls = [new GeometryInteriorWall("i1", new GeometryPoint(1000, 500), new GeometryPoint(1000, 2500), 100)],
        }).CanonicalJson!;

        foreach (var bad in new[]
        {
            json.Replace("{\"x\":1000,\"y\":500}", "{\"x\":1000,\"y\":500,\"z\":9}", StringComparison.Ordinal),
            json.Replace("\"from\":{\"x\":1000,\"y\":500},", string.Empty, StringComparison.Ordinal),
            json.Replace("\"from\":{\"x\":1000,\"y\":500}", "\"from\":null", StringComparison.Ordinal),
        })
        {
            bad.Should().NotBe(json);
            RoomGeometryJson.Parse(bad).Errors.Should().ContainSingle().Which.Should().Be("The geometry document is not valid RoomGeometry JSON.");
        }
    }

    [Fact]
    public void Interior_walls_without_ends_are_rejected_when_bound_another_way() =>
        Errors(Rect() with { InteriorWalls = [new GeometryInteriorWall("i1", null!, new GeometryPoint(1000, 0), 100)] })
            .Should().Equal("Interior wall i1 needs two ends.");

    [Fact]
    public void Parse_rejects_oversized_documents_before_deserialising() =>
        RoomGeometryJson.Parse(new string(' ', RoomGeometryLimits.MaxJsonBytes + 1) + "{}").Errors.Should().ContainMatch("*larger than*");

    [Fact]
    public void L_shape_notch_must_be_inside_the_room() =>
        FluentActions.Invoking(() => RoomShapes.LShape(4000, 3000, 4000, 1000)).Should().Throw<ArgumentOutOfRangeException>();

    private static long SignedArea(RoomGeometry g)
    {
        long sum = 0;
        for (var i = 0; i < g.Corners.Count; i++)
        {
            var a = g.Corners[i];
            var b = g.Corners[(i + 1) % g.Corners.Count];
            sum += ((long)a.X * b.Y) - ((long)b.X * a.Y);
        }

        return sum;
    }
}
