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

    private static readonly IReadOnlyList<CatalogueCandidate> Catalogue =
        [DoubleBed, SingleBed, BunkBed, Bedside, Wardrobe, CoffeeTable, Plant, Mirror, BaseCabinet, WallCabinet];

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
    public void Wall_mounted_items_take_their_catalogue_height()
    {
        var mirror = FurniturePlacement.Propose(Room, [Photo("w3", Found("mirror", 0.4, 0.2, 0.1, 0.2))], Catalogue).Items.Single();

        mirror.Position.ElevationMm.Should().Be(1000);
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
        var proposal = FurniturePlacement.Propose(Room, [Photo("w1", Found("fan", 0.4, 0.3, 0.1, 0.3, 0.55))], Catalogue);

        proposal.Items.Should().BeEmpty();
        proposal.NotInCatalogue.Should().ContainSingle().Which.Label.Should().Be("fan");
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
        window.SillMm.Should().Be(FurniturePlacement.WindowSillMm);

        var geometry = Room with
        {
            Openings = [.. proposal.Openings.Select(o => o.Type == "door"
            ? RoomShapes.Door(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm)
            : RoomShapes.Window(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm, o.SillMm))]
        };
        RoomGeometryJson.Validate(geometry).IsValid.Should().BeTrue();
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
}
