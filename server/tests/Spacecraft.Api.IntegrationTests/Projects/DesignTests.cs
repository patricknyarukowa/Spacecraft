using System.Net;
using System.Net.Http.Headers;
using System.Text;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 6: every room's current-state design, saving scenes (PLAN section 5.3) and the planner's recent colours.
/// Ownership for these routes is covered by <see cref="OwnershipMatrixTests"/>.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class DesignTests(SqlServerFixture db)
{
    private const string AdminItems = "/api/v1/admin/catalogue/items";
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Every_room_gets_a_current_state_design()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        var room = await user.CreateRoomAsync(house.Id);
        var single = await user.CreateProjectAsync(ProjectType.Room);
        var singleRoom = (await user.GetAsync<List<RoomResponse>>($"/api/v1/projects/{single.Id}/rooms")).Single();

        foreach (var r in new[] { room, singleRoom })
        {
            var designs = await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{r.Id}/designs");
            var current = designs.Should().ContainSingle().Which;
            current.IsCurrentState.Should().BeTrue();
            current.Name.Should().Be("Current state");
            current.ItemCount.Should().Be(0);
            r.CurrentDesignId.Should().Be(current.Id);

            using var response = await user.Send(HttpMethod.Get, $"/api/v1/designs/{current.Id}");
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            var design = await response.ReadAsync<DesignResponse>();
            response.Headers.ETag!.Tag.Should().Be($"\"{design.Version}\"");
            design.RoomId.Should().Be(r.Id);
            design.ProjectId.Should().Be(r.ProjectId);
            design.Scene.Should().BeEquivalentTo(SceneLimits.Empty());
        }
    }

    [Fact]
    public async Task Saving_a_scene_requires_the_loaded_version()
    {
        var (user, design) = await DesignAsync();
        var item = await CatalogueItemAsync();
        var scene = SceneLimits.Empty() with
        {
            Finishes = SceneLimits.Empty().Finishes with
            {
                Walls = new Dictionary<string, WallFinish> { ["w2"] = new("paint", "#7a8f7b", "satin") },
                Floor = new FloorFinish("walnut", 90),
            },
            Items = [new SceneItem("i1", item.Id, "Grey", new ScenePosition(1500, 2000, 0), 90, new SceneDimensions(2400, 900, 800), false)],
            Lighting = new SceneLighting("evening"),
        };

        using var blind = await user.Send(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene);
        blind.StatusCode.Should().Be((HttpStatusCode)428);
        (await blind.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("precondition_required");

        using var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene, design.Version);
        saved.StatusCode.Should().Be(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync(_ct));
        var updated = await saved.ReadAsync<DesignResponse>();
        saved.Headers.ETag!.Tag.Should().Be($"\"{updated.Version}\"");
        updated.Scene.Finishes.Walls["w2"].Colour.Should().Be("#7A8F7B", "colours are stored in upper case");
        updated.Scene.Items.Should().ContainSingle().Which.DimensionsMm.Should().Be(new SceneDimensions(2400, 900, 800));
        (await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{design.RoomId}/designs")).Single().ItemCount.Should().Be(1);

        // Another device still holding the first version can't overwrite this save.
        using var stale = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", SceneLimits.Empty(), design.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Scene.Items.Should().ContainSingle();
    }

    [Fact]
    public async Task Scenes_are_checked_against_the_catalogue_items_they_place()
    {
        var (user, design) = await DesignAsync();
        var item = await CatalogueItemAsync();
        SceneItem Sofa(string id, string? variant = null, int width = 2000, Guid? catalogueId = null) =>
            new(id, catalogueId ?? item.Id, variant, new ScenePosition(0, 0, 0), 0, new SceneDimensions(width, 900, 800), false);
        var scene = SceneLimits.Empty() with
        {
            Items = [Sofa("i1", width: 4002), Sofa("i2", variant: "Velvet"), Sofa("i3", catalogueId: Guid.NewGuid())],
        };

        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene, design.Version);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var errors = (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("scene").EnumerateArray().Select(e => e.GetString()).ToList();
        errors.Should().Equal(
            "Item i1 must stay between 0.5x and 2x its catalogue size.",
            "Item i2 uses a variant its catalogue item does not offer.",
            "Item i3 uses a catalogue item that does not exist.");
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Version.Should().Be(design.Version, "nothing was saved");
    }

    [Fact]
    public async Task A_design_carries_the_catalogue_items_it_places_even_after_they_are_retired()
    {
        var (user, design) = await DesignAsync();
        design.Catalogue.Should().BeEmpty();
        var item = await CatalogueItemAsync();
        var scene = SceneLimits.Empty() with
        {
            Items = [new SceneItem("i1", item.Id, null, new ScenePosition(1000, 1000, 0), 0, new SceneDimensions(2000, 900, 800), false)],
        };
        using (var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene, design.Version))
        {
            (await saved.ReadAsync<DesignResponse>()).Catalogue.Should().ContainSingle().Which.Id.Should().Be(item.Id);
        }

        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        (await admin.Send(HttpMethod.Post, $"{AdminItems}/{item.Id}/retire")).StatusCode.Should().Be(HttpStatusCode.OK);

        // The public catalogue hides it, but the design still shows it and can still be saved.
        (await user.Send(HttpMethod.Get, $"/api/v1/catalogue/items/{item.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        var reloaded = await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}");
        reloaded.Catalogue.Should().ContainSingle().Which.IsActive.Should().BeFalse();
        using var resaved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene, reloaded.Version);
        resaved.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task Malformed_or_oversized_scenes_are_refused()
    {
        // TestServer doesn't enforce Kestrel's body limit, so check the limit is declared (as for floor plans).
        var endpoint = Factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .Single(e => e.RoutePattern.RawText == "/api/v1/designs/{id:guid}/scene");
        endpoint.Metadata.GetMetadata<IRequestSizeLimitMetadata>()!.MaxRequestBodySize.Should().Be(SceneLimits.MaxJsonBytes + 4096);

        var (user, design) = await DesignAsync();
        foreach (var body in new[] { "{\"schemaVersion\":1,\"padding\":\"" + new string('x', 300 * 1024) + "\"}", "{\"schemaVersion\":\"1\"}", "[]" })
        {
            using var request = new HttpRequestMessage(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene")
            {
                Content = new StringContent(body, Encoding.UTF8, "application/json"),
            };
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", user.Token);
            request.Headers.TryAddWithoutValidation("If-Match", $"\"{design.Version}\"");
            using var response = await user.Client.SendAsync(request, _ct);
            response.StatusCode.Should().BeOneOf(HttpStatusCode.BadRequest, HttpStatusCode.RequestEntityTooLarge);
        }
    }

    [Fact]
    public async Task Designs_go_with_their_room_and_project()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        var kept = await user.CreateRoomAsync(house.Id, "Kept");
        var removed = await user.CreateRoomAsync(house.Id, "Removed");

        (await user.Send(HttpMethod.Delete, $"/api/v1/rooms/{removed.Id}")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().CountAsync(x => x.RoomId == removed.Id, _ct))).Should().Be(0);

        (await user.Send(HttpMethod.Delete, $"/api/v1/projects/{house.Id}")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await user.Send(HttpMethod.Get, $"/api/v1/designs/{kept.CurrentDesignId}")).StatusCode.Should().Be(HttpStatusCode.NotFound,
            "a deleted project's designs disappear with it");
        (await user.Send(HttpMethod.Get, $"/api/v1/rooms/{kept.Id}/designs")).StatusCode.Should().Be(HttpStatusCode.NotFound);
    }

    [Fact]
    public async Task Recent_colours_are_kept_per_project()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.House);
        project.RecentColours.Should().BeEmpty();

        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{project.Id}/recent-colours",
            new RecentColoursRequest(["#7a8f7b", "#C46F4E", "#7A8F7B"]));
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.ReadAsync<RecentColoursResponse>()).Colours.Should().Equal("#7A8F7B", "#C46F4E");
        (await user.GetAsync<ProjectResponse>($"/api/v1/projects/{project.Id}")).RecentColours.Should().Equal("#7A8F7B", "#C46F4E");

        foreach (var bad in new[] { new RecentColoursRequest(["red"]), new RecentColoursRequest([.. Enumerable.Repeat("#FFFFFF", 17)]) })
        {
            using var refused = await user.Send(HttpMethod.Put, $"/api/v1/projects/{project.Id}/recent-colours", bad);
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }
    }

    [Fact]
    public async Task Catalogue_items_carry_a_default_mounting_height()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);

        var item = await CatalogueItemAsync(elevationMm: 1450);
        item.ElevationMm.Should().Be(1450);
        (await admin.GetAsync<CatalogueItemResponse>($"/api/v1/catalogue/items/{item.Id}")).ElevationMm.Should().Be(1450);

        using var tooHigh = await admin.Send(HttpMethod.Post, AdminItems, NewItem() with { ElevationMm = 5001 });
        tooHigh.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await CatalogueItemAsync()).ElevationMm.Should().Be(0, "floor-standing is the default");
    }

    [Fact]
    public async Task Item_labels_are_saved_as_plain_text_and_version_1_scenes_are_read_and_saved_as_version_2()
    {
        var (user, design) = await DesignAsync();
        var item = await CatalogueItemAsync();
        SceneItem Sofa(string id, string? label) => new(id, item.Id, null, new ScenePosition(1000, 1000, 0), 0, new SceneDimensions(2000, 900, 800), false, label);

        // A stored version 1 scene (every design before ADR-119) is served as version 2.
        await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().Where(x => x.Id == design.Id)
            .ExecuteUpdateAsync(u => u.SetProperty(x => x.SceneJson, SceneDocumentJson.Serialize(SceneLimits.Empty() with { SchemaVersion = 1 })), _ct));
        var loaded = await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}");
        loaded.Scene.SchemaVersion.Should().Be(2);

        // An app that still sends version 1 is accepted; what is stored is version 2, with the label trimmed.
        var scene = SceneLimits.Empty() with { SchemaVersion = 1, Items = [Sofa("i1", "  Fan "), Sofa("i2", null)] };
        using (var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", scene, loaded.Version))
        {
            saved.StatusCode.Should().Be(HttpStatusCode.OK, await saved.Content.ReadAsStringAsync(_ct));
            var updated = await saved.ReadAsync<DesignResponse>();
            updated.Scene.SchemaVersion.Should().Be(2);
            updated.Scene.Items.Select(i => i.Label).Should().Equal("Fan", null);
            loaded = updated;
        }

        await Factory.WithDbAsync(async d =>
        {
            var row = await d.Designs.IgnoreQueryFilters().AsNoTracking().SingleAsync(x => x.Id == design.Id, _ct);
            row.SceneSchemaVersion.Should().Be(2);
            row.SceneJson.Should().Contain("\"label\":\"Fan\"").And.Contain("\"schemaVersion\":2");
        });

        var refused = SceneLimits.Empty() with { Items = [Sofa("i1", "<img src=x onerror=alert(1)>"), Sofa("i2", new string('x', 61)), Sofa("i3", "Fan\u0000")] };
        using var response = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{design.Id}/scene", refused, loaded.Version);
        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var errors = (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("scene").EnumerateArray().Select(e => e.GetString()).ToList();
        errors.Should().Equal(
            "Item i1 label must be plain text, without < or > or control characters.",
            "Item i2 label must be 1 to 60 characters.",
            "Item i3 label must be plain text, without < or > or control characters.");
    }

    private static CatalogueItemRequest NewItem() =>
        new("Sofa " + Guid.NewGuid().ToString("N")[..8], CatalogueCategory.Living, 2000, 900, 800, 0.5m, 2m,
            [new CatalogueVariantDto("Grey", "#A1B2C3")], "CC0-1.0", null, null);

    private async Task<CatalogueItemResponse> CatalogueItemAsync(int? elevationMm = null)
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        using var response = await admin.Send(HttpMethod.Post, AdminItems, NewItem() with { ElevationMm = elevationMm });
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<CatalogueItemResponse>();
    }

    private async Task<(SignedIn User, DesignResponse Design)> DesignAsync()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.House);
        var room = await user.CreateRoomAsync(project.Id);
        return (user, await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}"));
    }
}
