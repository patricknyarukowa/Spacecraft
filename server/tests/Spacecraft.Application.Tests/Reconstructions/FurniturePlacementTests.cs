using System.Text.Json;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Application.Tests.Reconstructions;

public sealed class FurniturePlacementTests
{
    // A 5 m x 4 m room. Counter-clockwise walls: w1 along y = 0 (x 0..5000), w2 along x = 5000, w3 along y = 4000, w4 along x = 0.
    private static readonly RoomGeometry Room = RoomGeometryJson.Validate(RoomShapes.Rectangle(5000, 4000, 2600)).Geometry!;

    private static readonly CatalogueCandidate DoubleBed = new(Guid.NewGuid(), "Double bed", 1600, 1880, 630, 0);
    private static readonly CatalogueCandidate SingleBed = new(Guid.NewGuid(), "Single bed", 1020, 2000, 670, 0);
    private static readonly CatalogueCandidate BunkBed = new(Guid.NewGuid(), "Bunk bed", 1040, 2000, 1550, 0);
    private static readonly CatalogueCandidate Bedside = new(Guid.NewGuid(), "Bedside table", 500, 400, 550, 0);
    private static readonly CatalogueCandidate Wardrobe = new(Guid.NewGuid(), "Wardrobe", 940, 590, 2000, 0);
    private static readonly CatalogueCandidate CoffeeTable = new(Guid.NewGuid(), "Coffee table", 1100, 670, 380, 0);
    private static readonly CatalogueCandidate Plant = new(Guid.NewGuid(), "Tall plant", 390, 440, 1200, 0);
    private static readonly CatalogueCandidate Mirror = new(Guid.NewGuid(), "Mirror with shelf", 550, 270, 800, 1000);
    private static readonly CatalogueCandidate BaseCabinet = new(Guid.NewGuid(), "Base cabinet", 600, 600, 900, 0);
    private static readonly CatalogueCandidate WallCabinet = new(Guid.NewGuid(), "Wall cabinet", 600, 310, 540, 1450);
    private static readonly CatalogueCandidate CeilingLight = new(Guid.NewGuid(), "Ceiling light", 400, 400, 100, 2350);

    private static readonly IReadOnlyList<CatalogueCandidate> Catalogue =
        [DoubleBed, SingleBed, BunkBed, Bedside, Wardrobe, CoffeeTable, Plant, Mirror, BaseCabinet, WallCabinet, CeilingLight];

    private static AnalysedPhoto Photo(string wall, params Detection[] detections) =>
        new(new PhotoAssignment(Guid.NewGuid(), wall), 4000, 3000, detections);

    private static Detection Found(string label, double x, double y, double w, double h, double score = 0.8) => new(label, score, new PhotoBox(x, y, w, h));

