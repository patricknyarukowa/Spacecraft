using System.Net;
using System.Net.Http.Headers;
using System.Text;
using ImageMagick;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 5: saving floor plans through the reconstruction provider (PLAN section 5.2) and wall textures rectified from
/// photos (ADR-034). Ownership for these routes is covered by <see cref="OwnershipMatrixTests"/>.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class RoomModellingTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    // ---- Geometry ----

    [Fact]
    public async Task Saving_a_plan_requires_the_loaded_version()
    {
        var (user, room) = await RoomAsync();

        using var blind = await user.Send(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", room.Geometry);
        blind.StatusCode.Should().Be((HttpStatusCode)428);
        (await blind.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("precondition_required");

        using var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", RoomShapes.Rectangle(3620, 4100, 2700), room.Version);
        saved.StatusCode.Should().Be(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync(_ct));
        var updated = await saved.ReadAsync<RoomResponse>();
        saved.Headers.ETag!.Tag.Should().Be($"\"{updated.Version}\"");
        updated.Version.Should().NotBe(room.Version);
        updated.CeilingHeightMm.Should().Be(2700);

        // The first version is stale now: a second device can't overwrite this save.
        using var stale = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", room.Geometry, room.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
    }

    [Fact]
    public async Task Plans_are_validated_normalised_and_stamped_as_manual()
    {
        var (user, room) = await RoomAsync();

        // Drawn clockwise and claiming to come from another provider.
        var drawn = new RoomGeometry(1, new GeometrySource("depth", 7), 2600,
            [new("c1", 0, 0), new("c2", 0, 3000), new("c3", 4000, 3000), new("c4", 4000, 0)],
            [new("w1", "c1", "c2", 100), new("w2", "c2", "c3", 100), new("w3", "c3", "c4", 100), new("w4", "c4", "c1", 100)],
            [RoomShapes.Door("o1", "w1", 300)]);

        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", drawn, room.Version);

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        var saved = (await response.ReadAsync<RoomResponse>()).Geometry;
        saved.Source.Should().Be(new GeometrySource("manual", 1));
        saved.Corners.Select(c => c.Id).Should().Equal("c1", "c4", "c3", "c2");
        saved.Openings.Single().Should().BeEquivalentTo(RoomShapes.Door("o1", "w1", 3000 - 300 - 820, hinge: "right"));
    }

    [Fact]
    public async Task Invalid_plans_are_refused_with_every_message()
    {
        var (user, room) = await RoomAsync();
        var bowTie = RoomShapes.Rectangle(3000, 3000) with
        {
            Corners = [new("c1", 0, 0), new("c2", 3000, 3000), new("c3", 3000, 0), new("c4", 0, 3000)],
            Openings = [RoomShapes.Window("o1", "w9", 100)],
        };

        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", bowTie, room.Version);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var body = await response.Content.ReadAsStringAsync(_ct);
        body.Should().Contain("The walls cross or touch each other").And.Contain("Opening o1 is on a wall that does not exist.");
        (await Factory.WithDbAsync(d => d.Rooms.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == room.Id, _ct)))
            .GeometryJson.Should().Be(RoomGeometryJson.Serialize(room.Geometry), "nothing is saved");
    }

    [Fact]
    public async Task Oversized_plans_are_refused()
    {
        // Kestrel enforces the endpoint's body limit; the in-memory test server can't (it has no
        // IHttpMaxRequestBodySizeFeature), so check the limit is declared and that such a body is refused anyway.
        var endpoint = Factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Single(e => e.RoutePattern.RawText == "/api/v1/rooms/{id:guid}/geometry");
        endpoint.Metadata.GetMetadata<IRequestSizeLimitMetadata>()!.MaxRequestBodySize.Should().Be(RoomGeometryLimits.MaxJsonBytes + 4096);

        var (user, room) = await RoomAsync();
        var huge = "{\"schemaVersion\":1,\"padding\":\"" + new string('x', 80 * 1024) + "\"}";
        using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry")
        {
            Content = new StringContent(huge, Encoding.UTF8, "application/json"),
        };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", user.Token);
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{room.Version}\"");

        using var response = await user.Client.SendAsync(request, _ct);

        response.StatusCode.Should().BeOneOf(HttpStatusCode.BadRequest, HttpStatusCode.RequestEntityTooLarge);
    }

    [Fact]
    public async Task Removing_a_wall_clears_its_photo_tags_and_deletes_its_texture()
    {
        var (user, room) = await RoomAsync();
        var photo = await user.AddPhotoAsync(room.Id);
        var other = await user.AddPhotoAsync(room.Id);
        await TagAsync(user, photo.Id, "w3");
        await TagAsync(user, other.Id, "w1");
        var removedTexture = await user.AddWallTextureAsync(photo.Id, "w3");
        var keptTexture = await user.AddWallTextureAsync(other.Id, "w1");

        // Redraw as a triangle that keeps walls w1 and w2 (by id) and drops w3 and w4.
        var triangle = new RoomGeometry(1, new GeometrySource("manual", 1), 2500,
            [new("c1", 0, 0), new("c2", 3000, 0), new("c4", 0, 4000)],
            [new("w1", "c1", "c2", 100), new("w2", "c2", "c4", 100), new("w5", "c4", "c1", 100)],
            []);
        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", triangle, room.Version);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));

        using var photos = await user.Get($"/api/v1/rooms/{room.Id}/photos");
        (await photos.ReadAsync<List<PhotoResponse>>()).ToDictionary(p => p.Id, p => p.WallTag)
            .Should().Equal(new Dictionary<Guid, string?> { [photo.Id] = null, [other.Id] = "w1" });
        using var textures = await user.Get($"/api/v1/rooms/{room.Id}/wall-textures");
        (await textures.ReadAsync<List<WallTextureResponse>>()).Select(t => t.Id).Should().Equal(keptTexture.Id);
        await Factory.WithDbAsync(async d =>
        {
            var key = $"{photo.Id:D}/walls/{removedTexture.Id:D}.webp";
            (await d.StorageDeletions.AnyAsync(s => s.Key.EndsWith(key) && s.Reason == "WallRemoved", _ct)).Should().BeTrue();
        });
    }

    // ---- Wall textures ----

    [Fact]
    public async Task A_texture_is_rectified_to_the_wall_proportions_and_served_privately()
    {
        var (user, room) = await RoomAsync(widthMm: 4000, ceilingMm: 2500);
        var photo = await user.AddPhotoAsync(room.Id, TestFiles.Png(800, 600));

        var texture = await user.AddWallTextureAsync(photo.Id, "w1", [new(0.1, 0.2), new(0.9, 0.1), new(0.95, 0.9), new(0.05, 0.8)]);

        texture.WallId.Should().Be("w1");
        texture.Corners[1].Should().Be(new TexturePoint(0.9, 0.1));
        ((double)texture.Width / texture.Height).Should().BeApproximately(4000.0 / 2500, 0.02, "w1 is 4 m long and the ceiling 2.5 m high");
        texture.Width.Should().BeLessThanOrEqualTo(WallTextureRules.MaxLongEdge);
        texture.Url.Should().StartWith("/media/users/").And.Contain("/walls/").And.Contain("sig=");

        using var anonymous = Factory.CreateClient();
        using var image = await anonymous.GetAsync(texture.Url, _ct);
        image.StatusCode.Should().Be(HttpStatusCode.OK);
        image.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        using var decoded = new MagickImage(await image.Content.ReadAsByteArrayAsync(_ct));
        ((int)decoded.Width, (int)decoded.Height).Should().Be((texture.Width, texture.Height));
        decoded.GetExifProfile().Should().BeNull();

        // The Android app loads textures into WebGL from https://localhost: that needs a CORS grant (no credentials).
        using var fromApp = new HttpRequestMessage(HttpMethod.Get, texture.Url);
        fromApp.Headers.Add("Origin", "https://localhost");
        using var crossOrigin = await anonymous.SendAsync(fromApp, _ct);
        crossOrigin.StatusCode.Should().Be(HttpStatusCode.OK);
        crossOrigin.Headers.GetValues("Access-Control-Allow-Origin").Should().ContainSingle("https://localhost");
        crossOrigin.Headers.Contains("Access-Control-Allow-Credentials").Should().BeFalse();

        using var unsigned = await anonymous.GetAsync(texture.Url[..texture.Url.IndexOf('?', StringComparison.Ordinal)], _ct);
        unsigned.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task A_new_texture_replaces_the_walls_old_one()
    {
        var (user, room) = await RoomAsync();
        var first = await user.AddPhotoAsync(room.Id);
        var second = await user.AddPhotoAsync(room.Id);
        var old = await user.AddWallTextureAsync(first.Id, "w2");

        var replacement = await user.AddWallTextureAsync(second.Id, "w2");

        using var list = await user.Get($"/api/v1/rooms/{room.Id}/wall-textures");
        (await list.ReadAsync<List<WallTextureResponse>>()).Should().ContainSingle().Which.Id.Should().Be(replacement.Id);
        await Factory.WithDbAsync(async d =>
            (await d.StorageDeletions.AnyAsync(s => s.Key.EndsWith($"/walls/{old.Id:D}.webp") && s.Reason == "WallTextureReplaced", _ct)).Should().BeTrue());
    }

    [Theory]
    [InlineData("outside", "inside the photo")]
    [InlineData("crossed", "in order")]
    [InlineData("anticlockwise", "in order")]
    [InlineData("tiny", "too small")]
    [InlineData("three", "exactly four corners")]
    public async Task Bad_corners_are_refused(string shape, string message)
    {
        var (user, room) = await RoomAsync();
        var photo = await user.AddPhotoAsync(room.Id);
        TexturePoint[] corners = shape switch
        {
            "outside" => [new(0, 0), new(1.2, 0), new(1, 1), new(0, 1)],
            "crossed" => [new(0, 0), new(1, 1), new(1, 0), new(0, 1)],
            "anticlockwise" => [new(0, 0), new(0, 1), new(1, 1), new(1, 0)],
            "tiny" => [new(0, 0), new(0.05, 0), new(0.05, 0.05), new(0, 0.05)],
            _ => [new(0, 0), new(1, 0), new(1, 1)],
        };

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/photos/{photo.Id}/wall-textures", new CreateWallTextureRequest("w1", corners));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync(_ct)).Should().Contain(message);
    }

    [Fact]
    public async Task A_texture_must_be_for_a_wall_of_the_photos_room()
    {
        var (user, room) = await RoomAsync();
        var photo = await user.AddPhotoAsync(room.Id);

        using var response = await user.Send(HttpMethod.Post, $"/api/v1/photos/{photo.Id}/wall-textures", new CreateWallTextureRequest("w9", ProjectTestHelpers.WholePhoto));

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.Content.ReadAsStringAsync(_ct)).Should().Contain("Choose a wall of this room.");
    }

    [Fact]
    public async Task Deleting_a_texture_photo_or_room_removes_textures()
    {
        var (user, room) = await RoomAsync();
        var photo = await user.AddPhotoAsync(room.Id);
        var texture = await user.AddWallTextureAsync(photo.Id, "w1");

        using (var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/wall-textures/{texture.Id}"))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        await user.AddWallTextureAsync(photo.Id, "w1");
        using (var photoDeleted = await user.Send(HttpMethod.Delete, $"/api/v1/photos/{photo.Id}"))
        {
            photoDeleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await Factory.WithDbAsync(d => d.WallTextures.IgnoreQueryFilters().CountAsync(t => t.RoomId == room.Id, _ct))).Should().Be(0);

        // Rooms reach textures only through photos (one cascade path); deleting a room with textures must still work.
        var photo2 = await user.AddPhotoAsync(room.Id);
        await user.AddWallTextureAsync(photo2.Id, "w2");
        using var roomDeleted = await user.Send(HttpMethod.Delete, $"/api/v1/rooms/{room.Id}");
        roomDeleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Factory.WithDbAsync(d => d.WallTextures.IgnoreQueryFilters().CountAsync(t => t.RoomId == room.Id, _ct))).Should().Be(0);
    }

    private async Task<(SignedIn User, RoomResponse Room)> RoomAsync(int widthMm = 3000, int ceilingMm = 2500)
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync();
        var room = await user.CreateRoomAsync(project.Id);
        if (widthMm == 3000 && ceilingMm == 2500)
        {
            return (user, room);
        }

        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/rooms/{room.Id}/geometry", RoomShapes.Rectangle(widthMm, 4000, ceilingMm), room.Version);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        return (user, await response.ReadAsync<RoomResponse>());
    }

    private static async Task TagAsync(SignedIn user, Guid photoId, string wallId)
    {
        using var response = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photoId}", new UpdatePhotoRequest(wallId));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }
}
