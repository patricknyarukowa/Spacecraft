using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Reconstructions;

namespace Spacecraft.Application.Tests.Reconstructions;

public sealed class PhotoCheckRulesTests
{
    private static readonly RoomGeometry Room = RoomGeometryJson.Validate(RoomShapes.Rectangle(5000, 5500)).Geometry!;

    private static PhotoQuality Sharp(double sharpness = 100, int lines = 150, double mean = 110, int longEdge = 4096, double? tilt = 1) =>
        new(longEdge, longEdge * 3 / 4, sharpness, lines, mean, 0.01, 0.002, tilt);

    // Measurements of the owner's photos from the spike (docs/PHASE9-SPIKE.md): only Kitchen3 is blurry.
    [Theory]
    [InlineData(32.9, 33, true)] // Kitchen3: soft and few lines
    [InlineData(31.6, 100, false)] // Kitchen2: soft but a plain wall with plenty of lines
    [InlineData(29.6, 98, false)] // Kitchen4
    [InlineData(37.2, 162, false)] // bedroom1
    [InlineData(158.2, 256, false)] // bathroom1
    [InlineData(39.9, 59, true)] // just under both thresholds
    [InlineData(40, 10, false)] // sharp enough even with few lines
    public void Blur_needs_both_low_sharpness_and_few_lines(double sharpness, int lines, bool blurry)
    {
        var (codes, usable) = PhotoCheckRules.Evaluate(Sharp(sharpness, lines));

        codes.Contains(PhotoCheckRules.Codes.Blurry).Should().Be(blurry);
        usable.Should().Be(!blurry);
    }

    [Fact]
    public void Exposure_size_and_tilt_are_reported()
    {
        PhotoCheckRules.Evaluate(Sharp(mean: 55)).Codes.Should().Equal(PhotoCheckRules.Codes.TooDark);
        PhotoCheckRules.Evaluate(Sharp() with { ClippedDark = 0.25 }).Codes.Should().Equal(PhotoCheckRules.Codes.TooDark);
        PhotoCheckRules.Evaluate(Sharp(mean: 210)).Codes.Should().Equal(PhotoCheckRules.Codes.TooBright);
        PhotoCheckRules.Evaluate(Sharp(mean: 67.5)).Codes.Should().BeEmpty("Kitchen2 was dim but usable");

        var small = PhotoCheckRules.Evaluate(Sharp(longEdge: 1599));
        small.Codes.Should().Equal(PhotoCheckRules.Codes.TooSmall);
        small.Usable.Should().BeTrue("a small photo still helps");
        PhotoCheckRules.Evaluate(Sharp(longEdge: 1600)).Codes.Should().BeEmpty();

        PhotoCheckRules.Evaluate(Sharp(tilt: -8.5)).Codes.Should().Equal(PhotoCheckRules.Codes.Tilted);
        PhotoCheckRules.Evaluate(Sharp(tilt: 8)).Codes.Should().BeEmpty();
        PhotoCheckRules.Evaluate(Sharp(tilt: null)).Codes.Should().BeEmpty("unknown tilt isn't reported");
    }

    [Fact]
    public void An_unreadable_photo_is_unusable()
    {
        var (codes, usable) = PhotoCheckRules.Evaluate(null);

        codes.Should().Equal(PhotoCheckRules.Codes.Unreadable);
        usable.Should().BeFalse();
    }

    [Fact]
    public void Every_wall_covered_by_good_photos_is_ready()
    {
        var photos = Room.Walls.Select(w => (new PhotoAssignment(Guid.NewGuid(), w.Id), (PhotoQuality?)Sharp())).ToList();

        var result = PhotoCheckRules.Check(Room, photos);

        result.Verdict.Should().Be(CheckVerdict.Ready);
        result.Advice.Should().BeEmpty();
        result.Photos.Should().OnlyContain(p => p.Usable && p.Codes.Count == 0);
    }

    [Fact]
    public void A_wall_without_a_usable_photo_is_a_warning_naming_the_wall()
    {
        var blurry = Guid.NewGuid();
        var photos = new List<(PhotoAssignment, PhotoQuality?)>
        {
            (new PhotoAssignment(Guid.NewGuid(), "w1"), Sharp()),
            (new PhotoAssignment(Guid.NewGuid(), "w2"), Sharp()),
            (new PhotoAssignment(blurry, "w3"), Sharp(20, 30)),
        };

        var result = PhotoCheckRules.Check(Room, photos);

        result.Verdict.Should().Be(CheckVerdict.Warnings);
        result.Advice.Should().BeEquivalentTo(new[]
        {
            new CheckAdvice(PhotoCheckRules.Codes.Blurry, false, blurry, "w3"),
            new CheckAdvice(PhotoCheckRules.Codes.WallWithoutPhoto, false, null, "w3"),
            new CheckAdvice(PhotoCheckRules.Codes.WallWithoutPhoto, false, null, "w4"),
        });
    }

    [Fact]
    public void Short_walls_such_as_the_sides_of_a_box_out_need_no_photo_of_their_own()
    {
        // A rectangle with a 600 x 400 box-out on w1: walls 2 and 4 are 400 mm, wall 3 is 600 mm.
        var room = RoomShapes.RightAngle([(0, 1000), (1, 400), (0, 600), (3, 400), (0, 2400), (1, 3000), (2, 4000), (3, 3000)])!;
        var photos = new List<(PhotoAssignment, PhotoQuality?)> { (new PhotoAssignment(Guid.NewGuid(), "w1"), Sharp()) };

        var missing = PhotoCheckRules.Check(room, photos).Advice.Where(a => a.Code == PhotoCheckRules.Codes.WallWithoutPhoto).Select(a => a.WallId);

        missing.Should().BeEquivalentTo(["w3", "w5", "w6", "w7", "w8"]);
    }

    [Fact]
    public void No_usable_photo_blocks_building()
    {
        var photos = new List<(PhotoAssignment, PhotoQuality?)>
        {
            (new PhotoAssignment(Guid.NewGuid(), "w1"), Sharp(mean: 30)),
            (new PhotoAssignment(Guid.NewGuid(), "w2"), null),
        };

        var result = PhotoCheckRules.Check(Room, photos);

        result.Verdict.Should().Be(CheckVerdict.NotEnough);
        result.Advice.Should().ContainSingle(a => a.Blocking).Which.Code.Should().Be(PhotoCheckRules.Codes.NoUsablePhotos);
        result.Advice.Should().NotContain(a => a.Code == PhotoCheckRules.Codes.WallWithoutPhoto, "one blocking message is clearer than four");
    }
}
