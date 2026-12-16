using System.Net;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 11: changing a room's shape from the planner (ADR-121). The room's geometry and the design's scene are saved
/// together or not at all, with both versions checked. Ownership for this route is covered by
/// <see cref="OwnershipMatrixTests"/>.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class DesignRoomTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task The_room_and_the_design_are_saved_together()
    {
        var (user, room, design) = await RoomAsync();
        var sofa = await CatalogueItemAsync();
        var wider = Wider(room.Geometry, 1000);
        var scene = SceneWith(sofa, x: WidthOf(wider) - 500);

        using var response = await user.SendWithIfMatch(HttpMethod.Put, Path(design), new UpdateDesignRoomRequest(wider, room.Version, scene), design.Version);

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        var saved = await response.ReadAsync<DesignRoomResponse>();
        response.Headers.ETag!.Tag.Should().Be($"\"{saved.Design.Version}\"");
        WidthOf(saved.Room.Geometry).Should().Be(WidthOf(room.Geometry) + 1000);
        saved.Room.Version.Should().NotBe(room.Version);
        saved.Design.Version.Should().NotBe(design.Version);
        saved.Design.Scene.Items.Should().ContainSingle().Which.Position.X.Should().Be(WidthOf(wider) - 500);

        (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).Geometry.Should().BeEquivalentTo(saved.Room.Geometry);
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Scene.Should().BeEquivalentTo(saved.Design.Scene);
    }

    [Fact]
    public async Task Both_versions_must_be_current_and_a_stale_one_writes_nothing()
    {
        var (user, room, design) = await RoomAsync();
        var request = new UpdateDesignRoomRequest(Wider(room.Geometry, 500), room.Version, SceneLimits.Empty() with { Lighting = new SceneLighting("evening") });

        using (var blind = await user.Send(HttpMethod.Put, Path(design), request))
        {
            blind.StatusCode.Should().Be((HttpStatusCode)428);
        }

        // The design was saved elsewhere since it was loaded.
        using (var moved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", SceneLimits.Empty(), design.Version))
        {
            moved.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using (var staleDesign = await user.SendWithIfMatch(HttpMethod.Put, Path(design), request, design.Version))
        {
            staleDesign.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        }

        var current = await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}");

        // The room's shape was saved elsewhere (the floor-plan editor) since the planner loaded it.
        using (var edited = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", Wider(room.Geometry, 200), room.Version))
        {
            edited.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var roomNow = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        using (var staleRoom = await user.SendWithIfMatch(HttpMethod.Put, Path(design), request, current.Version))
        {
            staleRoom.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
            (await staleRoom.ReadProblemAsync()).GetProperty("detail").GetString().Should().Contain("room's shape");
        }

        (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).Version.Should().Be(roomNow.Version, "a stale request changes nothing");
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Version.Should().Be(current.Version);

        // A version that isn't one is stale too, not an error.
        using var garbage = await user.SendWithIfMatch(HttpMethod.Put, Path(design), request with { RoomVersion = "not-a-version" }, current.Version);
        garbage.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
    }

    [Fact]
    public async Task An_invalid_room_or_scene_writes_neither()
    {
        var (user, room, design) = await RoomAsync();
        var sofa = await CatalogueItemAsync();

        // A wall under 100 mm.
        var corners = room.Geometry.Corners.ToList();
        corners[1] = corners[1] with { X = 50 };
        corners[2] = corners[2] with { X = 50 };
        var crushed = room.Geometry with { Corners = corners };
        using (var badRoom = await user.SendWithIfMatch(HttpMethod.Put, Path(design), new UpdateDesignRoomRequest(crushed, room.Version, SceneWith(sofa, 1000)), design.Version))
        {
            badRoom.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        var tooBig = SceneLimits.Empty() with
        {
            Items = [new SceneItem("i1", sofa.Id, null, new ScenePosition(1000, 1000, 0), 0, new SceneDimensions(9000, 900, 800), false)],
        };
        using (var badScene = await user.SendWithIfMatch(HttpMethod.Put, Path(design), new UpdateDesignRoomRequest(Wider(room.Geometry, 500), room.Version, tooBig), design.Version))
        {
            badScene.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await badScene.ReadProblemAsync()).GetProperty("errors").GetProperty("scene")[0].GetString()
                .Should().Be("Item i1 must stay between 0.5x and 2x its catalogue size.");
        }

        using (var missing = await user.SendWithIfMatch(HttpMethod.Put, Path(design), new { geometry = room.Geometry, roomVersion = "", scene = SceneLimits.Empty() }, design.Version))
        {
            missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).Version.Should().Be(room.Version);
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Version.Should().Be(design.Version);
    }

    [Fact]
    public async Task Walls_that_go_lose_their_photo_tags_and_textures()
    {
        var (user, room, design) = await RoomAsync();
        await user.GiveConsentAsync();
        var photo = await user.AddPhotoAsync(room.Id);
        var lastWall = room.Geometry.Walls[^1].Id;
        (await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new UpdatePhotoRequest(lastWall))).StatusCode.Should().Be(HttpStatusCode.OK);
        await user.AddWallTextureAsync(photo.Id, lastWall);

        // The same outline, with the last wall replaced by a new one (as a redrawn wall would be).
        var walls = room.Geometry.Walls.ToList();
        walls[^1] = walls[^1] with { Id = "w99" };
        var redrawn = room.Geometry with { Walls = walls };

        using var response = await user.SendWithIfMatch(HttpMethod.Put, Path(design), new UpdateDesignRoomRequest(redrawn, room.Version, SceneLimits.Empty()), design.Version);

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        (await user.GetAsync<PhotoResponse>($"/api/v1/photos/{photo.Id}")).WallTag.Should().BeNull();
        (await user.GetAsync<List<WallTextureResponse>>($"/api/v1/rooms/{room.Id}/wall-textures")).Should().BeEmpty();
    }

    [Fact]
    public async Task Parallel_saves_have_one_winner_and_never_mix_a_room_with_another_saves_furniture()
    {
        var (user, room, design) = await RoomAsync();
        var sofa = await CatalogueItemAsync();

        // Each request widens the room by a different amount and puts the sofa 500 mm from its own east wall.
        var results = await Task.WhenAll(Enumerable.Range(1, 6).Select(async i =>
        {
            var geometry = Wider(room.Geometry, i * 100);
            using var response = await user.SendWithIfMatch(
                HttpMethod.Put, Path(design), new UpdateDesignRoomRequest(geometry, room.Version, SceneWith(sofa, WidthOf(geometry) - 500)), design.Version);
            return response.StatusCode;
        }));

        results.Count(s => s == HttpStatusCode.OK).Should().Be(1, string.Join(", ", results));
        results.Where(s => s != HttpStatusCode.OK).Should().AllSatisfy(s => s.Should().Be(HttpStatusCode.PreconditionFailed));
        var savedRoom = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        var savedDesign = await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}");
        savedDesign.Scene.Items.Single().Position.X.Should().Be(WidthOf(savedRoom.Geometry) - 500, "the stored furniture belongs to the stored walls");
    }

    [Fact]
    public void The_body_limit_covers_both_documents()
    {
        // TestServer doesn't enforce Kestrel's body limit, so check the limit is declared (as for scenes and floor plans).
        var endpoint = Factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Single(e => e.RoutePattern.RawText == "/api/v1/designs/{id:guid}/room");
        endpoint.Metadata.GetMetadata<IRequestSizeLimitMetadata>()!.MaxRequestBodySize
            .Should().Be(RoomGeometryLimits.MaxJsonBytes + SceneLimits.MaxJsonBytes + 8192);
    }

    private static string Path(DesignResponse design) => $"/api/v1/designs/{design.Id}/room";

    private static int WidthOf(RoomGeometry geometry) => geometry.Corners.Max(c => c.X) - geometry.Corners.Min(c => c.X);

    /// <summary>The same room with its east-most corners moved east, keeping every id.</summary>
    private static RoomGeometry Wider(RoomGeometry geometry, int byMm)
    {
        var east = geometry.Corners.Max(c => c.X);
        return geometry with { Corners = [.. geometry.Corners.Select(c => c.X == east ? c with { X = c.X + byMm } : c)] };
    }

    private static SceneDocument SceneWith(CatalogueItemResponse item, int x) => SceneLimits.Empty() with
    {
        Items = [new SceneItem("i1", item.Id, null, new ScenePosition(x, 1500, 0), 90, new SceneDimensions(2000, 900, 800), false)],
    };

    private async Task<(SignedIn User, RoomResponse Room, DesignResponse Design)> RoomAsync()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.House);
        var room = await user.CreateRoomAsync(project.Id);
        return (user, room, await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}"));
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
}
