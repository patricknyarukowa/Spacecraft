using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 15: the plot, its ground and the garden (PLAN section 21, ADR-146 to ADR-151). The plot is in the shared
/// layout; the garden is each version's, saved with the house and checked against the version's row version.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class OutdoorTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    // ---- The ground choice on a new house ----

    [Fact]
    public async Task A_house_created_as_sloped_has_a_sloped_plot_at_once_and_a_flat_one_waits_for_the_editor()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);

        var sloped = await CreateAsync(user, new CreateProjectRequest("Hillside", ProjectType.House, null, null, Ground: "sloped"));
        var opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{sloped.Id}/house");
        opened.LayoutVersion.Should().NotBeNull("a sloped house has its layout from the start");
        opened.Layout.SchemaVersion.Should().Be(2);
        opened.Layout.Plot.Should().NotBeNull();
        opened.Layout.Plot!.Ground.Mode.Should().Be("sloped");
        opened.Layout.Plot.Outline.Should().BeEmpty("the editor draws it round the house when it opens");
        opened.Layout.Floors.Should().ContainSingle().Which.Level.Should().Be(0);

        foreach (var ground in new string?[] { "flat", null })
        {
            var flat = await CreateAsync(user, new CreateProjectRequest("Flat", ProjectType.House, null, null, Ground: ground));
            var flatOpened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{flat.Id}/house");
            flatOpened.LayoutVersion.Should().BeNull();
            flatOpened.Layout.Plot.Should().BeNull("flat is how every house already is");
        }
    }

    [Fact]
    public async Task The_ground_choice_is_flat_or_sloped_and_for_a_house_only()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var before = await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().CountAsync(p => p.OwnerId == user.Account.Id, _ct));

        foreach (var request in new[]
        {
            new CreateProjectRequest("Room", ProjectType.Room, null, null, Ground: "sloped"),
            new CreateProjectRequest("Room", ProjectType.Room, null, null, Ground: "flat"),
            new CreateProjectRequest("House", ProjectType.House, null, null, Ground: "steep"),
        })
        {
            using var response = await user.Send(HttpMethod.Post, "/api/v1/projects", request);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("ground").EnumerateArray().Should().NotBeEmpty();
        }

        (await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().CountAsync(p => p.OwnerId == user.Account.Id, _ct))).Should().Be(before);
    }

    // ---- The plot in the layout ----

    [Fact]
    public async Task The_plot_is_saved_in_the_shared_layout_and_a_version_1_layout_is_stored_as_version_2()
    {
        var (user, house, _, current) = await OpenHouseAsync();
        var plot = new HousePlotDocument(
            [new PlotPoint(-15000, -10000), new PlotPoint(15000, -10000), new PlotPoint(15000, 10000), new PlotPoint(-15000, 10000)],
            new HouseGroundDocument("sloped", [new HeightPoint("h1", -15000, -10000, 0), new HeightPoint("h2", 15000, 10000, -2500)], "grass",
                [new CoverArea("a1", "rock", [new PlotPoint(5000, 5000), new PlotPoint(9000, 5000), new PlotPoint(9000, 8000)])]));
        var layout = new HouseLayoutDocument(2, [new HouseFloorDocument(0, "Ground floor", 2800)], [], [], plot);

        var saved = await SaveAsync(user, house.Id, Empty(current.Id) with { Layout = layout });

        var opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        opened.Layout.Plot.Should().BeEquivalentTo(plot, o => o.WithStrictOrdering());

        var v1 = new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground floor", 2800)], [], []);
        await SaveAsync(user, house.Id, Empty(current.Id) with { Layout = v1, LayoutVersion = saved.LayoutVersion });
        var stored = await Factory.WithDbAsync(d => d.HouseLayouts.IgnoreQueryFilters().Where(l => l.ProjectId == house.Id).Select(l => l.SchemaVersion).SingleAsync(_ct));
        stored.Should().Be(2);
    }

    [Fact]
    public async Task A_plot_that_breaks_the_rules_is_refused_with_the_shared_message()
    {
        var (user, house, _, current) = await OpenHouseAsync();
        var crossing = new HousePlotDocument(
            [new PlotPoint(0, 0), new PlotPoint(10000, 10000), new PlotPoint(10000, 0), new PlotPoint(0, 10000)],
            new HouseGroundDocument("flat", [], "grass", []));
        var layout = new HouseLayoutDocument(2, [new HouseFloorDocument(0, "Ground floor", 2800)], [], [], crossing);

        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Layout = layout });

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("layout")[0].GetString().Should().Be("The plot's sides can't cross.");
    }

    // ---- The garden, per version ----

    [Fact]
    public async Task A_garden_is_saved_with_the_version_read_back_counted_and_its_items_catalogued()
    {
        var tree = await OutdoorItemAsync();
        var (user, house, opened, current) = await OpenHouseAsync();
        var garden = Garden(tree.Id) with
        {
            Fences = [new GardenFence("fe1", "picket", [new PlotPoint(-5000, -5000), new PlotPoint(5000, -5000)], 1200, "#f5f5f0", [new GardenGate("ga1", "single", 5000, 1000)])],
        };
        current.Garden.Should().BeEquivalentTo(OutdoorRules.EmptyGarden(), "a version has an empty garden until one is saved");

        var saved = await SaveAsync(user, house.Id, Empty(current.Id) with { Garden = garden, FinishesVersion = current.Version });

        var after = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}");
        after.Garden.Fences.Single().Colour.Should().Be("#F5F5F0", "colours are stored in one spelling");
        after.Garden.Items.Should().ContainSingle().Which.CatalogueItemId.Should().Be(tree.Id);
        after.Catalogue.Select(c => c.Id).Should().Contain(tree.Id);
        after.Version.Should().Be(saved.FinishesVersion);
        var summary = (await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house")).Versions.Single(v => v.Id == current.Id);
        summary.ItemCount.Should().Be(1, "garden items count with the rooms' items");
        _ = opened;
    }

    [Fact]
    public async Task A_garden_needs_the_version_it_was_read_at_and_shares_it_with_the_outside_finishes()
    {
        var tree = await OutdoorItemAsync();
        var (user, house, _, current) = await OpenHouseAsync();

        using var missing = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Garden = Garden(tree.Id) });
        missing.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        // Another tab changes the outside finishes: the garden saved against the old version is stale.
        await SaveAsync(user, house.Id, Empty(current.Id) with { Finishes = HouseRules.DefaultFinishes() with { Roof = new RoofFinish("plain", "#333333") }, FinishesVersion = current.Version });
        using var stale = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Garden = Garden(tree.Id), FinishesVersion = current.Version });

        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        (await stale.ReadProblemAsync()).GetProperty("stale").EnumerateArray().Select(e => e.GetString()).Should().Equal($"finishes:{current.Id}");
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}")).Garden.Items.Should().BeEmpty();
    }

    [Fact]
    public async Task A_garden_that_breaks_the_rules_or_places_an_unknown_item_is_refused_and_nothing_is_saved()
    {
        var tree = await OutdoorItemAsync();
        var (user, house, opened, current) = await OpenHouseAsync();
        var room = opened.Rooms.Single();
        var gardens = new[]
        {
            (Garden(tree.Id) with { Paths = [new GardenPath("pa1", "gravel", [new PlotPoint(0, 0)], 900)] }, "A path has 2 to 64 points."),
            (Garden(Guid.NewGuid()), "Garden item g1 uses a catalogue item that does not exist."),
            (Garden(tree.Id) with { Items = [Tree(tree.Id) with { DimensionsMm = new SceneDimensions(5000, 1000, 3000) }] }, "Garden item g1 must stay between 0.5x and 2x its catalogue size."),
        };

        foreach (var (garden, message) in gardens)
        {
            var request = Empty(current.Id) with
            {
                Garden = garden,
                FinishesVersion = current.Version,
                Rooms = [new HouseRoomChange(room.Id, room.Version, "Renamed", 0, 0, 0, 0, room.Geometry)],
            };
            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", request);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await response.ReadProblemAsync()).GetProperty("errors").GetProperty("garden")[0].GetString().Should().Be(message);
        }

        (await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house")).Rooms.Single().Name.Should().NotBe("Renamed");
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}")).Garden.Items.Should().BeEmpty();
    }

    [Fact]
    public async Task A_save_with_an_empty_entry_in_any_list_is_refused_and_nothing_changes()
    {
        var tree = await OutdoorItemAsync();
        var (user, house, opened, current) = await OpenHouseAsync();
        var room = opened.Rooms.Single();
        var valid = Empty(current.Id) with
        {
            Garden = Garden(tree.Id),
            FinishesVersion = current.Version,
            Layout = new HouseLayoutDocument(2, [new HouseFloorDocument(0, "Ground floor", 2800)], [], []),
            Rooms = [new HouseRoomChange(room.Id, room.Version, "Renamed", 0, 0, 0, 0, room.Geometry)],
        };

        // The found-by-review garden case, the Phase 14 save lists and the layout's floors.
        foreach (var path in new[] { "created", "rooms", "scenes", "deleted", "garden.surfaces", "garden.paths", "garden.pools", "layout.floors" })
        {
            var body = JsonSerializer.SerializeToNode(valid, TestAccounts.Json)!.AsObject();
            var parts = path.Split('.');
            var list = parts.Length == 1 ? body : body[parts[0]]!.AsObject();
            list[parts[^1]] = new JsonArray((JsonNode?)null);

            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", body);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, $"a null entry in {path} is refused");
            (await response.Content.ReadAsStringAsync(_ct)).Should().NotContain("Exception", "no exception details reach the client");
        }

        (await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house")).Rooms.Single().Name.Should().NotBe("Renamed");
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}")).Garden.Items.Should().BeEmpty();
    }

    [Fact]
    public async Task A_copied_version_has_the_gardens_copy_and_a_blank_one_an_empty_garden()
    {
        var tree = await OutdoorItemAsync();
        var (user, house, _, current) = await OpenHouseAsync();
        await SaveAsync(user, house.Id, Empty(current.Id) with { Garden = Garden(tree.Id), FinishesVersion = current.Version });

        var copy = await CreateVersionAsync(user, house.Id, "Proposal A", current.Id);
        var blank = await CreateVersionAsync(user, house.Id, "Proposal B", null);

        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{copy.Id}")).Garden.Items.Should().ContainSingle();
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{blank.Id}")).Garden.Should().BeEquivalentTo(OutdoorRules.EmptyGarden());

        // The copy's garden is its own.
        var copyVersion = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{copy.Id}");
        await SaveAsync(user, house.Id, Empty(copy.Id) with { Garden = OutdoorRules.EmptyGarden(), FinishesVersion = copyVersion.Version });
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}")).Garden.Items.Should().ContainSingle();
    }

    [Fact]
    public async Task Another_users_version_cannot_take_a_garden_and_nothing_changes()
    {
        var tree = await OutdoorItemAsync();
        var (owner, ownerHouse, _, ownerCurrent) = await OpenHouseAsync();
        var (intruder, house, _, current) = await OpenHouseAsync();

        // Their version through my house, and my version through their house: both 404.
        using var viaMine = await intruder.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house",
            Empty(ownerCurrent.Id) with { Garden = Garden(tree.Id), FinishesVersion = ownerCurrent.Version });
        viaMine.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var viaTheirs = await intruder.Send(HttpMethod.Put, $"/api/v1/projects/{ownerHouse.Id}/house",
            Empty(ownerCurrent.Id) with { Garden = Garden(tree.Id), FinishesVersion = ownerCurrent.Version });
        viaTheirs.StatusCode.Should().Be(HttpStatusCode.NotFound);

        (await owner.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{ownerCurrent.Id}")).Garden.Items.Should().BeEmpty();
        using var read = await intruder.Get($"/api/v1/house-versions/{ownerCurrent.Id}");
        read.StatusCode.Should().Be(HttpStatusCode.NotFound);
        _ = current;
    }

    // ---- Helpers ----

    private static SaveHouseRequest Empty(Guid versionId) => new(versionId, null, null, null, null, [], [], [], []);

    private static SceneItem Tree(Guid catalogueId) =>
        new("g1", catalogueId, null, new ScenePosition(8000, 2000, 0), 30, new SceneDimensions(1000, 1000, 3000), false);

    private static HouseGardenDocument Garden(Guid catalogueId) => OutdoorRules.EmptyGarden() with
    {
        Surfaces = [new GardenSurface("sf1", "lawn", [new PlotPoint(6000, 0), new PlotPoint(12000, 0), new PlotPoint(12000, 6000), new PlotPoint(6000, 6000)], 0, false)],
        Pools = [new GardenPool("po1", "pool", "rectangle", -8000, 5000, 4000, 8000, 90, [], 1200, 2000, 1000, "paving-sandstone", 0)],
        Items = [Tree(catalogueId)],
    };

    private async Task<ProjectResponse> CreateAsync(SignedIn user, CreateProjectRequest request)
    {
        using var response = await user.Send(HttpMethod.Post, "/api/v1/projects", request);
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<ProjectResponse>();
    }

    private async Task<SaveHouseResponse> SaveAsync(SignedIn user, Guid houseId, SaveHouseRequest request)
    {
        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{houseId}/house", request);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<SaveHouseResponse>();
    }

    private async Task<(SignedIn User, ProjectResponse House, HouseResponse Opened, HouseVersionResponse Current)> OpenHouseAsync()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        await user.CreateRoomAsync(house.Id, "Lounge");
        var opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        var current = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{opened.Versions.Single(v => v.IsCurrentState).Id}");
        return (user, house, opened, current);
    }

    private async Task<HouseVersionSummary> CreateVersionAsync(SignedIn user, Guid houseId, string name, Guid? duplicateFrom)
    {
        using var response = await user.Send(HttpMethod.Post, $"/api/v1/projects/{houseId}/house-versions", new CreateHouseVersionRequest(name, duplicateFrom));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<HouseVersionSummary>();
    }

    private async Task<CatalogueItemResponse> OutdoorItemAsync()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        using var response = await admin.Send(HttpMethod.Post, "/api/v1/admin/catalogue/items",
            new CatalogueItemRequest("Tree " + Guid.NewGuid().ToString("N")[..8], CatalogueCategory.Outdoor, 1000, 1000, 3000, 0.5m, 2m, [], "CC0-1.0", null, null));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<CatalogueItemResponse>();
    }
}
