using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// New ways to start (PLAN 19; ADR-137 to ADR-139): floor-plan images through the photo pipeline, the traced draft,
/// rooms created from a trace all or none, and a project or room created with its first design. Another user's ids are
/// covered by <see cref="OwnershipMatrixTests"/>.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class FloorPlanTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    // ---- Upload ----

    [Fact]
    public async Task Plans_need_current_photo_consent()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync();

        using var refused = await user.UploadFloorPlanAsync(project.Id, TestFiles.Png(400, 300));

        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await refused.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");
        FilesUnder(StorageKeys.ProjectPrefix(user.Account.Id, project.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task Plans_keep_more_detail_than_photos_and_are_served_through_signed_urls()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();

        // Wider than a photo may be (4096 px), within a plan's 6000 px.
        using var response = await user.UploadFloorPlanAsync(project.Id, TestFiles.Png(5000, 2500), "..\\Our house‮gnp.png");

        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        var plan = await response.ReadAsync<FloorPlanResponse>();
        response.Headers.Location!.ToString().Should().Be($"/api/v1/floor-plans/{plan.Id}");
        (plan.Width, plan.Height).Should().Be((5000, 2500), "plans are drawings with fine lines, so they keep up to 6000 px");
        plan.OriginalFileName.Should().Be("Our housegnp.png");
        plan.Scale.Should().BeNull();
        plan.MmPerPixel.Should().BeNull();
        plan.Draft.Should().BeEquivalentTo(FloorPlanDraft.Empty());
        plan.RoomCount.Should().Be(0);
        plan.UrlsExpireAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(5), TimeSpan.FromMinutes(1));

        using var anonymous = Factory.CreateClient();
        using var main = await anonymous.GetAsync(plan.Url, _ct);
        main.StatusCode.Should().Be(HttpStatusCode.OK);
        main.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        using var thumbnail = await anonymous.GetAsync(plan.ThumbnailUrl, _ct);
        thumbnail.StatusCode.Should().Be(HttpStatusCode.OK);
        FilesUnder(StorageKeys.FloorPlanPrefix(user.Account.Id, project.Id, plan.Id)).Should().HaveCount(2);

        (await user.GetAsync<IReadOnlyList<FloorPlanResponse>>($"/api/v1/projects/{project.Id}/floor-plans")).Should().ContainSingle().Which.Id.Should().Be(plan.Id);
    }

    public static TheoryData<string, byte[], string> HostileFiles() => new()
    {
        { "pdf", System.Text.Encoding.ASCII.GetBytes("%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n"), UploadErrors.UnsupportedType },
        { "svg", TestFiles.Svg(), UploadErrors.UnsupportedType },
        { "bomb", TestFiles.PngBomb(), UploadErrors.DimensionsTooLarge },
        { "truncated", TestFiles.TruncatedJpeg(), UploadErrors.Corrupt },
    };

    [Theory]
    [MemberData(nameof(HostileFiles))]
    public async Task Pdfs_and_hostile_files_are_refused(string name, byte[] content, string expected)
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();

        // Named and labelled as a PNG: the server goes by the bytes.
        using var response = await user.UploadFloorPlanAsync(project.Id, content, name + ".png", "image/png");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be(expected);
        FilesUnder(StorageKeys.ProjectPrefix(user.Account.Id, project.Id)).Should().BeEmpty();
        (await Factory.WithDbAsync(d => d.FloorPlans.IgnoreQueryFilters().CountAsync(p => p.ProjectId == project.Id, _ct))).Should().Be(0);
    }

    [Fact]
    public async Task Parallel_uploads_cannot_exceed_the_plan_limit()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        await Factory.WithDbAsync(async d =>
        {
            var row = await d.Projects.IgnoreQueryFilters().SingleAsync(p => p.Id == project.Id, _ct);
            for (var i = 0; i < FloorPlanRules.MaxPlansPerProject - 1; i++)
            {
                d.FloorPlans.Add(FloorPlan.Create(FloorPlan.NewId(DateTimeOffset.UtcNow), row, "seed.png", 10, 4, 4, new string('a', 64), DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });

        var image = TestFiles.Png(64, 48);
        var responses = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => user.UploadFloorPlanAsync(project.Id, image)));

        responses.Count(r => r.StatusCode == HttpStatusCode.Created).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(3);
        foreach (var response in responses)
        {
            response.Dispose();
        }

        (await Factory.WithDbAsync(d => d.FloorPlans.IgnoreQueryFilters().CountAsync(p => p.ProjectId == project.Id, _ct))).Should().Be(FloorPlanRules.MaxPlansPerProject);
        FilesUnder(StorageKeys.ProjectPrefix(user.Account.Id, project.Id)).Should().HaveCount(2, "the losers' files were removed straight away");
    }

    // ---- Scale, turn and draft ----

    [Fact]
    public async Task The_draft_saves_with_the_loaded_version_and_round_trips()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        var draft = new FloorPlanDraft(1,
        [
            new TracedRoomDraft("r1", "Kitchen", [new(100, 100), new(400, 100), new(400, 300), new(100, 300)], [new DraftOpening(0, "door", 0.2, 0.45)]),
            new TracedRoomDraft("r2", "Living room", [new(400, 100), new(700, 100), new(700, 300), new(400, 300)], []),
        ]);
        var request = new UpdateFloorPlanRequest(new FloorPlanScaleDto(100, 100, 400, 100, 3000), 90, 1, draft);
        var path = $"/api/v1/floor-plans/{plan.Id}";

        using var blind = await user.Send(HttpMethod.Put, path, request);
        blind.StatusCode.Should().Be((HttpStatusCode)428);

        using var saved = await user.SendWithIfMatch(HttpMethod.Put, path, request, plan.Version);
        saved.StatusCode.Should().Be(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync(_ct));
        var after = await saved.ReadAsync<FloorPlanResponse>();
        after.MmPerPixel.Should().BeApproximately(10, 0.0001);
        (after.Rotation, after.FloorLevel).Should().Be((90, 1));
        after.Draft.Should().BeEquivalentTo(draft);
        after.Version.Should().NotBe(plan.Version);

        using var stale = await user.SendWithIfMatch(HttpMethod.Put, path, request with { Rotation = 180 }, plan.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);

        (await user.GetAsync<FloorPlanResponse>(path)).Draft.Should().BeEquivalentTo(draft);
    }

    public static TheoryData<string, UpdateFloorPlanRequest, string> BadUpdates() => new()
    {
        { "scale off the image", Update(new FloorPlanScaleDto(0, 0, 900, 0, 1000)), "scale" },
        { "scale line too short", Update(new FloorPlanScaleDto(10, 10, 20, 10, 1000)), "scale" },
        { "scale length too long", Update(new FloorPlanScaleDto(0, 0, 100, 0, 100_001)), "scale" },
        { "corner off the image", Update(draft: Draft(new TracedRoomDraft("r1", "Hall", [new(0, 0), new(801, 0), new(801, 10)], []))), "draft" },
        { "opening on no wall", Update(draft: Draft(new TracedRoomDraft("r1", "Hall", [new(0, 0), new(10, 0), new(10, 10)], [new DraftOpening(3, "door", 0, 0.5)]))), "draft" },
        { "unknown opening type", Update(draft: Draft(new TracedRoomDraft("r1", "Hall", [new(0, 0), new(10, 0), new(10, 10)], [new DraftOpening(0, "<script>", 0, 0.5)]))), "draft" },
        { "duplicate room ids", Update(draft: Draft(new TracedRoomDraft("r1", "A", [], []), new TracedRoomDraft("r1", "B", [], []))), "draft" },
        { "unsafe room name", Update(draft: Draft(new TracedRoomDraft("r1", "Hall‮gnp", [], []))), "draft" },
        { "future schema", Update(draft: new FloorPlanDraft(2, [])), "draft" },
        { "no room list", Update(draft: new FloorPlanDraft(1, null!)), "draft" },
        { "no corner list", Update(draft: Draft(new TracedRoomDraft("r1", "Hall", null!, []))), "draft" },
        { "too many rooms", Update(draft: new FloorPlanDraft(1, [.. Enumerable.Range(0, 51).Select(i => new TracedRoomDraft($"r{i}", "Room", [], []))])), "draft" },
    };

    [Theory]
    [MemberData(nameof(BadUpdates))]
    public async Task Scales_and_drafts_that_do_not_fit_the_image_are_refused(string name, UpdateFloorPlanRequest request, string field)
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);

        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/floor-plans/{plan.Id}", request, plan.Version);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest, name);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty(field, out _).Should().BeTrue(name);
        (await user.GetAsync<FloorPlanResponse>($"/api/v1/floor-plans/{plan.Id}")).Version.Should().Be(plan.Version);
    }

    /// <summary>The server stores its own serialisation of the draft, so extra fields are dropped, never stored or echoed.</summary>
    [Fact]
    public async Task Unknown_draft_fields_are_dropped()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/floor-plans/{plan.Id}")
        {
            Content = new StringContent(
                """{"scale":null,"rotation":0,"floorLevel":0,"draft":{"schemaVersion":1,"rooms":[{"id":"r1","name":"Hall","points":[],"openings":[],"note":"<script>"}],"script":"x"}}""",
                System.Text.Encoding.UTF8,
                "application/json"),
        };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", user.Token);
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{plan.Version}\"");

        using var response = await user.Client.SendAsync(request, _ct);

        var body = await response.Content.ReadAsStringAsync(_ct);
        response.StatusCode.Should().Be(HttpStatusCode.OK, body);
        var stored = await Factory.WithDbAsync(d => d.FloorPlans.IgnoreQueryFilters().Where(p => p.Id == plan.Id).Select(p => p.DraftJson).SingleAsync(_ct));
        stored.Should().Be("""{"schemaVersion":1,"rooms":[{"id":"r1","name":"Hall","points":[],"openings":[]}]}""");

        // The API always sends the suggested flag; only the stored draft leaves it out when false (ADR-155).
        body.Should().Contain("\"suggested\":false").And.NotContain("note").And.NotContain("script");
    }

    // ---- Rooms traced from a plan ----

    [Fact]
    public async Task Traced_rooms_are_created_together_with_their_place_on_the_plan()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        var kitchen = RoomShapes.Rectangle(3000, 4000, 2600, [RoomShapes.Door("o1", "w1", 200)]);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms/batch", new CreateRoomsBatchRequest(plan.Id, 1,
        [
            new TracedRoomRequest("Kitchen", kitchen, 1000, 5000),
            new TracedRoomRequest("Living room", RoomShapes.LShape(5000, 4000, 2000, 1500), 4000, 5000),
        ]));

        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        var rooms = await response.ReadAsync<IReadOnlyList<RoomResponse>>();
        rooms.Select(r => (r.Name, r.FloorLevel, r.PlanXMm, r.PlanYMm, r.FloorPlanId)).Should().Equal(
            ("Kitchen", 1, 1000, 5000, plan.Id),
            ("Living room", 1, 4000, 5000, plan.Id));
        rooms[0].Geometry.Openings.Should().ContainSingle().Which.Type.Should().Be("door");
        rooms[0].CeilingHeightMm.Should().Be(2600);
        rooms.Should().OnlyContain(r => r.CurrentDesignId != null && r.DesignCount == 1);
        (await user.GetAsync<FloorPlanResponse>($"/api/v1/floor-plans/{plan.Id}")).RoomCount.Should().Be(2);
        (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{rooms[1].Id}")).PlanXMm.Should().Be(4000);
    }

    [Fact]
    public async Task One_bad_room_creates_none()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var square = RoomShapes.Rectangle(3000, 4000);

        // The same corners in a bow-tie order: the walls cross.
        var crossed = square with
        {
            Corners = [square.Corners[0], square.Corners[2], square.Corners[1], square.Corners[3]],
        };

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms/batch", new CreateRoomsBatchRequest(null, 0,
        [
            new TracedRoomRequest("Fine", RoomShapes.Rectangle(3000, 4000), 0, 0),
            new TracedRoomRequest("Crossed", crossed, 0, 0),
        ]));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty("rooms[1].geometry", out _).Should().BeTrue();
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().CountAsync(r => r.ProjectId == project.Id, _ct))).Should().Be(0);
    }

    [Fact]
    public async Task A_trace_cannot_take_a_house_past_its_room_limit_even_in_parallel()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        await Factory.WithDbAsync(async d =>
        {
            var row = await d.Projects.IgnoreQueryFilters().SingleAsync(p => p.Id == project.Id, _ct);
            var geometry = RoomGeometryJson.Validate(RoomShapes.Rectangle(3000, 3000));
            for (var i = 0; i < ProjectRules.MaxRoomsPerProject - 3; i++)
            {
                d.Rooms.Add(Room.Create(row, $"Seed {i}", 0, i, geometry, null, DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });
        var batch = new CreateRoomsBatchRequest(null, 0, [.. Enumerable.Range(0, 2).Select(i => new TracedRoomRequest($"Traced {i}", RoomShapes.Rectangle(3000, 3000), 0, 0))]);

        var responses = await Task.WhenAll(Enumerable.Range(0, 3).Select(_ => user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms/batch", batch)));

        responses.Count(r => r.StatusCode == HttpStatusCode.Created).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(2);
        foreach (var response in responses)
        {
            response.Dispose();
        }

        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().CountAsync(r => r.ProjectId == project.Id, _ct))).Should().Be(ProjectRules.MaxRoomsPerProject - 1);
    }

    [Fact]
    public async Task A_single_room_project_takes_no_traced_rooms()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms/batch",
            new CreateRoomsBatchRequest(null, 0, [new TracedRoomRequest("Extra", RoomShapes.Rectangle(3000, 3000), 0, 0)]));

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("room_limit_reached");
    }

    [Fact]
    public async Task A_plan_from_another_project_cannot_be_named()
    {
        var user = await ConsentingUserAsync();
        var first = await user.CreateProjectAsync();
        var second = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(first.Id);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{second.Id}/rooms/batch",
            new CreateRoomsBatchRequest(plan.Id, 0, [new TracedRoomRequest("Hall", RoomShapes.Rectangle(3000, 3000), 0, 0)]));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty("floorPlanId", out _).Should().BeTrue();
    }

    [Fact]
    public async Task Batches_are_validated_before_anything_is_read()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var path = $"/api/v1/projects/{project.Id}/rooms/batch";

        using var empty = await user.Send(HttpMethod.Post, path, new CreateRoomsBatchRequest(null, 0, []));
        using var tooMany = await user.Send(HttpMethod.Post, path,
            new CreateRoomsBatchRequest(null, 0, [.. Enumerable.Range(0, ProjectRules.MaxRoomsPerProject + 1).Select(i => new TracedRoomRequest($"R{i}", RoomShapes.Rectangle(3000, 3000), 0, 0))]));
        using var farAway = await user.Send(HttpMethod.Post, path,
            new CreateRoomsBatchRequest(null, 0, [new TracedRoomRequest("Far", RoomShapes.Rectangle(3000, 3000), FloorPlanRules.MaxPlanCoordinateMm + 1, 0)]));
        using var badName = await user.Send(HttpMethod.Post, path,
            new CreateRoomsBatchRequest(null, 0, [new TracedRoomRequest("", RoomShapes.Rectangle(3000, 3000), 0, 0)]));

        foreach (var response in new[] { empty, tooMany, farAway, badName })
        {
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().CountAsync(r => r.ProjectId == project.Id, _ct))).Should().Be(0);
    }

    // ---- Deleting ----

    [Fact]
    public async Task Deleting_a_plan_keeps_its_rooms_and_their_places_and_removes_its_files()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        var room = await TraceOneAsync(user, project.Id, plan.Id);
        var prefix = StorageKeys.FloorPlanPrefix(user.Account.Id, project.Id, plan.Id);

        using var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/floor-plans/{plan.Id}");

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await user.Get($"/api/v1/floor-plans/{plan.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        var kept = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        (kept.FloorPlanId, kept.PlanXMm, kept.PlanYMm).Should().Be((null, 1000, 2000));
        (await Factory.WithDbAsync(d => d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix, _ct))).Should().BeTrue();
        await DrainOutboxAsync();
        FilesUnder(prefix).Should().BeEmpty();
    }

    [Fact]
    public async Task A_deleted_project_hides_its_plans_and_purging_it_removes_them()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        await TraceOneAsync(user, project.Id, plan.Id);

        (await user.Send(HttpMethod.Delete, $"/api/v1/projects/{project.Id}")).StatusCode.Should().Be(HttpStatusCode.NoContent);

        (await user.Get($"/api/v1/floor-plans/{plan.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await user.Get($"/api/v1/projects/{project.Id}/floor-plans")).StatusCode.Should().Be(HttpStatusCode.NotFound);

        await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().Where(p => p.Id == project.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct));
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var job = scope.ServiceProvider.GetRequiredService<Spacecraft.Infrastructure.Maintenance.SoftDeletePurgeJob>();
            (await job.RunAsync(_ct)).Should().BeGreaterThanOrEqualTo(1);
        }

        (await Factory.WithDbAsync(d => d.FloorPlans.IgnoreQueryFilters().AnyAsync(p => p.ProjectId == project.Id, _ct))).Should().BeFalse();
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().AnyAsync(r => r.ProjectId == project.Id, _ct))).Should().BeFalse();
        await DrainOutboxAsync();
        FilesUnder(StorageKeys.ProjectPrefix(user.Account.Id, project.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task Deleting_the_account_erases_plans_traced_rooms_and_files()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id);
        await TraceOneAsync(user, project.Id, plan.Id);

        using var deleted = await user.Send(HttpMethod.Delete, "/api/v1/account", new Application.Auth.DeleteAccountRequest(user.Account.Password));

        deleted.StatusCode.Should().Be(HttpStatusCode.Accepted);
        (await Factory.WithDbAsync(d => d.FloorPlans.IgnoreQueryFilters().AnyAsync(p => p.OwnerId == user.Account.Id, _ct))).Should().BeFalse();
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().AnyAsync(r => r.OwnerId == user.Account.Id, _ct))).Should().BeFalse();
        await DrainOutboxAsync();
        FilesUnder(StorageDeletion.UserPrefix(user.Account.Id)).Should().BeEmpty();
    }

    // ---- A project or room created with its first design (the room wizard) ----

    [Fact]
    public async Task A_project_can_start_with_a_furnished_room()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var item = await CatalogueItemAsync();
        var geometry = RoomShapes.Rectangle(4000, 5000, 2500, [RoomShapes.Door("o1", "w1", 100)]);
        var scene = SceneLimits.Empty() with
        {
            Finishes = SceneLimits.Empty().Finishes with { WallDefault = new WallFinish("paint", "#c9d3c2", "matte"), Floor = new FloorFinish("oak", 0) },
            Items = [new SceneItem("i1", item.Id, "Grey", new ScenePosition(2000, 4500, 0), 180, new SceneDimensions(2000, 900, 800), false)],
        };

        using var response = await user.Send(HttpMethod.Post, "/api/v1/projects",
            new CreateProjectRequest("Calm bedroom", ProjectType.Room, null, null, new NewRoomContent("Bedroom", geometry, scene)));

        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        var project = await response.ReadAsync<ProjectResponse>();
        using var roomsResponse = await user.Get($"/api/v1/projects/{project.Id}/rooms");
        var room = (await roomsResponse.ReadAsync<IReadOnlyList<RoomResponse>>()).Should().ContainSingle().Subject;
        room.Name.Should().Be("Bedroom");
        room.Geometry.Corners.Should().HaveCount(4);
        room.CeilingHeightMm.Should().Be(2500);
        var design = await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}");
        design.IsCurrentState.Should().BeTrue();
        design.Scene.Items.Should().ContainSingle().Which.CatalogueItemId.Should().Be(item.Id);
        design.Scene.Finishes.WallDefault.Colour.Should().Be("#C9D3C2", "colours are stored in one spelling");
    }

    [Fact]
    public async Task A_furnished_room_with_an_unknown_item_creates_nothing()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var name = "Wizard " + Guid.NewGuid().ToString("N")[..8];
        var scene = SceneLimits.Empty() with
        {
            Items = [new SceneItem("i1", Guid.NewGuid(), null, new ScenePosition(1000, 1000, 0), 0, new SceneDimensions(1000, 500, 800), false)],
        };

        using var response = await user.Send(HttpMethod.Post, "/api/v1/projects",
            new CreateProjectRequest(name, ProjectType.Room, null, null, new NewRoomContent(null, RoomShapes.Rectangle(3000, 3000), scene)));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty("scene", out _).Should().BeTrue();
        (await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().AnyAsync(p => p.Name == name, _ct))).Should().BeFalse();
    }

    [Fact]
    public async Task A_room_can_be_added_with_its_shape_and_design_but_not_with_a_template_too()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync();
        var item = await CatalogueItemAsync();
        var scene = SceneLimits.Empty() with
        {
            Items = [new SceneItem("i1", item.Id, null, new ScenePosition(1500, 1500, 0), 0, new SceneDimensions(2000, 900, 800), false)],
        };
        var geometry = RoomShapes.Rectangle(3500, 3500);

        using var both = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms", new CreateRoomRequest("Both", 0, Guid.NewGuid(), geometry, scene));
        both.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var sceneAlone = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms", new CreateRoomRequest("Scene", 0, null, null, scene));
        sceneAlone.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var created = await user.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms", new CreateRoomRequest("Study", 0, null, geometry, scene));
        created.StatusCode.Should().Be(HttpStatusCode.Created, await created.Content.ReadAsStringAsync(_ct));
        var room = await created.ReadAsync<RoomResponse>();
        room.PlanXMm.Should().BeNull();
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}")).Scene.Items.Should().ContainSingle();
    }

    // ---- Helpers ----

    private static UpdateFloorPlanRequest Update(FloorPlanScaleDto? scale = null, FloorPlanDraft? draft = null) =>
        new(scale, 0, 0, draft ?? FloorPlanDraft.Empty());

    private static FloorPlanDraft Draft(params TracedRoomDraft[] rooms) => new(1, rooms);

    // ---- Find rooms (PLAN 22.2) ----

    [Fact]
    public async Task Find_rooms_suggests_the_rooms_and_door_of_a_drawn_plan_and_saves_nothing()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        using var drawing = PlanDrawings.TwoRooms();
        var plan = await user.AddFloorPlanAsync(project.Id, drawing.Png());
        var scaled = await SetScaleAsync(user, plan, mmPerPixel: drawing.MmPerPx);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        var found = await response.ReadAsync<FindRoomsResponse>();
        found.Rooms.Should().HaveCount(2).And.OnlyContain(r => r.Suggested);
        (found.Doors, found.Windows, found.Passages).Should().Be((1, 0, 0));
        found.Rooms.Select(r => (r.Points.Max(p => p.X) - r.Points.Min(p => p.X)) * drawing.MmPerPx).Order()
            .Should().SatisfyRespectively(w => w.Should().BeApproximately(2830, 50), w => w.Should().BeApproximately(3830, 50));

        // Nothing was stored: the draft is still empty, at the same version.
        var after = await user.GetAsync<FloorPlanResponse>($"/api/v1/floor-plans/{plan.Id}");
        after.Draft.Rooms.Should().BeEmpty();
        after.Version.Should().Be(scaled.Version);

        // Kept through the ordinary save, flag and all.
        var request = new UpdateFloorPlanRequest(scaled.Scale, 0, 0, new FloorPlanDraft(1, found.Rooms));
        using var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/floor-plans/{plan.Id}", request, scaled.Version);
        saved.StatusCode.Should().Be(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync(_ct));
        (await saved.ReadAsync<FloorPlanResponse>()).Draft.Rooms.Should().BeEquivalentTo(found.Rooms);
    }

    [Fact]
    public async Task Find_rooms_needs_the_scale()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.TwoRooms().Png());

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("scale_required");
    }

    [Fact]
    public async Task Find_rooms_needs_the_current_photo_consent()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.BlankPng(200, 150));
        await SetScaleAsync(user, plan, mmPerPixel: 10);
        using (var withdraw = await user.Send(HttpMethod.Delete, "/api/v1/account/photo-consent"))
        {
            withdraw.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");

        // Consent to an older notice, from before finding rooms was described, is not enough either (ADR-156).
        using (var stale = await user.Send(HttpMethod.Post, "/api/v1/account/photo-consent", new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion - 1)))
        {
            stale.IsSuccessStatusCode.Should().BeFalse("only the current notice can be agreed to");
        }

        await user.GiveConsentAsync();
        using var again = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");
        again.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_page_with_nothing_drawn_finds_no_rooms()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.BlankPng());
        await SetScaleAsync(user, plan, mmPerPixel: 10);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var found = await response.ReadAsync<FindRoomsResponse>();
        found.Rooms.Should().BeEmpty();
        (found.Doors, found.Windows, found.Passages).Should().Be((0, 0, 0));
    }

    [Fact]
    public async Task Find_rooms_says_when_the_plan_image_is_missing()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.TwoRooms().Png());
        await SetScaleAsync(user, plan, mmPerPixel: 10);
        using (var scope = Factory.Services.CreateScope())
        {
            var stored = await scope.ServiceProvider.GetRequiredService<Spacecraft.Infrastructure.Persistence.AppDbContext>().FloorPlans
                .IgnoreQueryFilters().SingleAsync(p => p.Id == plan.Id, _ct);
            await scope.ServiceProvider.GetRequiredService<IFileStorage>().DeletePrefixAsync(stored.StoragePrefix, _ct);
        }

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("floor_plan_file_missing");
    }

    [Fact]
    public async Task Find_rooms_is_limited_per_user()
    {
        var user = await ConsentingUserAsync();
        var other = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.BlankPng(200, 150));
        await SetScaleAsync(user, plan, mmPerPixel: 10);
        var otherProject = await other.CreateProjectAsync();
        var otherPlan = await other.AddFloorPlanAsync(otherProject.Id, PlanDrawings.BlankPng(200, 150));
        await SetScaleAsync(other, otherPlan, mmPerPixel: 10);
        await using var limited = Factory.WithSettings(("RateLimits:FindRoomsPerHourPerUser", "2"));
        var mine = user with { Client = limited.CreateClient() };
        var theirs = other with { Client = limited.CreateClient() };

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i < 3; i++)
        {
            using var response = await mine.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");
            statuses.Add(response.StatusCode);
        }

        statuses.Should().Equal(HttpStatusCode.OK, HttpStatusCode.OK, HttpStatusCode.TooManyRequests);
        using var someoneElse = await theirs.Send(HttpMethod.Post, $"/api/v1/floor-plans/{otherPlan.Id}/find-rooms");
        someoneElse.StatusCode.Should().Be(HttpStatusCode.OK, "the limit is per user");
    }

    [Fact]
    public async Task Find_rooms_says_the_server_is_busy_when_every_slot_is_taken()
    {
        var user = await ConsentingUserAsync();
        var project = await user.CreateProjectAsync();
        var plan = await user.AddFloorPlanAsync(project.Id, PlanDrawings.BlankPng(200, 150));
        await SetScaleAsync(user, plan, mmPerPixel: 10);
        await using var narrow = Factory.WithSettings(("PlanRecognition:MaxConcurrent", "1"), ("PlanRecognition:WaitSeconds", "0"));
        var caller = user with { Client = narrow.CreateClient() };
        var gate = narrow.Services.GetRequiredService<Spacecraft.Infrastructure.Projects.PlanRecognition.PlanRecognitionGate>();

        (await gate.EnterAsync(_ct)).Should().BeTrue();
        try
        {
            using var busy = await caller.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");
            busy.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
            (await busy.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("too_many_requests");
        }
        finally
        {
            gate.Release();
        }

        using var free = await caller.Send(HttpMethod.Post, $"/api/v1/floor-plans/{plan.Id}/find-rooms");
        free.StatusCode.Should().Be(HttpStatusCode.OK, "the slot was given back");
    }

    private static async Task<FloorPlanResponse> SetScaleAsync(SignedIn user, FloorPlanResponse plan, double mmPerPixel)
    {
        var request = new UpdateFloorPlanRequest(new FloorPlanScaleDto(0, 0, 100, 0, (int)Math.Round(100 * mmPerPixel)), 0, 0, FloorPlanDraft.Empty());
        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/floor-plans/{plan.Id}", request, plan.Version);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        return await response.ReadAsync<FloorPlanResponse>();
    }

    private async Task<SignedIn> ConsentingUserAsync()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        return user;
    }

    private async Task<RoomResponse> TraceOneAsync(SignedIn user, Guid projectId, Guid planId)
    {
        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{projectId}/rooms/batch",
            new CreateRoomsBatchRequest(planId, 0, [new TracedRoomRequest("Traced hall", RoomShapes.Rectangle(2000, 3000), 1000, 2000)]));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return (await response.ReadAsync<IReadOnlyList<RoomResponse>>()).Single();
    }

    private async Task<CatalogueItemResponse> CatalogueItemAsync()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        using var response = await admin.Send(HttpMethod.Post, "/api/v1/admin/catalogue/items",
            new CatalogueItemRequest("Sofa " + Guid.NewGuid().ToString("N")[..8], CatalogueCategory.Living, 2000, 900, 800, 0.5m, 2m,
                [new CatalogueVariantDto("Grey", "#A1B2C3")], "CC0-1.0", null, null));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<CatalogueItemResponse>();
    }

    private List<string> FilesUnder(string prefix)
    {
        var directory = Path.Combine(Factory.StorageRoot, prefix.TrimEnd('/').Replace('/', Path.DirectorySeparatorChar));
        return Directory.Exists(directory) ? [.. Directory.EnumerateFiles(directory, "*", SearchOption.AllDirectories)] : [];
    }

    private async Task DrainOutboxAsync()
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        var processor = scope.ServiceProvider.GetRequiredService<StorageDeletionProcessor>();
        while (await processor.ProcessBatchAsync(_ct) > 0)
        {
            // Keep going until nothing is due.
        }
    }
}