    [Fact]
    public void An_item_goes_against_its_photo_s_wall_facing_into_the_room()
    {
        // Seen from inside, wall w1 runs from x = 5000 at the photo's left to x = 0 at its right.
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("wardrobe", 0.05, 0.1, 0.2, 0.8))], Catalogue);

        var item = proposal.Items.Should().ContainSingle().Subject;
        item.Label.Should().Be("wardrobe");
        item.CatalogueItemId.Should().Be(Wardrobe.Id);
        item.WallId.Should().Be("w1");
        item.AlongMm.Should().Be(4250);
        item.Position.X.Should().Be(4250);
        item.Position.Y.Should().Be((590 / 2) + FurniturePlacement.WallGapMm);
        item.RotationDeg.Should().Be(180, "w1's inward side is +y, and a rotation of 0 faces -y");
        item.DimensionsMm.Should().Be(new Spacecraft.Domain.Scenes.SceneDimensions(940, 590, 2000));
        item.Id.Should().Be("f1");
        item.Sightings.Should().Be(1);
    }

    [Theory]
    [InlineData("w2", 5000 - 315, 2000, 270)]
    [InlineData("w3", 2500, 4000 - 315, 0)]
    [InlineData("w4", 315, 2000, 90)]
    public void Each_wall_faces_its_items_inward(string wall, int x, int y, int rotation)
    {
        var item = FurniturePlacement.Propose(Room, [Photo(wall, Found("wardrobe", 0.4, 0.1, 0.2, 0.8))], Catalogue).Items.Single();

        item.Position.X.Should().BeCloseTo(x, 1);
        item.Position.Y.Should().BeCloseTo(y, 1);
        item.RotationDeg.Should().Be(rotation);
    }

    [Fact]
    public void Items_stay_on_their_wall_at_either_end()
    {
        var left = FurniturePlacement.Propose(Room, [Photo("w1", Found("wardrobe", 0, 0.1, 0.04, 0.8))], Catalogue).Items.Single();
        var right = FurniturePlacement.Propose(Room, [Photo("w1", Found("wardrobe", 0.96, 0.1, 0.04, 0.8))], Catalogue).Items.Single();

        left.Position.X.Should().Be(5000 - 470);
        right.Position.X.Should().Be(470);
    }

    [Fact]
    public void Free_standing_items_move_off_the_wall_the_lower_they_sit()
    {
        var far = FurniturePlacement.Propose(Room, [Photo("w1", Found("coffee table", 0.4, 0.4, 0.2, 0.15))], Catalogue).Items.Single();
        var near = FurniturePlacement.Propose(Room, [Photo("w1", Found("coffee table", 0.4, 0.75, 0.2, 0.25))], Catalogue).Items.Single();

        far.ExtraMm.Should().Be(0, "a box ending above 60 % of the photo is at the wall");
        near.ExtraMm.Should().Be((4000 / 2) - (670 / 2) - FurniturePlacement.WallGapMm, "a box reaching the bottom is mid-room");
        near.Position.Y.Should().Be((670 / 2) + FurniturePlacement.WallGapMm + near.ExtraMm);
    }

    [Fact]
    public void Wall_mounted_items_hang_where_they_sit_in_the_photo()
    {
        int Height(double y, double h) =>
            FurniturePlacement.Propose(Room, [Photo("w3", Found("mirror", 0.4, y, 0.1, h))], Catalogue).Items.Single().Position.ElevationMm;

        // The 800 mm mirror fills 0.2 of the photo's height, so 0.1 is 400 mm; its bottom is 0.05 above the middle of the
        // photo, which the tutorial puts at chest height (1300 mm).
        Height(0.25, 0.2).Should().Be(1500);
        Height(0.3, 0.25).Should().Be(1140, "0.05 below the middle is 160 mm below chest height");
        Height(0.8, 0.15).Should().Be(400, "at most 600 mm below its usual 1 m");
        Height(0.0, 0.05).Should().Be(1600, "at most 600 mm above it");
        FurniturePlacement.AtHeight("mirror", new PhotoBox(0.4, 0.0, 0.1, 0.05), Mirror, 2000).ElevationMm.Should().Be(1200, "never through the ceiling");
    }

    [Fact]
    public void A_labels_own_minimum_score_drops_weak_finds_and_raises_the_bar_to_tick()
    {
        IReadOnlyList<ProposedItem> Found(double score) =>
            FurniturePlacement.Propose(Room, [Photo("w2", FurniturePlacementTests.Found("towel rail", 0.4, 0.3, 0.1, 0.2, score))], Catalogue, Box).Items;

        Found(0.37).Should().BeEmpty("towel rails need 0.45");
        Found(0.5).Should().ContainSingle().Which.Suggested.Should().BeFalse("ticked from 0.55, 0.1 above the minimum");
        Found(0.6).Should().ContainSingle().Which.Suggested.Should().BeTrue();
        FurniturePlacement.SuggestFrom("bed").Should().Be(FurniturePlacement.SuggestScore);
    }

    [Fact]
    public void Ceiling_items_hang_from_the_ceiling_halfway_across_the_room()
    {
        var light = FurniturePlacement.Propose(Room, [Photo("w1", Found("ceiling light", 0.45, 0.02, 0.1, 0.06))], Catalogue).Items.Single();
        var wall = WallFrame.All(Room)["w1"];

        light.CatalogueItemId.Should().Be(CeilingLight.Id);
        light.Position.ElevationMm.Should().Be(2500, "a 100 mm light under a 2.6 m ceiling");
        var across = ((light.Position.X - wall.Ax) * wall.Nx) + ((light.Position.Y - wall.Ay) * wall.Ny);
        across.Should().BeApproximately(wall.DepthAcrossMm / 2, 1);
    }

    [Fact]
    public void Another_model_chosen_in_the_review_hangs_at_the_same_place()
    {
        var seen = new PhotoBox(0.4, 0.2, 0.1, 0.2);
        var picture = new CatalogueCandidate(Guid.NewGuid(), "Large picture", 1000, 30, 700, 1200);
        var fan = new CatalogueCandidate(Guid.NewGuid(), "Ceiling fan", 1200, 1200, 350, 2100);

        FurniturePlacement.AtHeight("mirror", seen, picture, 2600).ElevationMm.Should().Be(1650, "1300 + 0.1 x 700 / 0.2");
        FurniturePlacement.AtHeight("ceiling fan", seen, fan, 2400).ElevationMm.Should().Be(2050);
        FurniturePlacement.AtHeight("wardrobe", seen, Wardrobe, 2600).Should().Be(Wardrobe, "standing items keep the catalogue height");
        FurniturePlacement.AtHeight("cabinet", seen, WallCabinet, 2600).ElevationMm.Should().Be(1570, "a model that usually hangs hangs where it was seen");
        FurniturePlacement.AtHeight("cabinet", seen, BaseCabinet, 2600).Should().Be(BaseCabinet);
        FurniturePlacement.AtHeight("picture", seen, Box, 2600).ElevationMm.Should().Be(1550, "a box has no usual height to stay near");
        FurniturePlacement.AtHeight("not a label", seen, Wardrobe, 2600).Should().Be(Wardrobe);
    }

    [Fact]
    public void The_estimated_width_and_proportions_pick_the_model()
    {
        // 0.32 of a 5 m wall is 1.6 m: a double bed; 0.2 is 1 m and tall: a bunk bed.
        var wide = FurniturePlacement.Propose(Room, [Photo("w1", Found("bed", 0.3, 0.6, 0.32, 0.25))], Catalogue).Items.Single();
        var tall = FurniturePlacement.Propose(Room, [Photo("w1", Found("bed", 0.3, 0.2, 0.2, 0.6))], Catalogue).Items.Single();

        wide.CatalogueItemId.Should().Be(DoubleBed.Id);
        wide.Alternatives.Should().HaveCount(2).And.NotContain(Bedside.Id).And.NotContain(DoubleBed.Id);
        tall.CatalogueItemId.Should().Be(BunkBed.Id);
    }

    [Fact]
    public void A_high_box_prefers_wall_mounted_models()
    {
        var high = FurniturePlacement.Propose(Room, [Photo("w1", Found("cabinet", 0.4, 0.1, 0.12, 0.2))], Catalogue).Items.Single();
        var low = FurniturePlacement.Propose(Room, [Photo("w1", Found("cabinet", 0.4, 0.6, 0.12, 0.2))], Catalogue).Items.Single();

        high.CatalogueItemId.Should().Be(WallCabinet.Id);
        low.CatalogueItemId.Should().Be(BaseCabinet.Id);
    }

    [Fact]
    public void Something_seen_through_a_doorway_is_flagged_as_another_room()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w2", Found("door", 0.6, 0.1, 0.25, 0.8), Found("plant", 0.65, 0.5, 0.1, 0.2), Found("wardrobe", 0.05, 0.1, 0.2, 0.8))],
            Catalogue);

        proposal.Items.Single(i => i.Label == "plant").AnotherRoom.Should().BeTrue();
        proposal.Items.Single(i => i.Label == "wardrobe").AnotherRoom.Should().BeFalse();
        proposal.DoorFound.Should().BeTrue();
    }

    [Fact]
    public void One_item_seen_from_two_walls_is_merged()
    {
        // A wardrobe in the corner of w1 and w2: at w1's left end and at w2's right end.
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("wardrobe", 0.0, 0.1, 0.15, 0.8, 0.6)), Photo("w2", Found("wardrobe", 0.88, 0.1, 0.12, 0.8, 0.9))],
            Catalogue);

        var item = proposal.Items.Should().ContainSingle().Subject;
        item.Sightings.Should().Be(2);
        item.Score.Should().Be(0.9);
        item.WallId.Should().Be("w2", "the stronger sighting is kept");
    }

    [Fact]
    public void Several_labels_on_one_box_keep_only_the_best_and_tiny_boxes_are_dropped()
    {
        // As OWLv2 reported for the owner's bedroom: wardrobe doors also scored as "door", a speck as three bathroom items.
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w3",
                Found("wardrobe", 0.42, 0.22, 0.17, 0.45, 0.44),
                Found("door", 0.42, 0.22, 0.17, 0.45, 0.40),
                Found("cabinet", 0.43, 0.23, 0.16, 0.44, 0.36),
                Found("bed", 0.62, 0.52, 0.02, 0.04, 0.45),
                Found("mirror", 0.1, 0.3, 0.1, 0.02, 0.5))],
            Catalogue);

        proposal.Items.Should().ContainSingle().Which.Label.Should().Be("wardrobe");
        proposal.Items[0].AnotherRoom.Should().BeFalse("the door that was really the wardrobe's front is gone");
        proposal.Openings.Should().BeEmpty();
    }

    [Fact]
    public void Photos_of_one_wall_from_different_spots_show_one_item_but_one_photo_can_show_two()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [
                Photo("w1", Found("wardrobe", 0.05, 0.1, 0.2, 0.8, 0.5), Found("wardrobe", 0.6, 0.1, 0.2, 0.8, 0.45)),
                Photo("w1", Found("wardrobe", 0.3, 0.1, 0.2, 0.8, 0.7)),
            ],
            Catalogue);

        proposal.Items.Should().HaveCount(2, "the first photo shows two wardrobes; the second shows one of them again");
        proposal.Items.Sum(i => i.Sightings).Should().Be(3);
    }

    [Fact]
    public void The_same_kind_of_item_in_photos_of_different_walls_is_counted_by_the_photo_showing_most()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [
                Photo("w1", Found("wardrobe", 0.4, 0.1, 0.2, 0.8, 0.5)),
                Photo("w3", Found("wardrobe", 0.1, 0.1, 0.2, 0.8, 0.6), Found("wardrobe", 0.7, 0.1, 0.2, 0.8, 0.45)),
                Photo("w2", Found("bed", 0.3, 0.5, 0.4, 0.3, 0.5), Found("bed", 0.32, 0.55, 0.3, 0.2, 0.45)),
            ],
            Catalogue);

        proposal.Items.Count(i => i.Label == "wardrobe").Should().Be(2);
        proposal.Items.Single(i => i.Label == "bed").Score.Should().Be(0.5, "a box mostly inside a bigger one of the same label is the same bed");
    }

    [Fact]
    public void Confident_items_in_the_room_are_suggested()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w2", Found("door", 0.6, 0.1, 0.25, 0.8), Found("plant", 0.65, 0.5, 0.1, 0.2, 0.9), Found("wardrobe", 0.05, 0.1, 0.2, 0.8, 0.39), Found("bed", 0.3, 0.6, 0.3, 0.3, 0.4))],
            Catalogue);

        proposal.Items.Where(i => i.Suggested).Select(i => i.Label).Should().Equal("bed");
    }

    [Fact]
    public void Labels_without_a_catalogue_model_are_listed_not_placed()
    {
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("suitcase", 0.4, 0.3, 0.1, 0.3, 0.55))], Catalogue);

        proposal.Items.Should().BeEmpty();
        proposal.NotInCatalogue.Should().ContainSingle().Which.Label.Should().Be("suitcase");
    }

    private static readonly CatalogueCandidate Box = new(Spacecraft.Domain.Catalogue.CatalogueRules.BoxItemId, "Box", 500, 500, 500, 0);

    [Fact]
    public void With_a_box_item_labels_without_a_model_become_boxes_at_the_size_seen()
    {
        // 10% of the 5 m wall is 500 mm wide; the box is 2.4 times as tall as it is wide in the 4000 x 3000 photo.
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("suitcase", 0.4, 0.3, 0.1, 0.32, 0.55))], Catalogue, Box);

        proposal.NotInCatalogue.Should().BeEmpty();
        var item = proposal.Items.Should().ContainSingle().Subject;
        item.IsBox.Should().BeTrue();
        item.Label.Should().Be("suitcase");
        item.CatalogueItemId.Should().Be(Box.Id);
        item.Alternatives.Should().BeEmpty();
        item.DimensionsMm.Should().Be(new Spacecraft.Domain.Scenes.SceneDimensions(500, 250, 1200));
        item.AlongMm.Should().Be(2750);
        item.Suggested.Should().BeTrue();
        FurniturePlacement.BoxLabel(item.Label).Should().Be("Suitcase");
        FurniturePlacement.BoxLabel("air conditioner").Should().Be("Air conditioner");
    }

    [Fact]
    public void A_box_stays_between_100_mm_and_3_m_no_higher_than_the_ceiling_and_at_most_600_mm_deep()
    {
        var big = FurniturePlacement.Propose(Room, [Photo("w1", Found("suitcase", 0.1, 0.05, 0.7, 0.9))], Catalogue, Box).Items.Single();
        big.DimensionsMm.Should().Be(new Spacecraft.Domain.Scenes.SceneDimensions(3000, 600, 2600));

        var small = FurniturePlacement.Propose(Room, [Photo("w1", Found("suitcase", 0.5, 0.5, 0.031, 0.031))], Catalogue, Box).Items.Single();
        small.DimensionsMm.Should().Be(new Spacecraft.Domain.Scenes.SceneDimensions(160, 100, 120));
    }

    [Fact]
    public void Unknown_labels_and_unassigned_walls_are_ignored()
    {
        var proposal = FurniturePlacement.Propose(Room, [Photo("w9", Found("bed", 0.3, 0.6, 0.3, 0.3)), Photo("w1", Found("unicorn", 0.3, 0.3, 0.2, 0.2))], Catalogue);

        proposal.Items.Should().BeEmpty();
        proposal.NotInCatalogue.Should().BeEmpty();
    }

    [Fact]
    public void Doors_and_windows_become_openings_that_fit_the_plan()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("door", 0.4, 0.1, 0.17, 0.8, 0.7), Found("door", 0.05, 0.1, 0.1, 0.8, 0.4)), Photo("w3", Found("window", 0.3, 0.2, 0.3, 0.3, 0.6))],
            Catalogue);

        proposal.Openings.Should().HaveCount(2, "one door per wall");
        var door = proposal.Openings.Single(o => o.Type == "door");
        door.WallId.Should().Be("w1");
        door.Id.Should().Be("pd1");
        door.WidthMm.Should().Be(850);
        door.HeightMm.Should().Be(FurniturePlacement.DoorHeightMm);
        door.OffsetMm.Should().Be(2150);
        var window = proposal.Openings.Single(o => o.Type == "window");
        window.WidthMm.Should().Be(1500);

        // Measured from the photo (ADR-124): 4000 x 3000 across a 5 m wall is 3750 mm per photo height; the box is 0.3
        // high and ends at the photo's middle, which is the camera's 1300 mm.
        window.HeightMm.Should().Be(1130);
        window.SillMm.Should().Be(FurniturePlacement.CameraHeightMm);
        window.Suggested.Should().BeTrue();

        var geometry = Room with
        {
            Openings = [.. proposal.Openings.Select(o => o.Type == "door"
            ? RoomShapes.Door(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm)
            : RoomShapes.Window(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm, o.SillMm))]
        };
        RoomGeometryJson.Validate(geometry).IsValid.Should().BeTrue();
    }

    [Theory]
    [InlineData(0.0, 0.1, 0.2, 0.9, "cut off by the photo's left edge (the open door beside the camera)")]
    [InlineData(0.8, 0.1, 0.2, 0.9, "cut off by the photo's right edge")]
    [InlineData(0.4, 0.1, 0.05, 0.8, "too thin: a door's edge")]
    [InlineData(0.4, 0.4, 0.17, 0.3, "too short")]
    [InlineData(0.4, 0.0, 0.17, 0.5, "ends half way up the photo: a cupboard door")]
    [InlineData(0.3, 0.1, 0.4, 0.8, "wider than a door is tall")]
    public void Boxes_that_are_not_a_door_in_the_wall_are_ignored(double x, double y, double w, double h, string why)
    {
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("door", x, y, w, h, 0.7))], Catalogue);

        proposal.Openings.Should().BeEmpty(why);
        proposal.DoorFound.Should().BeFalse(why);
    }

    [Fact]
    public void Doors_need_their_own_minimum_score()
    {
        DetectionLabels.Find("door")!.MinScore.Should().Be(0.48);

        var weak = FurniturePlacement.Propose(Room, [Photo("w1", Found("door", 0.4, 0.1, 0.17, 0.8, 0.47))], Catalogue);
        var strong = FurniturePlacement.Propose(Room, [Photo("w1", Found("door", 0.4, 0.1, 0.17, 0.8, 0.48))], Catalogue);

        weak.Openings.Should().BeEmpty();
        strong.Openings.Should().ContainSingle();
    }

    [Fact]
    public void A_door_inside_a_stronger_wardrobe_is_the_wardrobe_s_door()
    {
        var wardrobeDoor = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("wardrobe", 0.3, 0.05, 0.35, 0.85, 0.8), Found("door", 0.35, 0.1, 0.15, 0.75, 0.6))],
            Catalogue);
        var weakerWardrobe = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("wardrobe", 0.3, 0.05, 0.35, 0.85, 0.5), Found("door", 0.35, 0.1, 0.15, 0.75, 0.6))],
            Catalogue);

        wardrobeDoor.Openings.Should().BeEmpty();
        wardrobeDoor.Items.Should().ContainSingle(i => i.Label == "wardrobe");
        weakerWardrobe.Openings.Should().ContainSingle("a door scoring higher than the box around it is a real door");
    }

    [Fact]
    public void A_window_is_measured_from_its_photo_within_limits()
    {
        var walls = WallFrame.All(Room);
        var photo = Photo("w1");

        // 5 m wall, 4000 x 3000 photo: 3750 mm per photo height, camera at the middle.
        FurniturePlacement.MeasuredWindow(new PhotoBox(0.3, 0.3, 0.3, 0.16), walls["w1"], photo, 2600).Should().Be((600, 1450));
        FurniturePlacement.MeasuredWindow(new PhotoBox(0.3, 0.45, 0.3, 0.02), walls["w1"], photo, 2600)
            .HeightMm.Should().Be(FurniturePlacement.MinWindowHeightMm);
        FurniturePlacement.MeasuredWindow(new PhotoBox(0.3, 0.0, 0.3, 1.0), walls["w1"], photo, 2600)
            .Should().Be((FurniturePlacement.MaxWindowHeightMm, 0), "2400 at most, and the sill no lower than the floor");
        FurniturePlacement.MeasuredWindow(new PhotoBox(0.3, 0.0, 0.3, 0.1), walls["w1"], photo, 2600)
            .Should().Be((380, FurniturePlacement.MaxWindowSillMm), "a high box would put the sill above 1.5 m");
        FurniturePlacement.MeasuredWindow(new PhotoBox(0.3, 0.0, 0.3, 0.32), walls["w1"], photo, 2400)
            .Should().Be((1200, 1100), "the sill comes down to leave 100 mm under a 2.4 m ceiling");
    }

    [Fact]
    public void Curtains_on_a_wall_with_no_window_bring_an_unticked_window_behind_them()
    {
        var curtains = new CatalogueCandidate(Guid.NewGuid(), "Curtains", 1400, 70, 2285, 0);
        IReadOnlyList<CatalogueCandidate> catalogue = [.. Catalogue, curtains];

        var proposal = FurniturePlacement.Propose(Room, [Photo("w3", Found("curtains", 0.4, 0.1, 0.25, 0.4, 0.6))], catalogue);
        var withWindow = FurniturePlacement.Propose(
            Room,
            [Photo("w3", Found("curtains", 0.4, 0.1, 0.25, 0.4, 0.6), Found("window", 0.42, 0.15, 0.2, 0.3, 0.6))],
            catalogue);

        var window = proposal.Openings.Should().ContainSingle().Subject;
        window.Type.Should().Be("window");
        window.WallId.Should().Be("w3");
        window.Suggested.Should().BeFalse();
        window.BehindCurtains.Should().BeTrue();
        window.WidthMm.Should().Be(1400, "as wide as the curtains placed");
        window.SillMm.Should().Be(FurniturePlacement.WindowSillMm);
        var item = proposal.Items.Single(i => i.Label == "curtains");
        (window.OffsetMm + (window.WidthMm / 2)).Should().BeCloseTo(item.AlongMm, 10);
        withWindow.Openings.Should().ContainSingle().Which.BehindCurtains.Should().BeFalse();
    }

    [Fact]
    public void Overlapping_boxes_of_one_model_on_a_wall_become_as_many_as_fit()
    {
        // A wardrobe's three doors found as three wardrobes, 750 mm apart (centres 4125, 3375 and 2625 mm along w1):
        // 940 mm models would overlap.
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("wardrobe", 0.1, 0.1, 0.15, 0.8, 0.5), Found("wardrobe", 0.25, 0.1, 0.15, 0.8, 0.7), Found("wardrobe", 0.4, 0.1, 0.15, 0.8, 0.6))],
            Catalogue);

        var wardrobes = proposal.Items.Where(i => i.Label == "wardrobe").OrderBy(i => i.AlongMm).ToList();
        wardrobes.Should().HaveCount(2, "the three boxes cover 2440 mm, room for two 940 mm wardrobes");
        (wardrobes[1].AlongMm - wardrobes[0].AlongMm).Should().Be(940, "side by side, not overlapping");
        wardrobes.Should().OnlyContain(w => w.Score == 0.7 && w.Sightings == 3);
        wardrobes.Select(w => w.Id).Should().OnlyHaveUniqueItems();
        ((wardrobes[0].AlongMm + wardrobes[1].AlongMm) / 2).Should().BeCloseTo(3375, 1, "centred on the span the boxes covered");
    }

    [Fact]
    public void Same_model_items_apart_on_a_wall_are_not_collapsed()
    {
        var proposal = FurniturePlacement.Propose(
            Room,
            [Photo("w1", Found("wardrobe", 0.05, 0.1, 0.15, 0.8, 0.5), Found("wardrobe", 0.6, 0.1, 0.15, 0.8, 0.7))],
            Catalogue);

        proposal.Items.Where(i => i.Label == "wardrobe").Should().HaveCount(2);
    }

    [Fact]
    public void Openings_that_would_overlap_are_dropped()
    {
        var withDoor = Room with { Openings = [RoomShapes.Door("d1", "w3", 1000, 900)] };

        var proposal = FurniturePlacement.Propose(withDoor, [Photo("w3", Found("window", 0.55, 0.2, 0.2, 0.3))], Catalogue);

        proposal.Openings.Should().BeEmpty("w3 from 1000 to 1900 mm is already a door");
    }

    [Fact]
    public void Placing_an_alternative_reuses_the_point_on_the_wall()
    {
        var walls = WallFrame.All(Room);

        var (position, rotation, dimensions) = FurniturePlacement.Place(walls["w4"], 1000, 0, SingleBed);

        // w4 runs from (0, 4000) down to (0, 0); 1 m along is y = 3000; the bed's head is against the wall.
        position.Should().Be(new Spacecraft.Domain.Scenes.ScenePosition(1000 + FurniturePlacement.WallGapMm, 3000, 0));
        rotation.Should().Be(90);
        dimensions.W.Should().Be(1020);
    }

    [Fact]
    public void A_proposal_round_trips_through_its_stored_json()
    {
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("bed", 0.3, 0.6, 0.32, 0.25), Found("door", 0.7, 0.1, 0.17, 0.8))], Catalogue);

        var json = ReconstructionDocuments.Serialize(proposal);
        var read = ReconstructionDocuments.Read<Proposal>(json);

        JsonSerializer.Serialize(read, ReconstructionDocuments.Options).Should().Be(json);
        json.Should().Contain("\"label\":\"bed\"");
    }

    // An L: the 5 m x 4 m rectangle without its far 2 m x 1.5 m corner. Walls: w1 y = 0, w2 x = 5000 (to y 2500),
    // w3 y = 2500 (x 5000..3000), w4 x = 3000 (to y 4000), w5 y = 4000, w6 x = 0.
    private static readonly RoomGeometry LRoom = RoomGeometryJson.Validate(RoomShapes.LShape(5000, 4000, 2000, 1500, 2600)).Geometry!;

    [Fact]
    public void In_an_L_shaped_room_free_standing_items_are_measured_straight_out_from_their_wall()
    {
        // Seen from w1 at x = 4000 the room is only 2.5 m deep; the far corner of the L is 4 m away but not in front.
        var near = FurniturePlacement.Propose(LRoom, [Photo("w1", Found("coffee table", 0.1, 0.75, 0.2, 0.25))], Catalogue).Items.Single();

        near.AlongMm.Should().Be(4000);
        near.ExtraMm.Should().Be((2500 / 2) - (670 / 2) - FurniturePlacement.WallGapMm);
        near.Position.Y.Should().BeLessThan(2500 - (670 / 2));
    }

    [Fact]
    public void A_wide_item_steps_back_until_it_is_clear_of_the_inside_corner()
    {
        var w1 = WallFrame.All(LRoom)["w1"];
        w1.DepthAt(2900).Should().BeApproximately(4000, 1, "the line out from x = 2900 passes the inside corner at x = 3000");

        var (position, _, _) = FurniturePlacement.Place(w1, 2900, 5000, CoffeeTable);

        // 1100 wide, so at x = 2900 it reaches x = 3450: inside only where y + 335 <= 2500.
        position.Y.Should().BeLessThanOrEqualTo(2500 - 335);
        position.Y.Should().BeGreaterThan(2500 - 335 - FurniturePlacement.FootprintStepMm);
        w1.FootprintInside(2900, position.Y, 1100, 670).Should().BeTrue();
        w1.FootprintInside(2900, 3500, 1100, 670).Should().BeFalse();
    }

    [Fact]
    public void Items_against_a_short_inner_wall_face_into_the_room()
    {
        var item = FurniturePlacement.Propose(LRoom, [Photo("w3", Found("wardrobe", 0.4, 0.1, 0.2, 0.8))], Catalogue).Items.Single();

        item.RotationDeg.Should().Be(0, "w3 runs towards -x, so the room is on its -y side");
        item.Position.Y.Should().BeCloseTo(2500 - 315, 1);
        item.Position.X.Should().BeInRange(3000, 5000);
    }
}
