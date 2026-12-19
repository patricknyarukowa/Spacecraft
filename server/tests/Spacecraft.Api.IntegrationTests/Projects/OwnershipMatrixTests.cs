using System.Net;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Horizontal privilege escalation (IDOR, CLAUDE.md section 7 A01). Every route under /projects, /rooms, /photos, /floor-plans, /wall-textures, /designs, /house-versions and /reconstructions is
/// discovered from the live endpoint list, so a new route can never be forgotten. User B calls each one with user A's
/// ids and a valid body, and must get 404 (never 403, which would confirm the id exists) with no side effects.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed partial class OwnershipMatrixTests(SqlServerFixture db)
{
    private static readonly string[] OwnedPrefixes = ["/api/v1/projects", "/api/v1/rooms", "/api/v1/photos", "/api/v1/floor-plans", "/api/v1/wall-textures", "/api/v1/designs", "/api/v1/house-versions", "/api/v1/reconstructions"];

    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Another_user_cannot_read_or_change_anything_and_learns_nothing()
    {
        var (owner, project, room, photo, texture, proposal, job, plan, version) = await OwnerWithDataAsync();
        var intruder = await ProjectTestHelpers.SignInUserAsync(Factory);
        await intruder.GiveConsentAsync();
        var before = await SnapshotAsync(owner.Account.Id, project.Id);

        var routes = OwnedRoutes();
        routes.Should().HaveCountGreaterThanOrEqualTo(44, "projects, rooms, photos, floor plans, wall textures, designs, houses and photo jobs expose at least 44 routes");
        var failures = new List<string>();
        foreach (var (method, pattern) in routes)
        {
            if (IsCollectionRoute(method, pattern))
            {
                continue; // GET/POST /projects act on the caller's own collection; covered below.
            }

            // Design and house version routes target a proposal with a thumbnail: unlike the current state, it can be deleted.
            var path = Fill(pattern, project.Id, room.Id, photo.Id, texture.Id, proposal, job, plan.Id, version);
            using var request = new HttpRequestMessage(method, path) { Content = ValidBody(method, pattern, room, photo, version) };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", intruder.Token);
            using var response = await intruder.Client.SendAsync(request, _ct);
            if (response.StatusCode != HttpStatusCode.NotFound)
            {
                failures.Add($"{method} {pattern} -> {(int)response.StatusCode} {await response.Content.ReadAsStringAsync(_ct)}");
            }
        }

        failures.Should().BeEmpty();
        (await SnapshotAsync(owner.Account.Id, project.Id)).Should().Be(before, "the intruder's requests must change nothing");

        using var list = await intruder.Get("/api/v1/projects?deleted=false");
        (await list.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().BeEmpty();
        using var trash = await intruder.Get("/api/v1/projects?deleted=true");
        (await trash.ReadAsync<PagedResponse<ProjectResponse>>()).Items.Should().BeEmpty();
    }

    [Fact]
    public async Task A_room_or_template_id_from_another_user_cannot_be_used_as_a_parent()
    {
        var (_, project, room, _, _, _, _, plan, _) = await OwnerWithDataAsync();
        var intruder = await ProjectTestHelpers.SignInUserAsync(Factory);
        await intruder.GiveConsentAsync();
        var own = await intruder.CreateProjectAsync();

        // Reordering the intruder's own project with the owner's room id must not move or reveal it.
        using var reorder = await intruder.Send(HttpMethod.Put, $"/api/v1/projects/{own.Id}/rooms/order", new ReorderRoomsRequest([room.Id]));
        reorder.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().SingleAsync(r => r.Id == room.Id, _ct))).ProjectId.Should().Be(project.Id);

        // Tracing rooms into the intruder's own project must not link them to the owner's plan.
        using var batch = await intruder.Send(HttpMethod.Post, $"/api/v1/projects/{own.Id}/rooms/batch",
            new CreateRoomsBatchRequest(plan.Id, 0, [new TracedRoomRequest("Traced", RoomShapes.Rectangle(3000, 4000), 0, 0)]));
        batch.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await batch.ReadProblemAsync()).GetProperty("errors").TryGetProperty("floorPlanId", out _).Should().BeTrue();
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().CountAsync(r => r.ProjectId == own.Id, _ct))).Should().Be(0);
    }

    [Fact]
    public async Task Every_owned_route_refuses_anonymous_callers()
    {
        using var anonymous = Factory.CreateClient();
        var failures = new List<string>();
        foreach (var (method, pattern) in OwnedRoutes())
        {
            var path = Fill(pattern, Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid());
            using var request = new HttpRequestMessage(method, path) { Content = ValidBody(method, pattern, room: null, photo: null, Guid.NewGuid()) };
            using var response = await anonymous.SendAsync(request, _ct);
            if (response.StatusCode != HttpStatusCode.Unauthorized)
            {
                failures.Add($"{method} {pattern} -> {(int)response.StatusCode}");
            }
        }

        failures.Should().BeEmpty();
    }

    [Fact]
    public async Task Queries_without_a_signed_in_user_see_no_owned_rows()
    {
        await OwnerWithDataAsync();

        // Outside a request there is no current user: the Owner filter must hide everything (deny by default).
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.Projects.CountAsync(_ct)).Should().Be(0);
        (await context.Rooms.CountAsync(_ct)).Should().Be(0);
        (await context.Photos.CountAsync(_ct)).Should().Be(0);
        (await context.FloorPlans.CountAsync(_ct)).Should().Be(0);
        (await context.FloorPlans.IgnoreQueryFilters().CountAsync(_ct)).Should().BePositive();
        (await context.WallTextures.CountAsync(_ct)).Should().Be(0);
        (await context.Designs.CountAsync(_ct)).Should().Be(0);
        (await context.DesignThumbnails.CountAsync(_ct)).Should().Be(0);
        (await context.Reconstructions.CountAsync(_ct)).Should().Be(0);
        (await context.HouseVersions.CountAsync(_ct)).Should().Be(0);
        (await context.HouseVersions.IgnoreQueryFilters().CountAsync(_ct)).Should().BePositive();
        (await context.HouseVersionThumbnails.CountAsync(_ct)).Should().Be(0);
        (await context.HouseLayouts.CountAsync(_ct)).Should().Be(0);
        (await context.HouseLayouts.IgnoreQueryFilters().CountAsync(_ct)).Should().BePositive();
        (await context.DesignThumbnails.IgnoreQueryFilters().CountAsync(_ct)).Should().BePositive();
        (await context.Projects.IgnoreQueryFilters().CountAsync(_ct)).Should().BePositive();
    }

    private async Task<(SignedIn Owner, ProjectResponse Project, RoomResponse Room, PhotoResponse Photo, WallTextureResponse Texture, Guid Proposal, Guid Job, FloorPlanResponse Plan, Guid Version)> OwnerWithDataAsync()
    {
        var owner = await ProjectTestHelpers.SignInUserAsync(Factory);
        await owner.GiveConsentAsync();
        var project = await owner.CreateProjectAsync(ProjectType.House, "Owner's house");
        var room = await owner.CreateRoomAsync(project.Id, "Owner's room");
        var photo = await owner.AddPhotoAsync(room.Id);
        var texture = await owner.AddWallTextureAsync(photo.Id, room.Geometry.Walls[0].Id);
        // A house version with a thumbnail, and the room's part of it (its design) with one too.
        var house = await owner.GetAsync<HouseResponse>($"/api/v1/projects/{project.Id}/house");
        using var created = await owner.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/house-versions",
            new CreateHouseVersionRequest("Owner's proposal", house.Versions.Single(v => v.IsCurrentState).Id));
        created.StatusCode.Should().Be(HttpStatusCode.Created, await created.Content.ReadAsStringAsync(_ct));
        var version = await created.ReadAsync<HouseVersionSummary>();
        var proposal = (await owner.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{version.Id}")).Rooms.Single().DesignId;
        await owner.SetDesignThumbnailAsync(proposal);
        using var versionThumbnail = await owner.UploadAsync($"/api/v1/house-versions/{version.Id}/thumbnail", TestFiles.Png(16, 16));
        versionThumbnail.StatusCode.Should().Be(HttpStatusCode.OK);
        using var layout = await owner.Send(HttpMethod.Put, $"/api/v1/projects/{project.Id}/house", new SaveHouseRequest(
            version.Id, new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2800)], [], []), null, null, null, [], [], [], []));
        layout.StatusCode.Should().Be(HttpStatusCode.OK, await layout.Content.ReadAsStringAsync(_ct));
        using var start = await owner.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", StartBody(room, photo));
        start.StatusCode.Should().Be(HttpStatusCode.Accepted, await start.Content.ReadAsStringAsync(_ct));
        var job = await start.ReadAsync<ReconstructionResponse>();
        var plan = await owner.AddFloorPlanAsync(project.Id);

        // A traced room, so the plan has a room that points at it.
        using var traced = await owner.Send(HttpMethod.Post, $"/api/v1/projects/{project.Id}/rooms/batch",
            new CreateRoomsBatchRequest(plan.Id, 0, [new TracedRoomRequest("Owner's traced room", RoomShapes.Rectangle(3000, 4000), 1000, 2000)]));
        traced.StatusCode.Should().Be(HttpStatusCode.Created, await traced.Content.ReadAsStringAsync(_ct));
        return (owner, project, room, photo, texture, proposal, job.Id, plan, version.Id);
    }

    /// <summary>Everything an intruder could have changed or deleted, as one comparable value.</summary>
    private async Task<string> SnapshotAsync(Guid ownerId, Guid projectId) =>
        await Factory.WithDbAsync(async d =>
        {
            var project = await d.Projects.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == projectId, _ct);
            var rooms = await d.Rooms.IgnoreQueryFilters().AsNoTracking().Where(r => r.ProjectId == projectId).OrderBy(r => r.Id)
                .Select(r => $"{r.Id}:{r.Name}:{r.FloorLevel}:{r.SortOrder}:{r.FloorPlanId}:{r.PlanXMm}:{r.PlanYMm}:{r.PlanRotationDeg}:{Convert.ToBase64String(r.RowVersion)}").ToListAsync(_ct);
            var plans = await d.FloorPlans.IgnoreQueryFilters().AsNoTracking().Where(p => p.OwnerId == ownerId).OrderBy(p => p.Id)
                .Select(p => $"{p.Id}:{p.DraftJson}:{p.Rotation}:{p.ScaleLengthMm}:{Convert.ToBase64String(p.RowVersion)}").ToListAsync(_ct);
            var photos = await d.Photos.IgnoreQueryFilters().AsNoTracking().Where(p => p.OwnerId == ownerId).OrderBy(p => p.Id)
                .Select(p => $"{p.Id}:{p.WallTag}").ToListAsync(_ct);
            var textures = await d.WallTextures.IgnoreQueryFilters().AsNoTracking().Where(t => t.OwnerId == ownerId).OrderBy(t => t.Id)
                .Select(t => $"{t.Id}:{t.WallId}:{t.StorageKey}").ToListAsync(_ct);
            var designs = await d.Designs.IgnoreQueryFilters().AsNoTracking().Where(x => x.OwnerId == ownerId).OrderBy(x => x.Id)
                .Select(x => $"{x.Id}:{x.Name}:{x.HouseVersionId}:{Convert.ToBase64String(x.RowVersion)}").ToListAsync(_ct);
            var versions = await d.HouseVersions.IgnoreQueryFilters().AsNoTracking().Where(v => v.OwnerId == ownerId).OrderBy(v => v.Id)
                .Select(v => $"{v.Id}:{v.Name}:{Convert.ToBase64String(v.RowVersion)}").ToListAsync(_ct);
            var versionThumbnails = await d.HouseVersionThumbnails.IgnoreQueryFilters().AsNoTracking().Where(t => t.OwnerId == ownerId)
                .OrderBy(t => t.HouseVersionId).Select(t => $"{t.HouseVersionId}:{t.StorageKey}:{t.RenderedAt:O}").ToListAsync(_ct);
            var layouts = await d.HouseLayouts.IgnoreQueryFilters().AsNoTracking().Where(l => l.OwnerId == ownerId)
                .Select(l => $"{l.Id}:{Convert.ToBase64String(l.RowVersion)}").ToListAsync(_ct);
            var jobs = await d.Reconstructions.IgnoreQueryFilters().AsNoTracking().Where(r => r.OwnerId == ownerId).OrderBy(r => r.Id)
                .Select(r => $"{r.Id}:{r.Status}:{Convert.ToBase64String(r.RowVersion)}").ToListAsync(_ct);
            var thumbnails = await d.DesignThumbnails.IgnoreQueryFilters().AsNoTracking().Where(t => t.OwnerId == ownerId).OrderBy(t => t.DesignId)
                .Select(t => $"{t.DesignId}:{t.StorageKey}:{t.RenderedAt:O}").ToListAsync(_ct);
            var outbox = await d.StorageDeletions.CountAsync(s => s.Key.StartsWith(StorageDeletion.UserPrefix(ownerId)), _ct);
            var files = Directory.Exists(Path.Combine(Factory.StorageRoot, "users", ownerId.ToString("D")))
                ? Directory.EnumerateFiles(Path.Combine(Factory.StorageRoot, "users", ownerId.ToString("D")), "*", SearchOption.AllDirectories).Count()
                : 0;
            return $"{project.Name}|{project.Type}|{project.DeletedAt}|{Convert.ToBase64String(project.RowVersion)}|{string.Join(",", rooms)}|{string.Join(",", plans)}|{string.Join(",", photos)}|{string.Join(",", textures)}|{string.Join(",", designs)}|{string.Join(",", thumbnails)}|{string.Join(",", jobs)}|{string.Join(",", versions)}|{string.Join(",", versionThumbnails)}|{string.Join(",", layouts)}|{project.RecentColoursJson}|outbox={outbox}|files={files}";
        });

    private List<(HttpMethod Method, string Pattern)> OwnedRoutes()
    {
        var sources = Factory.Services.GetRequiredService<EndpointDataSource>();
        return [.. sources.Endpoints.OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText is { } raw && OwnedPrefixes.Any(p => raw.StartsWith(p, StringComparison.OrdinalIgnoreCase)))
            .SelectMany(e => (e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? []).Select(m => (new HttpMethod(m), e.RoutePattern.RawText!.TrimEnd('/'))))
            .Distinct()];
    }

    private static bool IsCollectionRoute(HttpMethod method, string pattern) =>
        (pattern == "/api/v1/projects" && (method == HttpMethod.Get || method == HttpMethod.Post))
        || (pattern == "/api/v1/reconstructions/capabilities" && method == HttpMethod.Get); // nothing owned

    /// <summary>Route parameters by name: <c>{id}</c> means the resource the route prefix names.</summary>
    private static string Fill(string pattern, Guid projectId, Guid roomId, Guid photoId, Guid textureId, Guid designId, Guid jobId, Guid planId, Guid versionId)
    {
        var idFor = pattern.StartsWith("/api/v1/projects", StringComparison.Ordinal) ? projectId
            : pattern.StartsWith("/api/v1/rooms", StringComparison.Ordinal) ? roomId
            : pattern.StartsWith("/api/v1/wall-textures", StringComparison.Ordinal) ? textureId
            : pattern.StartsWith("/api/v1/designs", StringComparison.Ordinal) ? designId
            : pattern.StartsWith("/api/v1/reconstructions", StringComparison.Ordinal) ? jobId
            : pattern.StartsWith("/api/v1/floor-plans", StringComparison.Ordinal) ? planId
            : pattern.StartsWith("/api/v1/house-versions", StringComparison.Ordinal) ? versionId
            : photoId;
        return Parameter().Replace(pattern, m => m.Groups["name"].Value switch
        {
            "projectId" => projectId.ToString("D"),
            "roomId" => roomId.ToString("D"),
            "id" => idFor.ToString("D"),
            var other => throw new InvalidOperationException($"Unknown route parameter '{other}': teach the ownership matrix about it."),
        });
    }

    /// <summary>
    /// A body that passes validation for each route, so a 404 proves the ownership check and not a validation shortcut.
    /// A new route without an entry here fails the test on purpose.
    /// </summary>
    private static HttpContent? ValidBody(HttpMethod method, string pattern, RoomResponse? room, PhotoResponse? photo, Guid versionId)
    {
        object? json = (method.Method, pattern) switch
        {
            ("GET", _) or ("DELETE", _) => null,
            ("POST", "/api/v1/projects/{id:guid}/restore") => null,
            ("PUT", "/api/v1/projects/{id:guid}") => new UpdateProjectRequest("Hijacked", ProjectType.House, "x"),
            ("POST", "/api/v1/projects/{projectId:guid}/rooms") => new CreateRoomRequest("Intruder room", 0, null),
            ("POST", "/api/v1/projects/{projectId:guid}/rooms/batch") => new CreateRoomsBatchRequest(
                null, 0, [new TracedRoomRequest("Intruder room", RoomShapes.Rectangle(3000, 4000), 0, 0)]),
            ("POST", "/api/v1/projects/{projectId:guid}/floor-plans") => "multipart",
            ("POST", "/api/v1/floor-plans/{id:guid}/find-rooms") => null,
            ("PUT", "/api/v1/floor-plans/{id:guid}") => new UpdateFloorPlanRequest(new FloorPlanScaleDto(0, 0, 100, 0, 1000), 90, 1, FloorPlanDraft.Empty()),
            ("PUT", "/api/v1/projects/{projectId:guid}/rooms/order") => new ReorderRoomsRequest([room?.Id ?? Guid.NewGuid()]),
            ("PATCH", "/api/v1/rooms/{id:guid}") => new UpdateRoomRequest("Hijacked", 3),
            ("PATCH", "/api/v1/photos/{id:guid}") => new UpdatePhotoRequest(room?.Geometry.Walls[0].Id ?? "w1"),
            ("POST", "/api/v1/rooms/{roomId:guid}/photos") => "multipart",
            ("PUT", "/api/v1/rooms/{id:guid}/geometry") => room?.Geometry ?? RoomShapes.Rectangle(3000, 4000),
            ("POST", "/api/v1/photos/{id:guid}/wall-textures") => new CreateWallTextureRequest(room?.Geometry.Walls[0].Id ?? "w1", ProjectTestHelpers.WholePhoto),
            ("PUT", "/api/v1/designs/{id:guid}/scene") => SceneLimits.Empty() with { Lighting = new SceneLighting("evening") },
            ("PUT", "/api/v1/designs/{id:guid}/room") => new UpdateDesignRoomRequest(
                room?.Geometry ?? RoomShapes.Rectangle(3000, 4000), room?.Version ?? "AAAAAAAAAAA=", SceneLimits.Empty() with { Lighting = new SceneLighting("evening") }),
            ("POST", "/api/v1/rooms/{roomId:guid}/designs") => new CreateDesignRequest("Intruder design"),
            ("PATCH", "/api/v1/designs/{id:guid}") => new UpdateDesignRequest("Hijacked"),
            ("POST", "/api/v1/designs/{id:guid}/duplicate") => new DuplicateDesignRequest("Stolen copy"),
            ("PUT", "/api/v1/designs/{id:guid}/thumbnail") => "multipart",
            ("PUT", "/api/v1/projects/{id:guid}/recent-colours") => new RecentColoursRequest(["#7A8F7B"]),
            ("PUT", "/api/v1/projects/{projectId:guid}/house") => new SaveHouseRequest(
                versionId,
                new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Hijacked", 2800)], [], []),
                null,
                null,
                null,
                [],
                room is null ? [] : [new HouseRoomChange(room.Id, room.Version, "Hijacked", 0, 0, 0, 0, room.Geometry)],
                [],
                []),
            ("POST", "/api/v1/projects/{projectId:guid}/house-versions") => new CreateHouseVersionRequest("Intruder version", null),
            ("PATCH", "/api/v1/house-versions/{id:guid}") => new UpdateHouseVersionRequest("Hijacked"),
            ("PUT", "/api/v1/house-versions/{id:guid}/thumbnail") => "multipart",
            ("POST", "/api/v1/projects") => new CreateProjectRequest("Mine", ProjectType.House, null, null),
            ("POST", "/api/v1/rooms/{roomId:guid}/reconstructions") => StartBody(room, photo),
            ("POST", "/api/v1/reconstructions/{id:guid}/build") or ("POST", "/api/v1/reconstructions/{id:guid}/cancel") => null,
            ("POST", "/api/v1/reconstructions/{id:guid}/accept") => new AcceptReconstructionRequest([], [], AcceptTargets.NewDesign),
            _ => throw new InvalidOperationException($"No valid body for {method} {pattern}: add one to the ownership matrix."),
        };

        return json switch
        {
            null => null,
            "multipart" => TestFiles.Form(TestFiles.Png(16, 16), "x.png", "image/png"),
            _ => System.Net.Http.Json.JsonContent.Create(json, json.GetType(), options: TestAccounts.Json),
        };
    }

    private static StartReconstructionRequest StartBody(RoomResponse? room, PhotoResponse? photo) =>
        new(new RoomShapeRequest(ShapeKinds.Current, null, null), null, [new PhotoAssignmentRequest(photo?.Id ?? Guid.NewGuid(), room?.Geometry.Walls[0].Id ?? "w1")]);

    [GeneratedRegex(@"\{(?<name>[a-zA-Z]+)(:[^}]+)?\}")]
    private static partial Regex Parameter();
}
