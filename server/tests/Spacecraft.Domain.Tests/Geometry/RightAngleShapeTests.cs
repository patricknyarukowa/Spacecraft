using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Tests.Geometry;

/// <summary>Right-angled rooms typed wall by wall (ADR-120), as the photo flow sends them.</summary>
public sealed class RightAngleShapeTests
{
    [Fact]
    public void Builds_the_same_L_shape_as_the_template()
    {
        var walls = new (int, int)[] { (0, 5000), (1, 2500), (2, 2000), (1, 1500), (2, 3000), (3, 4000) };

        var geometry = RoomShapes.RightAngle(walls, 2600);

        geometry.Should().NotBeNull();
        geometry!.Corners.Should().BeEquivalentTo(RoomShapes.LShape(5000, 4000, 2000, 1500).Corners, o => o.WithStrictOrdering());
        geometry.Walls.Select(w => w.Id).Should().Equal("w1", "w2", "w3", "w4", "w5", "w6");
        geometry.CeilingHeightMm.Should().Be(2600);
        RoomGeometryJson.Validate(geometry).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Moves_the_plan_so_its_lowest_corner_is_at_the_origin()
    {
        // Starting with a wall running down: the first corner ends up at the top left.
        var geometry = RoomShapes.RightAngle([(3, 3000), (0, 4000), (1, 3000), (2, 4000)]);

        geometry!.Corners.Min(c => c.X).Should().Be(0);
        geometry.Corners.Min(c => c.Y).Should().Be(0);
        geometry.Corners[0].Should().Be(new GeometryCorner("c1", 0, 3000));
    }

    [Theory]
    [InlineData(new[] { 0, 4000, 1, 3000, 2, 4000, 3, 2900 })] // doesn't close
    [InlineData(new[] { 0, 4000, 3, 3000, 2, 4000, 1, 3000 })] // clockwise
    [InlineData(new[] { 0, 2000, 0, 2000, 1, 3000, 2, 4000, 3, 3000 })] // two walls in a straight line
    [InlineData(new[] { 0, 4000, 1, 3000, 2, 4000 })] // three walls
    [InlineData(new[] { 0, 4000, 1, 3000, 2, 4000, 3, 0 })] // zero length
    [InlineData(new[] { 0, 4000, 1, 3000, 2, 4000, 5, 3000 })] // no such heading
    public void Refuses_walls_that_do_not_make_a_room(int[] pairs)
    {
        var walls = Enumerable.Range(0, pairs.Length / 2).Select(i => (pairs[2 * i], pairs[(2 * i) + 1])).ToList();

        RoomShapes.RightAngle(walls).Should().BeNull();
    }

    [Fact]
    public void Leaves_crossing_walls_to_validation()
    {
        // A box-out deeper than the room: it closes, but its walls cross the far wall.
        var geometry = RoomShapes.RightAngle([(0, 1000), (1, 2500), (0, 500), (3, 2500), (0, 1500), (1, 2000), (2, 3000), (3, 2000)]);

        geometry.Should().NotBeNull();
        RoomGeometryJson.Validate(geometry!).IsValid.Should().BeFalse();
    }
}
