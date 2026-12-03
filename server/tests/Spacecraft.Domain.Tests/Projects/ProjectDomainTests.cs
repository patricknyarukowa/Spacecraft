using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Tests.Projects;

public sealed class ProjectDomainTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 3, 9, 0, 0, TimeSpan.Zero);
    private static readonly Guid Owner = new("0193a4f0-0000-7000-8000-0000000000aa");
    private static readonly string Sha = new('b', 64);

    private static RoomGeometryResult Geometry() => RoomGeometryJson.Validate(RoomRules.DefaultGeometry());

    [Fact]
    public void A_project_is_created_with_trimmed_details()
    {
        var project = Project.Create(Owner, "  Beach house ", ProjectType.House, "  ", Now);

        project.Name.Should().Be("Beach house");
        project.Description.Should().BeNull();
        project.OwnerId.Should().Be(Owner);
        project.CreatedAt.Should().Be(Now);
        project.UpdatedAt.Should().Be(Now);
        project.IsDeleted.Should().BeFalse();
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("Tab\tname")]
    [InlineData("Bidi\u202Ename")]
    public void Unsafe_or_empty_names_are_refused(string name) =>
        FluentActions.Invoking(() => Project.Create(Owner, name, ProjectType.House, null, Now)).Should().Throw<ArgumentException>();

    [Fact]
    public void Names_and_descriptions_have_length_limits()
    {
        FluentActions.Invoking(() => Project.Create(Owner, new string('a', ProjectRules.NameMaxLength + 1), ProjectType.House, null, Now))
            .Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => Project.Create(Owner, "Ok", ProjectType.House, new string('a', ProjectRules.DescriptionMaxLength + 1), Now))
            .Should().Throw<ArgumentException>();
        Project.Create(Owner, "Ok", ProjectType.House, "Line one\r\nLine two", Now).Description.Should().Contain("\n");
    }

    [Fact]
    public void A_project_needs_an_owner_and_a_known_type()
    {
        FluentActions.Invoking(() => Project.Create(Guid.Empty, "X", ProjectType.House, null, Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => Project.Create(Owner, "X", (ProjectType)9, null, Now)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Fact]
    public void A_room_project_cannot_become_one_with_too_many_rooms()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);

        FluentActions.Invoking(() => project.Update("X", ProjectType.Room, null, roomCount: 2, Now)).Should().Throw<InvalidOperationException>();
        project.Update("Y", ProjectType.Room, "d", roomCount: 1, Now.AddMinutes(1));
        project.Type.Should().Be(ProjectType.Room);
        project.UpdatedAt.Should().Be(Now.AddMinutes(1));
        ProjectRules.MaxRoomsFor(ProjectType.Room).Should().Be(1);
        ProjectRules.MaxRoomsFor(ProjectType.House).Should().Be(ProjectRules.MaxRoomsPerProject);
    }

    [Fact]
    public void Soft_delete_can_be_undone_within_30_days_only()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);
        project.Restore(Now).Should().BeTrue("restoring a live project is a no-op");

        project.SoftDelete(Now);
        project.SoftDelete(Now.AddDays(1));
        project.DeletedAt.Should().Be(Now, "deleting twice keeps the first time");
        project.Restore(Now.AddDays(30)).Should().BeTrue();
        project.IsDeleted.Should().BeFalse();

        project.SoftDelete(Now);
        project.Restore(Now.AddDays(30).AddSeconds(1)).Should().BeFalse();
        project.IsDeleted.Should().BeTrue();
    }

    [Fact]
    public void Rooms_take_their_owner_from_the_project_and_validate_input()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);

        var room = Room.Create(project, " Kitchen ", 1, 3, Geometry(), null, Now);

        room.OwnerId.Should().Be(Owner);
        room.ProjectId.Should().Be(project.Id);
        room.Name.Should().Be("Kitchen");
        room.GeometrySchemaVersion.Should().Be(RoomGeometryLimits.SchemaVersion);
        room.Geometry().Walls.Should().HaveCount(4);
        room.HasWall(room.Geometry().Walls[0].Id).Should().BeTrue();
        room.HasWall("w99").Should().BeFalse();

        FluentActions.Invoking(() => room.Rename("X", RoomRules.MaxFloorLevel + 1, Now)).Should().Throw<ArgumentOutOfRangeException>();
        FluentActions.Invoking(() => room.Rename("X", RoomRules.MinFloorLevel - 1, Now)).Should().Throw<ArgumentOutOfRangeException>();
        FluentActions.Invoking(() => room.MoveTo(-1, Now)).Should().Throw<ArgumentOutOfRangeException>();
        room.MoveTo(3, Now.AddHours(1));
        room.UpdatedAt.Should().Be(Now, "moving to the same position changes nothing");
        room.MoveTo(0, Now.AddHours(1));
        room.SortOrder.Should().Be(0);
    }

    [Fact]
    public void Rooms_refuse_invalid_geometry_and_deleted_projects()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);

        FluentActions.Invoking(() => Room.Create(project, "R", 0, 0, RoomGeometryResult.Invalid("bad"), null, Now)).Should().Throw<ArgumentException>();
        project.SoftDelete(Now);
        FluentActions.Invoking(() => Room.Create(project, "R", 0, 0, Geometry(), null, Now)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void Photos_live_under_the_owners_prefix_with_a_sanitised_display_name()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);
        var room = Room.Create(project, "R", 0, 0, Geometry(), null, Now);
        var id = Photo.NewId(Now);

        var photo = Photo.Create(id, room, project.Id, "C:\\fakepath\\IMG_0001.HEIC", 1234, 4000, 3000, Sha.ToUpperInvariant(), Now);

        photo.OwnerId.Should().Be(Owner);
        photo.StorageKey.Should().Be($"users/{Owner:D}/projects/{project.Id:D}/rooms/{room.Id:D}/photos/{id:D}/main.webp");
        photo.ThumbnailKey.Should().EndWith($"/photos/{id:D}/thumb.webp");
        photo.StoragePrefix.Should().Be(StorageKeys.PhotoPrefix(Owner, project.Id, room.Id, id));
        StorageKeys.IsValid(photo.StorageKey).Should().BeTrue();
        StorageKeys.IsPublic(photo.StorageKey).Should().BeFalse("room photos are private");
        photo.OriginalFileName.Should().Be("IMG_0001.HEIC");
        photo.Sha256.Should().Be(Sha);
        photo.ContentType.Should().Be("image/webp");
    }

    [Fact]
    public void Photo_creation_checks_its_inputs()
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);
        var room = Room.Create(project, "R", 0, 0, Geometry(), null, Now);

        FluentActions.Invoking(() => Photo.Create(Guid.NewGuid(), room, Guid.NewGuid(), "a.jpg", 1, 1, 1, Sha, Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => Photo.Create(Guid.NewGuid(), room, project.Id, "a.jpg", 1, 1, 1, "xyz", Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => Photo.Create(Guid.NewGuid(), room, project.Id, "a.jpg", 0, 1, 1, Sha, Now)).Should().Throw<ArgumentOutOfRangeException>();
    }

    [Theory]
    [InlineData("w1", true)]
    [InlineData("abc123", true)]
    [InlineData("W1", false)]
    [InlineData("", false)]
    [InlineData("w-1", false)]
    [InlineData("seventeen-chars-x", false)]
    public void Wall_tags_are_short_lowercase_ids(string tag, bool valid)
    {
        var project = Project.Create(Owner, "X", ProjectType.House, null, Now);
        var photo = Photo.Create(Guid.NewGuid(), Room.Create(project, "R", 0, 0, Geometry(), null, Now), project.Id, "a.jpg", 1, 1, 1, Sha, Now);

        var act = () => photo.TagWall(tag);

        if (valid)
        {
            act();
            photo.WallTag.Should().Be(tag);
            photo.TagWall(null);
            photo.WallTag.Should().BeNull();
        }
        else
        {
            act.Should().Throw<ArgumentException>();
        }
    }

    [Theory]
    [InlineData(null, "photo")]
    [InlineData("   ", "photo")]
    [InlineData("../../etc/passwd", "passwd")]
    [InlineData("C:\\Users\\me\\Pictures\\lounge.jpg", "lounge.jpg")]
    [InlineData("evil\u202Egpj.exe", "evilgpj.exe")]
    [InlineData("a\u0000b\u001Fc.png", "abc.png")]
    [InlineData("  many    spaces  .jpg", "many spaces .jpg")]
    [InlineData("<script>alert(1)</script>.png", "script.png")] // the "/" in </script> is a path separator
    [InlineData("<b>bold</b>.png", "b.png")]
    [InlineData("a<b>c|d.png", "abcd.png")]
    [InlineData("...", "photo")]
    [InlineData("kitchen 😀.jpg", "kitchen 😀.jpg")]
    [InlineData("e\u0301te\u0301.jpg", "\u00E9t\u00E9.jpg")]
    public void Filenames_are_sanitised_for_display(string? input, string expected) => FileNames.Sanitise(input).Should().Be(expected);

    [Fact]
    public void Long_filenames_keep_their_extension_and_never_split_a_character()
    {
        var long1 = FileNames.Sanitise(new string('a', 150) + ".jpeg");
        long1.Should().HaveLength(FileNames.MaxLength).And.EndWith(".jpeg");

        // 99 ASCII characters then an emoji (two UTF-16 units) would split the pair at 100.
        var emoji = FileNames.Sanitise(new string('a', 99) + "😀😀");
        emoji.Should().Be(new string('a', 99));

        FileNames.Sanitise(new string('b', 140)).Should().HaveLength(FileNames.MaxLength);
    }

    [Fact]
    public void Text_rules_reject_bidi_controls()
    {
        TextRules.IsSafeLine("Plain").Should().BeTrue();
        TextRules.IsSafeLine("A\u2066B").Should().BeFalse();
        TextRules.IsSafeMultiline("A\nB").Should().BeTrue();
        TextRules.IsSafeMultiline("A\u200FB").Should().BeFalse();
        TextRules.OptionalText(null, 10, "x").Should().BeNull();
        FluentActions.Invoking(() => TextRules.OptionalText("a\u0007", 10, "x")).Should().Throw<ArgumentException>();
    }
}
