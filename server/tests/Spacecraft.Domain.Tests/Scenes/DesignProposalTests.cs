using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Tests.Scenes;

public sealed class DesignProposalTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 3, 9, 0, 0, TimeSpan.Zero);
    private static readonly Guid Lamp = new("0193a4f0-0000-7000-8000-00000000c002");

    private static Room NewRoom()
    {
        var project = Project.Create(Guid.NewGuid(), "Flat", ProjectType.House, null, Now);
        return Room.Create(project, "Lounge", 0, 0, RoomGeometryJson.Validate(RoomRules.DefaultGeometry()), null, Now);
    }

    [Fact]
    public void A_blank_proposal_is_the_room_as_it_is()
    {
        var room = NewRoom();

        var proposal = Design.CreateProposal(room, "  Proposal B ", Now);

        proposal.Name.Should().Be("Proposal B");
        proposal.IsCurrentState.Should().BeFalse();
        proposal.RoomId.Should().Be(room.Id);
        proposal.OwnerId.Should().Be(room.OwnerId);
        proposal.DuplicatedFromId.Should().BeNull();
        proposal.Scene().Should().BeEquivalentTo(SceneLimits.Empty());
    }

    [Fact]
    public void A_duplicate_copies_the_scene_and_remembers_its_source()
    {
        var current = Design.CreateCurrentState(NewRoom(), Now);
        var item = new SceneItem("i1", Lamp, null, new ScenePosition(500, 500, 0), 90, new SceneDimensions(400, 400, 1600), true);
        current.ReplaceScene(SceneDocumentJson.Validate(SceneLimits.Empty() with { Items = [item] }, _ => new CatalogueBounds(400, 400, 1600, 0.5m, 2m, [])), Now);

        var later = Now.AddHours(1);
        var copy = current.Duplicate("Proposal A", later);

        copy.Id.Should().NotBe(current.Id);
        copy.IsCurrentState.Should().BeFalse("only one design per room is the current state");
        copy.DuplicatedFromId.Should().Be(current.Id);
        copy.RoomId.Should().Be(current.RoomId);
        copy.OwnerId.Should().Be(current.OwnerId);
        copy.SceneJson.Should().Be(current.SceneJson);
        copy.CreatedAt.Should().Be(later);
        copy.Scene().Items.Should().ContainSingle().Which.Locked.Should().BeTrue();
    }

    [Fact]
    public void Names_follow_the_shared_text_rules()
    {
        var design = Design.CreateCurrentState(NewRoom(), Now);

        design.Rename(" Before the move ", Now.AddMinutes(1));
        design.Name.Should().Be("Before the move");
        design.UpdatedAt.Should().Be(Now.AddMinutes(1));

        foreach (var bad in new[] { "", "  ", new string('x', DesignRules.NameMaxLength + 1) })
        {
            FluentActions.Invoking(() => design.Rename(bad, Now)).Should().Throw<ArgumentException>();
            FluentActions.Invoking(() => design.Duplicate(bad, Now)).Should().Throw<ArgumentException>();
            FluentActions.Invoking(() => Design.CreateProposal(NewRoom(), bad, Now)).Should().Throw<ArgumentException>();
        }
    }

    [Fact]
    public void A_thumbnail_belongs_to_its_design_and_owner_and_can_be_replaced()
    {
        var design = Design.CreateCurrentState(NewRoom(), Now);

        var thumbnail = DesignThumbnail.Create(design, "users/a/thumb-1.webp", 512, 320, Now);
        thumbnail.DesignId.Should().Be(design.Id);
        thumbnail.OwnerId.Should().Be(design.OwnerId);

        thumbnail.Replace("users/a/thumb-2.webp", 512, 288, Now.AddMinutes(3));
        thumbnail.StorageKey.Should().Be("users/a/thumb-2.webp");
        thumbnail.Height.Should().Be(288);
        thumbnail.RenderedAt.Should().Be(Now.AddMinutes(3));
    }

    [Fact]
    public void Design_files_sit_under_the_room_so_room_and_project_deletes_remove_them()
    {
        var owner = Guid.NewGuid();
        var project = Guid.NewGuid();
        var room = Guid.NewGuid();
        var design = Guid.NewGuid();
        var sha = new string('a', 64);

        var key = StorageKeys.DesignThumbnail(owner, project, room, design, sha);

        key.Should().StartWith(StorageKeys.RoomPrefix(owner, project, room));
        key.Should().StartWith(StorageKeys.DesignPrefix(owner, project, room, design));
        key.Should().EndWith($"thumb-{new string('a', 32)}.webp");
        StorageKeys.IsValid(key).Should().BeTrue();
        FluentActions.Invoking(() => StorageKeys.DesignThumbnail(owner, project, room, design, "not-a-hash")).Should().Throw<ArgumentException>();
    }
}
