using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Domain.Tests.Projects;

public sealed class WallTextureTests
{
    private static readonly PhotoPoint[] Whole = [new(0, 0), new(1, 0), new(1, 1), new(0, 1)];

    [Fact]
    public void Corners_must_be_four_points_inside_the_photo_in_clockwise_screen_order()
    {
        WallTextureCorners.Create(Whole).Corners.Should().NotBeNull();
        WallTextureCorners.Create([new(0.1, 0.2), new(0.9, 0.1), new(0.95, 0.9), new(0.05, 0.8)]).Error.Should().BeNull();

        WallTextureCorners.Create(null).Error.Should().Contain("exactly four");
        WallTextureCorners.Create(Whole[..3]).Error.Should().Contain("exactly four");
        WallTextureCorners.Create([new(0, 0), new(double.NaN, 0), new(1, 1), new(0, 1)]).Error.Should().Contain("inside the photo");
        WallTextureCorners.Create([new(-0.01, 0), new(1, 0), new(1, 1), new(0, 1)]).Error.Should().Contain("inside the photo");
        WallTextureCorners.Create([.. Whole.Reverse()]).Error.Should().Contain("in order");

        // A concave "arrowhead" is not a wall seen in perspective.
        WallTextureCorners.Create([new(0, 0), new(1, 0), new(0.5, 0.2), new(0, 1)]).Error.Should().Contain("in order");
        WallTextureCorners.Create([new(0, 0), new(0.09, 0), new(0.09, 0.09), new(0, 0.09)]).Error.Should().Contain("too small");
    }

    [Fact]
    public void Corners_are_rounded_and_converted_to_pixels()
    {
        var corners = WallTextureCorners.Create([new(0.123456789, 0), new(1, 0), new(1, 1), new(0, 1)]).Corners!;

        corners.Points[0].X.Should().Be(0.12346);
        corners.ToPixels(1000, 500)[2].Should().Be((1000.0, 500.0));
    }

    [Fact]
    public void Output_keeps_the_wall_proportions_and_the_source_resolution_within_the_cap()
    {
        var corners = WallTextureCorners.Create(Whole).Corners!;

        corners.OutputSize(800, 600, 4000.0 / 2500).Should().Be((960, 600));
        corners.OutputSize(800, 600, 1.0).Should().Be((800, 800));
        corners.OutputSize(4096, 3072, 2.0).Should().Be((2048, 1024));
        corners.OutputSize(4096, 3072, 0.001).Height.Should().Be(WallTextureRules.MaxLongEdge);
        corners.OutputSize(4096, 3072, 0.001).Width.Should().Be(WallTextureRules.MinShortEdge);
        FluentActions.Invoking(() => corners.OutputSize(800, 600, 0)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void A_texture_is_stored_under_its_photo_and_remembers_its_corners()
    {
        var project = Project.Create(Guid.NewGuid(), "House", ProjectType.House, null, DateTimeOffset.UtcNow);
        var room = Room.Create(project, "Kitchen", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, DateTimeOffset.UtcNow);
        var photo = Photo.Create(Photo.NewId(DateTimeOffset.UtcNow), room, project.Id, "a.jpg", 10, 10, 10, new string('a', 64), DateTimeOffset.UtcNow);
        var corners = WallTextureCorners.Create(Whole).Corners!;

        var texture = WallTexture.Create(Guid.NewGuid(), photo, project.Id, "w2", corners, 960, 600, DateTimeOffset.UtcNow);

        texture.StorageKey.Should().StartWith(photo.StoragePrefix + "walls/").And.EndWith(".webp");
        texture.Corners().Should().Equal(Whole);
        texture.OwnerId.Should().Be(project.OwnerId);
        FluentActions.Invoking(() => WallTexture.Create(Guid.NewGuid(), photo, project.Id, "W2", corners, 1, 1, DateTimeOffset.UtcNow))
            .Should().Throw<ArgumentException>();
    }

    [Fact]
    public void Replacing_geometry_reports_the_walls_that_are_gone()
    {
        var project = Project.Create(Guid.NewGuid(), "House", ProjectType.House, null, DateTimeOffset.UtcNow);
        var room = Room.Create(project, "Kitchen", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, DateTimeOffset.UtcNow);
        var triangle = new RoomGeometry(1, new GeometrySource("manual", 1), 2500,
            [new("c1", 0, 0), new("c2", 3000, 0), new("c4", 0, 4000)],
            [new("w1", "c1", "c2", 100), new("w2", "c2", "c4", 100), new("w5", "c4", "c1", 100)],
            []);

        var removed = room.ReplaceGeometry(RoomGeometryJson.Validate(triangle), DateTimeOffset.UtcNow);

        removed.Should().Equal("w3", "w4");
        room.Geometry().Walls.Select(w => w.Id).Should().Equal("w1", "w2", "w5");
        FluentActions.Invoking(() => room.ReplaceGeometry(RoomGeometryResult.Invalid("x"), DateTimeOffset.UtcNow)).Should().Throw<ArgumentException>();
    }
}
