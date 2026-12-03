using System.Net;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Persistence.Seed;

namespace Spacecraft.Api.IntegrationTests.Projects;

[Collection(DatabaseTests.Name)]
public sealed class ProjectTests(SqlServerFixture db)
{
    private const string Projects = "/api/v1/projects";
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Projects_are_created_listed_read_and_updated()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);

        using var created = await user.Send(HttpMethod.Post, Projects, new CreateProjectRequest("  Our flat  ", ProjectType.House, "Two bedrooms", null));
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var project = await created.ReadAsync<ProjectResponse>();
        created.Headers.Location!.ToString().Should().Be($"{Projects}/{project.Id}");
        created.Headers.ETag!.Tag.Should().Be($"\"{project.Version}\"");
        created.Headers.CacheControl!.NoStore.Should().BeTrue("project responses contain personal data and signed photo URLs");
        project.Name.Should().Be("Our flat");
        project.RoomCount.Should().Be(0);
        project.DeletedAt.Should().BeNull();

        var second = await user.CreateProjectAsync(ProjectType.Room, "Studio");
        second.RoomCount.Should().Be(1, "a single-room project starts with its room");

        using var list = await user.Get(Projects);
        var page = await list.ReadAsync<PagedResponse<ProjectResponse>>();
        page.TotalCount.Should().Be(2);
        page.Items.Select(p => p.Id).Should().Equal([second.Id, project.Id], "the default order is most recently updated first");

        using var byName = await user.Get($"{Projects}?sort=name");
        (await byName.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Select(p => p.Name).Should().Equal("Our flat", "Studio");

        using var houses = await user.Get($"{Projects}?type=HOUSE&search=flat");
        (await houses.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().ContainSingle().Which.Id.Should().Be(project.Id);

        using var updated = await user.SendWithIfMatch(HttpMethod.Put, $"{Projects}/{project.Id}", new UpdateProjectRequest("Our new flat", ProjectType.House, null), project.Version);
        updated.StatusCode.Should().Be(HttpStatusCode.OK);
        var after = await updated.ReadAsync<ProjectResponse>();
        after.Name.Should().Be("Our new flat");
        after.Description.Should().BeNull();

        using var stale = await user.SendWithIfMatch(HttpMethod.Put, $"{Projects}/{project.Id}", new UpdateProjectRequest("Lost update", ProjectType.House, null), project.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        using var garbage = await user.SendWithIfMatch(HttpMethod.Put, $"{Projects}/{project.Id}", new UpdateProjectRequest("Lost update", ProjectType.House, null), "garbage");
        garbage.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
    }

    [Theory]
    [InlineData("", "name")]
    [InlineData("Bad\u0007name", "name")]
    [InlineData("Spoof‮txt.exe", "name")]
    public async Task Invalid_project_details_are_rejected_with_field_errors(string name, string field)
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);

        using var response = await user.Send(HttpMethod.Post, Projects, new CreateProjectRequest(name, ProjectType.House, null, null));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty(field, out _).Should().BeTrue();
    }

    [Theory]
    [InlineData("?type=7")]
    [InlineData("?type=garage")]
    public async Task Unknown_filters_are_rejected(string query)
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);

        using var response = await user.Get(Projects + query);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task A_room_project_holds_exactly_one_room()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.Room, "Bedroom");

        using var rooms = await user.Get($"{Projects}/{project.Id}/rooms");
        var room = (await rooms.ReadAsync<IReadOnlyList<RoomResponse>>()).Should().ContainSingle().Subject;
        room.Name.Should().Be("Bedroom");
        room.Geometry.Corners.Should().HaveCount(4);
        room.CeilingHeightMm.Should().Be(room.Geometry.CeilingHeightMm);

        using var second = await user.Send(HttpMethod.Post, $"{Projects}/{project.Id}/rooms", new CreateRoomRequest("Ensuite", 0, null));
        second.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await second.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("room_limit_reached");

        // Becoming a house lifts the limit; going back is refused while it has two rooms.
        var current = await GetProject(user, project.Id);
        (await user.SendWithIfMatch(HttpMethod.Put, $"{Projects}/{project.Id}", new UpdateProjectRequest("Bedroom", ProjectType.House, null), current.Version)).Dispose();
        await user.CreateRoomAsync(project.Id, "Ensuite");
        using var back = await user.Send(HttpMethod.Put, $"{Projects}/{project.Id}", new UpdateProjectRequest("Bedroom", ProjectType.Room, null));
        back.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await back.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("too_many_rooms_for_type");
    }

    [Fact]
    public async Task Rooms_can_start_from_an_active_template_only()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var galley = BuiltInTemplates.All.Single(t => t.Name == "Galley kitchen");
        var project = await user.CreateProjectAsync(ProjectType.Room, "Kitchen", galley.Id);

        using var rooms = await user.Get($"{Projects}/{project.Id}/rooms");
        var room = (await rooms.ReadAsync<IReadOnlyList<RoomResponse>>()).Single();
        room.TemplateId.Should().Be(galley.Id);
        Domain.Geometry.RoomGeometryJson.Serialize(room.Geometry).Should().Be(Domain.Geometry.RoomGeometryJson.Validate(galley.Geometry).CanonicalJson);

        using var unknown = await user.Send(HttpMethod.Post, Projects, new CreateProjectRequest("X", ProjectType.Room, null, Guid.NewGuid()));
        unknown.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await unknown.ReadProblemAsync()).GetProperty("errors").TryGetProperty("templateId", out _).Should().BeTrue();

        using var houseWithTemplate = await user.Send(HttpMethod.Post, Projects, new CreateProjectRequest("X", ProjectType.House, null, galley.Id));
        houseWithTemplate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Rooms_are_created_renamed_reordered_and_deleted()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync();
        var lounge = await user.CreateRoomAsync(project.Id, "Lounge");
        var kitchen = await user.CreateRoomAsync(project.Id, "Kitchen");
        var bedroom = await user.CreateRoomAsync(project.Id, "Bedroom", floorLevel: 1);
        lounge.SortOrder.Should().Be(0);
        kitchen.SortOrder.Should().Be(1);
        lounge.Geometry.Corners.Should().HaveCount(4, "a room without a template starts as a 3 m x 4 m rectangle");

        using var renamed = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/rooms/{kitchen.Id}", new UpdateRoomRequest("Galley kitchen", null), kitchen.Version);
        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        var renamedRoom = await renamed.ReadAsync<RoomResponse>();
        renamedRoom.Name.Should().Be("Galley kitchen");
        renamedRoom.FloorLevel.Should().Be(0);
        using var stale = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/rooms/{kitchen.Id}", new UpdateRoomRequest(null, 2), kitchen.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        using var empty = await user.Send(HttpMethod.Patch, $"/api/v1/rooms/{kitchen.Id}", new UpdateRoomRequest(null, null));
        empty.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var reordered = await user.Send(HttpMethod.Put, $"{Projects}/{project.Id}/rooms/order", new ReorderRoomsRequest([kitchen.Id, lounge.Id, bedroom.Id]));
        reordered.StatusCode.Should().Be(HttpStatusCode.OK);
        (await reordered.ReadAsync<IReadOnlyList<RoomResponse>>()).Select(r => r.Name).Should().Equal("Galley kitchen", "Lounge", "Bedroom");

        using var missing = await user.Send(HttpMethod.Put, $"{Projects}/{project.Id}/rooms/order", new ReorderRoomsRequest([kitchen.Id, lounge.Id]));
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var duplicate = await user.Send(HttpMethod.Put, $"{Projects}/{project.Id}/rooms/order", new ReorderRoomsRequest([kitchen.Id, kitchen.Id, bedroom.Id]));
        duplicate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var foreign = await user.Send(HttpMethod.Put, $"{Projects}/{project.Id}/rooms/order", new ReorderRoomsRequest([kitchen.Id, lounge.Id, Guid.NewGuid()]));
        foreign.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/rooms/{lounge.Id}");
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        using var gone = await user.Get($"/api/v1/rooms/{lounge.Id}");
        gone.StatusCode.Should().Be(HttpStatusCode.NotFound);
        var prefix = StorageKeys.RoomPrefix(user.Account.Id, project.Id, lounge.Id);
        (await Factory.WithDbAsync(d => d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix, _ct))).Should().BeTrue();
        (await GetProject(user, project.Id)).RoomCount.Should().Be(2);
    }

    [Fact]
    public async Task Deleted_projects_disappear_with_their_rooms_and_can_be_restored_for_30_days()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync();
        var room = await user.CreateRoomAsync(project.Id);
        var photo = await user.AddPhotoAsync(room.Id);

        using var deleted = await user.Send(HttpMethod.Delete, $"{Projects}/{project.Id}");
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);

        foreach (var path in new[] { $"{Projects}/{project.Id}", $"{Projects}/{project.Id}/rooms", $"/api/v1/rooms/{room.Id}", $"/api/v1/rooms/{room.Id}/photos", $"/api/v1/photos/{photo.Id}" })
        {
            using var response = await user.Get(path);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, path);
        }

        using var active = await user.Get(Projects);
        (await active.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().BeEmpty();
        using var trash = await user.Get($"{Projects}?deleted=true");
        var trashed = (await trash.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().ContainSingle().Subject;
        trashed.DeletedAt.Should().NotBeNull();
        trashed.RoomCount.Should().Be(1, "the recently deleted list shows what a restore brings back");
        trashed.PhotoCount.Should().Be(1);

        using var restored = await user.Send(HttpMethod.Post, $"{Projects}/{project.Id}/restore");
        restored.StatusCode.Should().Be(HttpStatusCode.OK);
        (await restored.ReadAsync<ProjectResponse>()).DeletedAt.Should().BeNull();
        using var photoBack = await user.Get($"/api/v1/photos/{photo.Id}");
        photoBack.StatusCode.Should().Be(HttpStatusCode.OK);

        // Past the window a project cannot come back (the purge job removes it).
        (await user.Send(HttpMethod.Delete, $"{Projects}/{project.Id}")).Dispose();
        await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().Where(p => p.Id == project.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct));
        using var tooLate = await user.Send(HttpMethod.Post, $"{Projects}/{project.Id}/restore");
        tooLate.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var trashLater = await user.Get($"{Projects}?deleted=true");
        (await trashLater.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().BeEmpty();
    }

    [Fact]
    public async Task Parallel_creates_cannot_exceed_the_project_limit()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await Factory.WithDbAsync(async d =>
        {
            for (var i = 0; i < ProjectRules.MaxProjectsPerUser - 1; i++)
            {
                d.Projects.Add(Project.Create(user.Account.Id, $"Seed {i}", ProjectType.House, null, DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });

        var responses = await Task.WhenAll(Enumerable.Range(0, 5).Select(i =>
            user.Send(HttpMethod.Post, Projects, new CreateProjectRequest($"Race {i}", ProjectType.House, null, null))));

        responses.Count(r => r.StatusCode == HttpStatusCode.Created).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(4);
        foreach (var response in responses)
        {
            response.Dispose();
        }

        (await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().CountAsync(p => p.OwnerId == user.Account.Id, _ct)))
            .Should().Be(ProjectRules.MaxProjectsPerUser);
    }

    [Fact]
    public async Task Parallel_creates_cannot_exceed_the_room_limit()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync();
        await Factory.WithDbAsync(async d =>
        {
            var row = await d.Projects.IgnoreQueryFilters().SingleAsync(p => p.Id == project.Id, _ct);
            var geometry = Domain.Geometry.RoomGeometryJson.Validate(RoomRules.DefaultGeometry());
            for (var i = 0; i < ProjectRules.MaxRoomsPerProject - 1; i++)
            {
                d.Rooms.Add(Room.Create(row, $"Seed {i}", 0, i, geometry, null, DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });

        var responses = await Task.WhenAll(Enumerable.Range(0, 4).Select(i =>
            user.Send(HttpMethod.Post, $"{Projects}/{project.Id}/rooms", new CreateRoomRequest($"Race {i}", 0, null))));

        responses.Count(r => r.StatusCode == HttpStatusCode.Created).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(3);
        foreach (var response in responses)
        {
            response.Dispose();
        }
    }

    [Fact]
    public async Task Project_routes_need_a_full_session()
    {
        using var anonymous = Factory.CreateClient();

        using var response = await anonymous.GetAsync(Projects, _ct);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    private static async Task<ProjectResponse> GetProject(SignedIn user, Guid id)
    {
        using var response = await user.Get($"{Projects}/{id}");
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return await response.ReadAsync<ProjectResponse>();
    }
}
