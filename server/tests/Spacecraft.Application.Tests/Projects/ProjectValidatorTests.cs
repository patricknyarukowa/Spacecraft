using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Application.Tests.Projects;

public sealed class ProjectValidatorTests
{
    [Fact]
    public void Valid_requests_pass()
    {
        new CreateProjectRequestValidator().Validate(new CreateProjectRequest("Flat", ProjectType.Room, "Notes\non two lines", Guid.NewGuid())).IsValid.Should().BeTrue();
        new UpdateProjectRequestValidator().Validate(new UpdateProjectRequest("Flat", ProjectType.House, null)).IsValid.Should().BeTrue();
        new CreateRoomRequestValidator().Validate(new CreateRoomRequest("Kitchen", -1, null)).IsValid.Should().BeTrue();
        new UpdateRoomRequestValidator().Validate(new UpdateRoomRequest(null, 2)).IsValid.Should().BeTrue();
        new ReorderRoomsRequestValidator().Validate(new ReorderRoomsRequest([Guid.NewGuid(), Guid.NewGuid()])).IsValid.Should().BeTrue();
        new UpdatePhotoRequestValidator().Validate(new UpdatePhotoRequest(null)).IsValid.Should().BeTrue();
        new ProjectQueryValidator().Validate(new ProjectQuery("flat", "room", "-name", null, 1, 10)).IsValid.Should().BeTrue();
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("Null\0byte")]
    [InlineData("Bidi‮name")]
    public void Unsafe_project_names_fail(string name)
    {
        var result = new CreateProjectRequestValidator().Validate(new CreateProjectRequest(name, ProjectType.House, null, null));

        result.Errors.Should().Contain(e => e.PropertyName == "Name");
    }

    [Fact]
    public void Lengths_and_types_are_checked()
    {
        var validator = new CreateProjectRequestValidator();
        validator.Validate(new CreateProjectRequest(new string('a', ProjectRules.NameMaxLength + 1), ProjectType.House, null, null)).IsValid.Should().BeFalse();
        validator.Validate(new CreateProjectRequest("A", ProjectType.House, new string('a', ProjectRules.DescriptionMaxLength + 1), null)).IsValid.Should().BeFalse();
        validator.Validate(new CreateProjectRequest("A", (ProjectType)42, null, null)).IsValid.Should().BeFalse();
        validator.Validate(new CreateProjectRequest("A", ProjectType.House, null, Guid.NewGuid())).Errors.Should().ContainSingle(e => e.PropertyName == "TemplateId");
    }

    [Theory]
    [InlineData("garage")]
    [InlineData("1")]
    [InlineData("room;drop")]
    public void Unknown_type_filters_fail(string type) =>
        new ProjectQueryValidator().Validate(new ProjectQuery(null, type, null, null, null, null)).IsValid.Should().BeFalse();

    [Fact]
    public void Room_requests_are_bounded()
    {
        new CreateRoomRequestValidator().Validate(new CreateRoomRequest("R", RoomRules.MaxFloorLevel + 1, null)).IsValid.Should().BeFalse();
        new CreateRoomRequestValidator().Validate(new CreateRoomRequest("", 0, null)).IsValid.Should().BeFalse();
        new UpdateRoomRequestValidator().Validate(new UpdateRoomRequest("", null)).IsValid.Should().BeFalse();

        var nothing = new UpdateRoomRequestValidator().Validate(new UpdateRoomRequest(null, null));
        nothing.Errors.Should().ContainSingle().Which.PropertyName.Should().Be("body", "the API groups errors by a non-empty property name");
    }

    [Fact]
    public void Reorder_lists_must_be_non_empty_distinct_and_bounded()
    {
        var validator = new ReorderRoomsRequestValidator();
        var id = Guid.NewGuid();
        validator.Validate(new ReorderRoomsRequest([])).IsValid.Should().BeFalse();
        validator.Validate(new ReorderRoomsRequest([id, id])).IsValid.Should().BeFalse();
        validator.Validate(new ReorderRoomsRequest([.. Enumerable.Range(0, ProjectRules.MaxRoomsPerProject + 1).Select(_ => Guid.NewGuid())])).IsValid.Should().BeFalse();
    }

    [Theory]
    [InlineData("w1", true)]
    [InlineData("W1", false)]
    [InlineData("", false)]
    [InlineData("<w1>", false)]
    [InlineData("averyveryverylongid", false)]
    public void Wall_tags_are_short_lowercase_ids(string tag, bool valid) =>
        new UpdatePhotoRequestValidator().Validate(new UpdatePhotoRequest(tag)).IsValid.Should().Be(valid);
}
