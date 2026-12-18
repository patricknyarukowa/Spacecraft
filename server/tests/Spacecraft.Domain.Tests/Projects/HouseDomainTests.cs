using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Domain.Tests.Projects;

/// <summary>House versions, a room's place in its house and a design's part of a version (PLAN section 20, ADR-141, ADR-142).</summary>
public sealed class HouseDomainTests
{
    private static readonly Guid Owner = Guid.NewGuid();
    private static readonly DateTimeOffset Now = new(2026, 12, 18, 9, 0, 0, TimeSpan.Zero);

    private static Project House() => Project.Create(Owner, "Beach house", ProjectType.House, null, Now);

    private static Room RoomOf(Project project) =>
        Room.Create(project, "Lounge", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, Now);

    [Fact]
    public void A_room_is_placed_on_its_floor_in_quarter_turns_within_the_plan_limits()
    {
        var room = RoomOf(House());

        room.PlaceInHouse(1, 4100, -2000, 270, Now);

        (room.FloorLevel, room.PlanXMm, room.PlanYMm, room.PlanRotationDeg).Should().Be((1, 4100, -2000, 270));
        FluentActions.Invoking(() => room.PlaceInHouse(0, 0, 0, 45, Now)).Should().Throw<ArgumentOutOfRangeException>();
        FluentActions.Invoking(() => room.PlaceInHouse(0, FloorPlanRules.MaxPlanCoordinateMm + 1, 0, 0, Now)).Should().Throw<ArgumentOutOfRangeException>();
        FluentActions.Invoking(() => room.PlaceInHouse(RoomRules.MaxFloorLevel + 1, 0, 0, 0, Now)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void A_new_version_has_the_default_outside_finishes_and_a_duplicate_copies_them()
    {
        var project = House();
        var current = HouseVersion.CreateCurrentState(project, Now);
        current.ReplaceFinishes(HouseJson.Validate(HouseRules.DefaultFinishes() with { OutsideWalls = new OutsideWallsFinish("#112233") }), Now);

        var copy = current.Duplicate("  Proposal A ", Now);

        current.IsCurrentState.Should().BeTrue();
        current.Name.Should().Be(DesignRules.CurrentStateName);
        copy.IsCurrentState.Should().BeFalse();
        copy.Name.Should().Be("Proposal A");
        copy.DuplicatedFromId.Should().Be(current.Id);
        copy.Finishes().OutsideWalls.Colour.Should().Be("#112233");
        HouseVersion.CreateProposal(project, "B", Now).Finishes().Should().BeEquivalentTo(HouseRules.DefaultFinishes());
    }

    [Fact]
    public void Only_validated_finishes_are_stored()
    {
        var version = HouseVersion.CreateCurrentState(House(), Now);

        FluentActions.Invoking(() => version.ReplaceFinishes(HouseFinishesResult.Invalid("no"), Now)).Should().Throw<ArgumentException>();
    }

    [Fact]
    public void A_design_joins_a_version_of_its_own_kind_and_takes_its_name()
    {
        var project = House();
        var room = RoomOf(project);
        var current = HouseVersion.CreateCurrentState(project, Now);
        var proposal = HouseVersion.CreateProposal(project, "Proposal A", Now);
        var first = Design.CreateCurrentState(room, Now);

        FluentActions.Invoking(() => first.AttachTo(proposal, Now)).Should().Throw<InvalidOperationException>();
        first.AttachTo(current, Now);
        var copy = first.CopyFor(proposal, Now);
        var blank = Design.BlankFor(room, proposal, Now);

        first.HouseVersionId.Should().Be(current.Id);
        copy.HouseVersionId.Should().Be(proposal.Id);
        copy.IsCurrentState.Should().BeFalse();
        copy.Name.Should().Be("Proposal A");
        copy.SceneJson.Should().Be(first.SceneJson);
        blank.HouseVersionId.Should().Be(proposal.Id);
        blank.Scene().Items.Should().BeEmpty();
        copy.Detach(Now);
        copy.HouseVersionId.Should().BeNull();
    }

    [Fact]
    public void A_layout_is_stored_only_when_valid_and_reads_back()
    {
        var project = House();
        var valid = HouseJson.Validate(new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2600)], [], []));

        var layout = HouseLayout.Create(project, valid, Now);

        layout.Layout().Floors.Should().ContainSingle().Which.HeightMm.Should().Be(2600);
        FluentActions.Invoking(() => layout.Replace(HouseLayoutResult.Invalid("no"), Now)).Should().Throw<ArgumentException>();
    }

    [Theory]
    [InlineData(0, "Ground floor")]
    [InlineData(1, "First floor")]
    [InlineData(9, "Ninth floor")]
    [InlineData(10, "Floor 10")]
    [InlineData(-1, "Basement")]
    [InlineData(-2, "Basement 2")]
    public void Floors_have_the_planner_engine_s_default_names(int level, string name) =>
        HouseRules.DefaultFloorName(level).Should().Be(name);

    [Fact]
    public void A_floor_is_its_tallest_ceiling_plus_the_slab_and_never_under_the_minimum()
    {
        HouseRules.DefaultFloorHeight([2200, 2300]).Should().Be(HouseRules.DefaultMinFloorHeightMm);
        HouseRules.DefaultFloorHeight([3000]).Should().Be(3000 + HouseRules.SlabMm);
        HouseRules.DefaultFloorHeight([]).Should().Be(HouseRules.DefaultMinFloorHeightMm);
        HouseRules.DefaultFloorHeight([9000]).Should().Be(HouseRules.MaxFloorHeightMm);
    }
}
