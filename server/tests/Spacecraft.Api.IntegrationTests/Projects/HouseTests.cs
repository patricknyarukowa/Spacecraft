using System.Net;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Maintenance;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 14: a whole house in one editor (PLAN section 20, ADR-140 to ADR-145). Opening a house moves its rooms'
/// designs to house versions; one save changes everything or nothing; versions cover every room. Another user's ids
/// on every route are covered by <see cref="OwnershipMatrixTests"/>; ids from elsewhere inside a save are tested here.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class HouseTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    private static SceneDocument Evening => SceneLimits.Empty() with { Lighting = new SceneLighting("evening") };

    // ---- Opening and moving existing houses over ----

    [Fact]
    public async Task Opening_a_house_makes_versions_from_its_rooms_designs_once()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House, "Old house");
        var kitchen = await user.CreateRoomAsync(house.Id, "Kitchen");
        var lounge = await user.CreateRoomAsync(house.Id, "Lounge");
        var study = await user.CreateRoomAsync(house.Id, "Study", floorLevel: 1);

        // Designs as rooms had them before Phase 14: proposals per room, by name.
        await AddLegacyProposalAsync(kitchen.Id, "Proposal A", evening: true);
        await AddLegacyProposalAsync(kitchen.Id, " proposal a ");
        await AddLegacyProposalAsync(lounge.Id, "PROPOSAL A");
        await AddLegacyProposalAsync(lounge.Id, "Blue");

        var opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");

        opened.Versions.Select(v => v.Name).Should().Equal("Current state", "Proposal A", "proposal a (2)", "Blue");
        opened.Versions[0].IsCurrentState.Should().BeTrue();
        opened.LayoutVersion.Should().BeNull("nothing has been saved yet");
        opened.Layout.Floors.Select(f => (f.Level, f.Name, f.HeightMm)).Should().Equal((0, "Ground floor", 2750), (1, "First floor", 2750));
        opened.Rooms.Should().HaveCount(3).And.OnlyContain(r => !r.Placed && r.PlanRotationDeg == 0);
        var perRoom = await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().Where(x => d.Rooms.IgnoreQueryFilters().Any(r => r.Id == x.RoomId && r.ProjectId == house.Id))
            .GroupBy(x => x.RoomId).Select(g => new { g.Key, Count = g.Count(), Versions = g.Select(x => x.HouseVersionId).Distinct().Count() })
            .ToListAsync(_ct));
        perRoom.Should().HaveCount(3).And.OnlyContain(r => r.Count == 4 && r.Versions == 4, "each room has one design per version");

        // The study had no Proposal A: it got a copy of its current state; the kitchen keeps its evening scene.
        var a = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{opened.Versions[1].Id}");
        a.Rooms.Should().HaveCount(3);
        a.Rooms.Single(r => r.RoomId == kitchen.Id).Scene.Lighting.Mode.Should().Be("evening");
        a.Rooms.Single(r => r.RoomId == study.Id).Scene.Should().BeEquivalentTo(SceneLimits.Empty());
        a.Finishes.Should().BeEquivalentTo(HouseRules.DefaultFinishes());

        var again = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        again.Versions.Select(v => v.Id).Should().Equal(opened.Versions.Select(v => v.Id), "a house is moved over once");
        _ = lounge;
    }

    [Fact]
    public async Task Two_tabs_opening_an_old_house_at_once_move_it_over_once()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        var kitchen = await user.CreateRoomAsync(house.Id, "Kitchen");
        var lounge = await user.CreateRoomAsync(house.Id, "Lounge");
        await AddLegacyProposalAsync(kitchen.Id, "Proposal A");
        await AddLegacyProposalAsync(lounge.Id, "Proposal B");
        // Rooms made before Phase 14 had no house version: undo what creating them did.
        await Factory.WithDbAsync(async d =>
        {
            await d.Designs.IgnoreQueryFilters().Where(x => x.RoomId == kitchen.Id || x.RoomId == lounge.Id)
                .ExecuteUpdateAsync(u => u.SetProperty(x => x.HouseVersionId, (Guid?)null), _ct);
            await d.HouseVersions.IgnoreQueryFilters().Where(v => v.ProjectId == house.Id).ExecuteDeleteAsync(_ct);
        });

        var opens = await Task.WhenAll(Enumerable.Range(0, 6).Select(async _ =>
        {
            using var response = await user.Get($"/api/v1/projects/{house.Id}/house");
            return response.StatusCode;
        }));

        opens.Should().OnlyContain(s => s == HttpStatusCode.OK);
        var names = await Factory.WithDbAsync(d => d.HouseVersions.IgnoreQueryFilters().Where(v => v.ProjectId == house.Id)
            .OrderByDescending(v => v.IsCurrentState).ThenBy(v => v.CreatedAt).Select(v => v.Name).ToListAsync(_ct));
        names.Should().Equal("Current state", "Proposal A", "Proposal B");
        (await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().CountAsync(x => x.RoomId == kitchen.Id || x.RoomId == lounge.Id, _ct)))
            .Should().Be(6, "each room has exactly one design per version");
    }

    [Fact]
    public async Task A_house_with_more_than_the_limit_keeps_every_version_but_cannot_add_another()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        var room = await user.CreateRoomAsync(house.Id);
        for (var i = 1; i <= HouseRules.MaxVersions + 1; i++)
        {
            await AddLegacyProposalAsync(room.Id, $"Idea {i}");
        }

        var opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        opened.Versions.Should().HaveCount(HouseRules.MaxVersions + 2);

        using var more = await user.Send(HttpMethod.Post, $"/api/v1/projects/{house.Id}/house-versions", new CreateHouseVersionRequest("One more", null));
        more.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await more.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("house_version_limit_reached");
    }

    [Fact]
    public async Task Only_a_house_opens_in_the_house_editor()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var single = await user.CreateProjectAsync(ProjectType.Room);

        using var response = await user.Get($"/api/v1/projects/{single.Id}/house");

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("not_a_house");
    }

    // ---- The one save ----

    [Fact]
    public async Task One_save_creates_changes_and_deletes_rooms_with_the_layout_finishes_and_scenes()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 3);
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: current.Id);
        var (kept, moved, gone) = (opened.Rooms[0], opened.Rooms[1], opened.Rooms[2]);
        var goneFile = StorageKeys.RoomPrefix(user.Account.Id, house.Id, gone.Id) + "marker.txt";
        await PutFileAsync(goneFile);
        var keptScene = current.Rooms.Single(r => r.RoomId == kept.Id);
        var layout = new HouseLayoutDocument(1,
            [new HouseFloorDocument(0, "Ground", 2800), new HouseFloorDocument(1, "Upstairs", 2750)],
            [],
            [new HouseRoofDocument("r1", 1, "gable", 0, 0, 8000, 6000, 0, 35, 300)]);

        var request = new SaveHouseRequest(
            current.Id,
            layout,
            null,
            new HouseFinishesDocument(1, new OutsideWallsFinish("#aabbcc"), new RoofFinish("roof-metal", "#334455")),
            current.Version,
            [new NewHouseRoom("new-1", "Bedroom", 1, 0, 0, 90, RoomShapes.Rectangle(3000, 3000), Evening)],
            [new HouseRoomChange(moved.Id, moved.Version, "Moved lounge", 0, 4100, -2000, 270, RoomShapes.Rectangle(5000, 4000))],
            [new HouseSceneChange(kept.Id, keptScene.DesignId, keptScene.Version, Evening)],
            [new DeletedHouseRoom(gone.Id, gone.Version)]);
        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", request);

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        var saved = await response.ReadAsync<SaveHouseResponse>();
        var bedroomId = saved.Created["new-1"];
        saved.LayoutVersion.Should().NotBeNull();
        saved.Rooms.Select(r => r.Id).Should().BeEquivalentTo([moved.Id, kept.Id, bedroomId]);

        var after = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        after.LayoutVersion.Should().Be(saved.LayoutVersion);
        after.Layout.Floors.Select(f => f.Name).Should().Equal("Ground", "Upstairs");
        after.Layout.Roofs.Should().ContainSingle();
        after.Rooms.Select(r => r.Id).Should().BeEquivalentTo([kept.Id, moved.Id, bedroomId]);
        var movedAfter = after.Rooms.Single(r => r.Id == moved.Id);
        (movedAfter.Name, movedAfter.PlanXMm, movedAfter.PlanYMm, movedAfter.PlanRotationDeg, movedAfter.Placed).Should().Be(("Moved lounge", 4100, -2000, 270, true));
        movedAfter.Geometry.Corners.Should().Contain(c => c.X == 5000);
        movedAfter.Version.Should().Be(saved.Rooms.Single(r => r.Id == moved.Id).Version);
        var bedroom = after.Rooms.Single(r => r.Id == bedroomId);
        (bedroom.FloorLevel, bedroom.PlanRotationDeg).Should().Be((1, 90));

        var currentAfter = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}");
        currentAfter.Finishes.OutsideWalls.Colour.Should().Be("#AABBCC");
        currentAfter.Finishes.Roof.MaterialId.Should().Be("roof-metal");
        currentAfter.Version.Should().Be(saved.FinishesVersion);
        currentAfter.Rooms.Single(r => r.RoomId == kept.Id).Scene.Lighting.Mode.Should().Be("evening");
        currentAfter.Rooms.Single(r => r.RoomId == bedroomId).Scene.Lighting.Mode.Should().Be("evening");

        // The new room has its part of every version; the proposal kept its own finishes.
        var proposalAfter = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{proposal.Id}");
        proposalAfter.Rooms.Select(r => r.RoomId).Should().BeEquivalentTo([kept.Id, moved.Id, bedroomId]);
        proposalAfter.Rooms.Single(r => r.RoomId == bedroomId).Scene.Lighting.Mode.Should().Be("evening");
        proposalAfter.Rooms.Single(r => r.RoomId == kept.Id).Scene.Lighting.Mode.Should().Be("day", "only the open version's scene was saved");
        proposalAfter.Finishes.Should().BeEquivalentTo(HouseRules.DefaultFinishes());

        // The deleted room went the way DELETE /rooms/{id} goes: its files through the deletion outbox.
        await Factory.WithDbAsync(async d =>
        {
            (await d.Rooms.IgnoreQueryFilters().AnyAsync(r => r.Id == gone.Id, _ct)).Should().BeFalse();
            (await d.Designs.IgnoreQueryFilters().AnyAsync(x => x.RoomId == gone.Id, _ct)).Should().BeFalse();
            var prefix = StorageKeys.RoomPrefix(user.Account.Id, house.Id, gone.Id);
            (await d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix && s.Reason == "RoomDeleted", _ct)).Should().BeTrue();
        });
    }

    [Fact]
    public async Task A_stale_part_fails_the_whole_save_and_names_what_changed()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 2);
        var (a, b) = (opened.Rooms[0], opened.Rooms[1]);
        var sceneA = current.Rooms.Single(r => r.RoomId == a.Id);

        // Another tab renames room b.
        using var other = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/rooms/{b.Id}", new UpdateRoomRequest("Renamed elsewhere", 0), b.Version);
        other.StatusCode.Should().Be(HttpStatusCode.OK);

        var request = Empty(current.Id) with
        {
            Created = [new NewHouseRoom("new-1", "Extra", 0, 9000, 0, 0, RoomShapes.Rectangle(3000, 3000), SceneLimits.Empty())],
            Rooms = [new HouseRoomChange(b.Id, b.Version, "Mine", 0, 0, 0, 0, b.Geometry)],
            Scenes = [new HouseSceneChange(a.Id, sceneA.DesignId, sceneA.Version, Evening)],
        };
        using var stale = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", request);

        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        var problem = await stale.ReadProblemAsync();
        problem.GetProperty("code").GetString().Should().Be("stale_version");
        problem.GetProperty("stale").EnumerateArray().Select(e => e.GetString()).Should().Equal($"room:{b.Id}");
        var after = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        after.Rooms.Should().HaveCount(2, "the new room was not created");
        after.Rooms.Single(r => r.Id == b.Id).Name.Should().Be("Renamed elsewhere");
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{current.Id}")).Rooms.Single(r => r.RoomId == a.Id).Scene.Lighting.Mode
            .Should().Be("day", "the scene in the same save was not saved");

        // Each kind of part is checked: the layout, the finishes and a scene.
        var layout = new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2800)], [], []);
        using var first = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Layout = layout });
        first.StatusCode.Should().Be(HttpStatusCode.OK);
        var newer = await first.ReadAsync<SaveHouseResponse>();
        using var staleLayout = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Layout = layout, LayoutVersion = null });
        (await staleLayout.ReadProblemAsync()).GetProperty("stale").EnumerateArray().Select(e => e.GetString()).Should().Equal("layout");
        using var okLayout = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Layout = layout, LayoutVersion = newer.LayoutVersion });
        okLayout.StatusCode.Should().Be(HttpStatusCode.OK);

        var finishes = HouseRules.DefaultFinishes();
        using var savedFinishes = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Finishes = finishes, FinishesVersion = current.Version });
        savedFinishes.StatusCode.Should().Be(HttpStatusCode.OK);
        using var staleFinishes = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Finishes = finishes, FinishesVersion = current.Version });
        (await staleFinishes.ReadProblemAsync()).GetProperty("stale").EnumerateArray().Select(e => e.GetString()).Should().Equal($"finishes:{current.Id}");

        using var savedScene = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Scenes = [new HouseSceneChange(a.Id, sceneA.DesignId, sceneA.Version, Evening)] });
        savedScene.StatusCode.Should().Be(HttpStatusCode.OK);
        using var staleScene = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with { Scenes = [new HouseSceneChange(a.Id, sceneA.DesignId, sceneA.Version, SceneLimits.Empty())] });
        (await staleScene.ReadProblemAsync()).GetProperty("stale").EnumerateArray().Select(e => e.GetString()).Should().Equal($"design:{sceneA.DesignId}");
    }

    [Fact]
    public async Task Two_saves_of_the_same_room_at_once_cannot_both_win()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 1);
        var room = opened.Rooms[0];

        var saves = Enumerable.Range(0, 6).Select(async i =>
        {
            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with
            {
                Rooms = [new HouseRoomChange(room.Id, room.Version, $"Name {i}", 0, i * 100, 0, 0, room.Geometry)],
            });
            return response.StatusCode;
        });
        var results = await Task.WhenAll(saves);

        results.Count(s => s == HttpStatusCode.OK).Should().Be(1, string.Join(", ", results));
        results.Count(s => s == HttpStatusCode.PreconditionFailed).Should().Be(results.Length - 1);
    }

    [Fact]
    public async Task Ids_from_another_house_or_version_in_a_save_are_not_found_and_change_nothing()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 1);
        var (_, otherHouse, otherOpened, otherCurrent) = await OpenHouseAsync(rooms: 1, user);
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: null);
        var room = opened.Rooms[0];
        var foreign = otherOpened.Rooms[0];
        var sceneInProposal = (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{proposal.Id}")).Rooms.Single();
        var foreignScene = otherCurrent.Rooms.Single();

        SaveHouseRequest[] attempts =
        [
            Empty(otherCurrent.Id),
            Empty(current.Id) with { Rooms = [new HouseRoomChange(foreign.Id, foreign.Version, "Stolen", 0, 0, 0, 0, foreign.Geometry)] },
            Empty(current.Id) with { Deleted = [new DeletedHouseRoom(foreign.Id, foreign.Version)] },
            Empty(current.Id) with { Scenes = [new HouseSceneChange(foreign.Id, foreignScene.DesignId, foreignScene.Version, Evening)] },
            Empty(current.Id) with { Scenes = [new HouseSceneChange(room.Id, foreignScene.DesignId, foreignScene.Version, Evening)] },
            Empty(current.Id) with { Scenes = [new HouseSceneChange(room.Id, sceneInProposal.DesignId, sceneInProposal.Version, Evening)] },
        ];
        foreach (var attempt in attempts)
        {
            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", attempt);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, await response.Content.ReadAsStringAsync(_ct));
        }

        (await user.GetAsync<HouseResponse>($"/api/v1/projects/{otherHouse.Id}/house")).Rooms.Single().Name.Should().Be(foreign.Name);
        (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{proposal.Id}")).Rooms.Single().Scene.Lighting.Mode.Should().Be("day");
    }

    [Fact]
    public async Task Another_users_room_design_or_version_inside_a_save_is_not_found_and_changes_nothing()
    {
        var (owner, ownerHouse, ownerOpened, ownerCurrent) = await OpenHouseAsync(rooms: 1);
        var (intruder, house, _, current) = await OpenHouseAsync(rooms: 1);
        var ownerRoom = ownerOpened.Rooms[0];
        var ownerScene = ownerCurrent.Rooms.Single();
        var before = await SnapshotAsync(owner.Account.Id);

        SaveHouseRequest[] attempts =
        [
            Empty(ownerCurrent.Id),
            Empty(current.Id) with { Rooms = [new HouseRoomChange(ownerRoom.Id, ownerRoom.Version, "Stolen", 0, 0, 0, 0, ownerRoom.Geometry)] },
            Empty(current.Id) with { Deleted = [new DeletedHouseRoom(ownerRoom.Id, ownerRoom.Version)] },
            Empty(current.Id) with { Scenes = [new HouseSceneChange(ownerRoom.Id, ownerScene.DesignId, ownerScene.Version, Evening)] },
            Empty(current.Id) with { Scenes = [new HouseSceneChange(current.Rooms.Single().RoomId, ownerScene.DesignId, ownerScene.Version, Evening)] },
        ];
        foreach (var attempt in attempts)
        {
            using var response = await intruder.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", attempt);
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, await response.Content.ReadAsStringAsync(_ct));
        }

        (await SnapshotAsync(owner.Account.Id)).Should().Be(before);
        _ = ownerHouse;
    }

    [Fact]
    public async Task A_save_is_checked_before_anything_is_written()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 1);
        var room = opened.Rooms[0];

        async Task<System.Text.Json.JsonElement> Refused(SaveHouseRequest request)
        {
            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", request);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, await response.Content.ReadAsStringAsync(_ct));
            return await response.ReadProblemAsync();
        }

        var badLayout = new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2600), new HouseFloorDocument(2, "Gap", 2600)], [], []);
        (await Refused(Empty(current.Id) with { Layout = badLayout })).GetProperty("errors").GetProperty("layout")[0].GetString()
            .Should().Be("Floors must follow on from each other with no gaps.");

        // A ceiling taller than its floor allows, in the planner engine's words.
        var low = new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2600)], [], []);
        var tall = RoomShapes.Rectangle(3000, 3000) with { CeilingHeightMm = 2500 };
        (await Refused(Empty(current.Id) with { Layout = low, Rooms = [new HouseRoomChange(room.Id, room.Version, room.Name, 0, 0, 0, 0, tall)] }))
            .GetProperty("errors").GetProperty("layout")[0].GetString().Should().Be($"{room.Name}'s ceiling (2500 mm) is too tall for Ground: at most 2350 mm with the floor above.");

        // A room on a floor the layout doesn't have.
        (await Refused(Empty(current.Id) with { Layout = low, Rooms = [new HouseRoomChange(room.Id, room.Version, room.Name, 3, 0, 0, 0, room.Geometry)] }))
            .GetProperty("errors").GetProperty("layout")[0].GetString().Should().Contain("a floor the house doesn't have");

        (await Refused(Empty(current.Id) with { Created = [new NewHouseRoom("new-1", "Turned", 0, 0, 0, 45, RoomShapes.Rectangle(3000, 3000), SceneLimits.Empty())] }))
            .GetProperty("errors").EnumerateObject().Should().Contain(p => p.Name.Contains("PlanRotationDeg", StringComparison.OrdinalIgnoreCase));
        (await Refused(Empty(current.Id) with
        {
            Created = [.. Enumerable.Range(0, ProjectRules.MaxRoomsPerProject + 1).Select(i => new NewHouseRoom($"k{i}", "R", 0, i * 4000, 0, 0, RoomShapes.Rectangle(3000, 3000), SceneLimits.Empty()))],
        })).GetProperty("errors").TryGetProperty("rooms", out _).Should().BeTrue();
        (await Refused(Empty(current.Id) with { Scenes = [new HouseSceneChange(room.Id, current.Rooms[0].DesignId, current.Rooms[0].Version, SceneLimits.Empty() with { SchemaVersion = 9 })] }))
            .GetProperty("errors").GetProperty("scenes[0]")[0].GetString().Should().Be("schemaVersion must be 1 or 2.");
        (await Refused(Empty(current.Id) with
        {
            Scenes = [new HouseSceneChange(room.Id, current.Rooms[0].DesignId, current.Rooms[0].Version, SceneLimits.Empty())],
            Deleted = [new DeletedHouseRoom(room.Id, room.Version)],
        })).GetProperty("errors").TryGetProperty("scenes", out _).Should().BeTrue();

        (await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house")).LayoutVersion.Should().BeNull("nothing was saved");
    }

    [Fact]
    public async Task A_save_cannot_take_a_house_past_the_room_limit()
    {
        var (user, house, _, current) = await OpenHouseAsync(rooms: 1);
        await Factory.WithDbAsync(async d =>
        {
            var project = await d.Projects.IgnoreQueryFilters().SingleAsync(p => p.Id == house.Id, _ct);
            var geometry = RoomGeometryJson.Validate(RoomRules.DefaultGeometry());
            for (var i = 0; i < ProjectRules.MaxRoomsPerProject - 2; i++)
            {
                d.Rooms.Add(Room.Create(project, $"Filler {i}", 0, i + 10, geometry, null, DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });

        using var over = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with
        {
            Created = [new NewHouseRoom("a", "A", 0, 0, 0, 0, RoomShapes.Rectangle(3000, 3000), SceneLimits.Empty()), new NewHouseRoom("b", "B", 0, 0, 0, 0, RoomShapes.Rectangle(3000, 3000), SceneLimits.Empty())],
        });

        over.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await over.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("room_limit_reached");
    }

    // ---- Versions ----

    [Fact]
    public async Task Versions_are_blank_or_copies_renamed_and_deleted_with_every_room_s_part()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 2);
        var scene = current.Rooms[0];
        using var furnished = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with
        {
            Scenes = [new HouseSceneChange(scene.RoomId, scene.DesignId, scene.Version, Evening)],
            Finishes = new HouseFinishesDocument(1, new OutsideWallsFinish("#101010"), new RoofFinish("plain", "#202020")),
            FinishesVersion = current.Version,
        });
        furnished.StatusCode.Should().Be(HttpStatusCode.OK);

        var copy = await CreateVersionAsync(user, house.Id, "Copy", duplicateFrom: current.Id);
        var blank = await CreateVersionAsync(user, house.Id, "Blank", duplicateFrom: null);

        copy.DuplicatedFromId.Should().Be(current.Id);
        var copied = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{copy.Id}");
        copied.Rooms.Should().HaveCount(2);
        copied.Rooms.Single(r => r.RoomId == scene.RoomId).Scene.Lighting.Mode.Should().Be("evening");
        copied.Finishes.OutsideWalls.Colour.Should().Be("#101010");
        var empty = await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{blank.Id}");
        empty.Rooms.Should().HaveCount(2).And.OnlyContain(r => r.Scene.Lighting.Mode == "day");
        empty.Finishes.Should().BeEquivalentTo(HouseRules.DefaultFinishes());

        using var renamed = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/house-versions/{copy.Id}", new UpdateHouseVersionRequest("Proposal B"), copy.Version);
        renamed.StatusCode.Should().Be(HttpStatusCode.OK);
        using var staleRename = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/house-versions/{copy.Id}", new UpdateHouseVersionRequest("Late"), copy.Version);
        staleRename.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        (await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().Where(x => x.HouseVersionId == copy.Id).Select(x => x.Name).Distinct().ToListAsync(_ct)))
            .Should().Equal("Proposal B");

        using var thumb = await user.Send(HttpMethod.Put, $"/api/v1/house-versions/{copy.Id}/thumbnail", null);
        thumb.StatusCode.Should().NotBe(HttpStatusCode.OK, "a thumbnail needs a file");
        using var thumbnail = await user.UploadAsync($"/api/v1/house-versions/{copy.Id}/thumbnail", TestFiles.Png(64, 48));
        thumbnail.StatusCode.Should().Be(HttpStatusCode.OK, await thumbnail.Content.ReadAsStringAsync(_ct));
        (await thumbnail.ReadAsync<HouseVersionSummary>()).ThumbnailUrl.Should().NotBeNull();

        using var deleteCurrent = await user.Send(HttpMethod.Delete, $"/api/v1/house-versions/{current.Id}");
        deleteCurrent.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await deleteCurrent.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("current_state_version");
        using var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/house-versions/{copy.Id}");
        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        await Factory.WithDbAsync(async d =>
        {
            (await d.Designs.IgnoreQueryFilters().AnyAsync(x => x.HouseVersionId == copy.Id, _ct)).Should().BeFalse();
            var prefix = StorageKeys.HouseVersionPrefix(user.Account.Id, house.Id, copy.Id);
            (await d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix, _ct)).Should().BeTrue();
        });
        (await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house")).Versions.Select(v => v.Name).Should().Equal("Current state", "Blank");
        _ = opened;
    }

    // ---- Rooms in a house elsewhere ----

    [Fact]
    public async Task A_room_in_a_house_has_its_versions_managed_by_the_house()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 1);
        var room = opened.Rooms[0];
        var design = current.Rooms.Single();

        using var create = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/designs", new CreateDesignRequest("Mine"));
        using var duplicate = await user.Send(HttpMethod.Post, $"/api/v1/designs/{design.DesignId}/duplicate", new DuplicateDesignRequest("Copy"));
        using var rename = await user.Send(HttpMethod.Patch, $"/api/v1/designs/{design.DesignId}", new UpdateDesignRequest("Other"));
        using var delete = await user.Send(HttpMethod.Delete, $"/api/v1/designs/{design.DesignId}");
        foreach (var response in new[] { create, duplicate, rename, delete })
        {
            response.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await response.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("house_room");
        }

        // A single-room project's designs are its own, as before.
        var single = await user.CreateProjectAsync(ProjectType.Room);
        var singleRoom = (await user.GetAsync<List<RoomResponse>>($"/api/v1/projects/{single.Id}/rooms")).Single();
        (await user.DuplicateDesignAsync(singleRoom.CurrentDesignId!.Value)).IsCurrentState.Should().BeFalse();
        _ = house;
    }

    [Fact]
    public async Task A_room_added_to_a_house_by_any_path_gets_its_part_of_every_version()
    {
        var (user, house, _, current) = await OpenHouseAsync(rooms: 1);
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: null);

        var added = await user.CreateRoomAsync(house.Id, "Added");
        using var traced = await user.Send(HttpMethod.Post, $"/api/v1/projects/{house.Id}/rooms/batch",
            new CreateRoomsBatchRequest(null, 0, [new TracedRoomRequest("Traced", RoomShapes.Rectangle(3000, 4000), 5000, 0)]));
        traced.StatusCode.Should().Be(HttpStatusCode.Created);

        foreach (var version in new[] { current.Id, proposal.Id })
        {
            var rooms = (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{version}")).Rooms.Select(r => r.RoomId).ToList();
            rooms.Should().HaveCount(3).And.Contain(added.Id);
        }
    }

    [Fact]
    public async Task A_house_of_one_room_becomes_a_room_project_with_its_versions_as_designs()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 1);
        await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: current.Id);
        var project = await user.GetAsync<ProjectResponse>($"/api/v1/projects/{house.Id}");

        using var changed = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/projects/{house.Id}", new UpdateProjectRequest(project.Name, ProjectType.Room, null), project.Version);

        changed.StatusCode.Should().Be(HttpStatusCode.OK, await changed.Content.ReadAsStringAsync(_ct));
        var designs = await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{opened.Rooms[0].Id}/designs");
        designs.Select(d => d.Name).Should().Equal("Current state", "Proposal A");
        (await user.DuplicateDesignAsync(designs[1].Id, "Proposal B")).Name.Should().Be("Proposal B");
        (await Factory.WithDbAsync(d => d.HouseVersions.IgnoreQueryFilters().CountAsync(v => v.ProjectId == house.Id, _ct))).Should().Be(0);
    }

    [Fact]
    public async Task Purging_a_deleted_house_removes_its_versions_and_layout()
    {
        var (user, house, _, current) = await OpenHouseAsync(rooms: 2);
        await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: current.Id);
        using var layout = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with
        {
            Layout = new HouseLayoutDocument(1, [new HouseFloorDocument(0, "Ground", 2800)], [], []),
        });
        layout.StatusCode.Should().Be(HttpStatusCode.OK);
        await Factory.WithDbAsync(d => d.Projects.IgnoreQueryFilters().Where(p => p.Id == house.Id)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.DeletedAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct));

        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var job = scope.ServiceProvider.GetRequiredService<SoftDeletePurgeJob>();
            await scope.ServiceProvider.GetRequiredService<MaintenanceRunner>().RunAsync(job, _ct);
        }

        await Factory.WithDbAsync(async d =>
        {
            (await d.Projects.IgnoreQueryFilters().AnyAsync(p => p.Id == house.Id, _ct)).Should().BeFalse();
            (await d.HouseVersions.IgnoreQueryFilters().AnyAsync(v => v.ProjectId == house.Id, _ct)).Should().BeFalse();
            (await d.HouseLayouts.IgnoreQueryFilters().AnyAsync(l => l.ProjectId == house.Id, _ct)).Should().BeFalse();
        });
    }

    // ---- Rooms made one (ADR-165) ----

    [Fact]
    public async Task A_room_merged_into_another_takes_its_photos_and_every_version_s_furniture_with_it()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 2);
        var (kept, gone) = (opened.Rooms[0], opened.Rooms[1]);
        await user.GiveConsentAsync();
        var photo = await user.AddPhotoAsync(gone.Id);
        using (var tag = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new { wallTag = "w1" }))
        {
            tag.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        var texture = await user.AddWallTextureAsync(photo.Id, "w1");
        var lost = await user.AddWallTextureAsync(photo.Id, "w4");
        var lamp = (await SofaAsync()).Id;
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: null);
        var red = new WallFinish("paint", "#AA0000", "matte");
        await SaveSceneAsync(user, house.Id, proposal.Id, kept.Id, SceneWith(lamp, 500, 600, 0));
        await SaveSceneAsync(user, house.Id, proposal.Id, gone.Id, SceneWith(lamp, 1000, 200, 300) with
        {
            Finishes = SceneLimits.Empty().Finishes with { Walls = new Dictionary<string, WallFinish> { ["w1"] = red } },
        });

        // The other room stands turned a quarter: its (1000, 200) is (5000 - 200, 100 + 1000) in the room that stays.
        opened = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        var merge = new HouseRoomMerge(gone.Id, kept.Id, 5000, 100, 90, new Dictionary<string, string> { ["w1"] = "w9" });
        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Merging(current.Id, opened, merge));
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));

        var scene = (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{proposal.Id}")).Rooms.Should().ContainSingle().Which.Scene;
        scene.Items.Select(i => (i.Id, i.Position.X, i.Position.Y, i.RotationDeg)).Should().Equal(("i1", 500, 600, 0), ("i2", 4800, 1100, 30));
        scene.Finishes.Walls.Should().ContainKey("w9").WhoseValue.Should().Be(red);

        // The photo and the wall photo on the wall that is still there are the kept room's; the other wall photo went.
        var photos = await user.GetAsync<List<PhotoResponse>>($"/api/v1/rooms/{kept.Id}/photos");
        photos.Should().ContainSingle().Which.WallTag.Should().Be("w9");
        var textures = await user.GetAsync<List<WallTextureResponse>>($"/api/v1/rooms/{kept.Id}/wall-textures");
        textures.Select(t => (t.Id, t.WallId)).Should().Equal((texture.Id, "w9"));

        // Their files are under the room that went, whose prefix is therefore not deleted whole.
        var gonePrefix = StorageKeys.RoomPrefix(user.Account.Id, house.Id, gone.Id);
        var photoPrefix = StorageKeys.PhotoPrefix(user.Account.Id, house.Id, gone.Id, photo.Id);
        await Factory.WithDbAsync(async d =>
        {
            var queued = await d.StorageDeletions.Where(x => x.Key.StartsWith(gonePrefix)).Select(x => x.Key).ToListAsync(_ct);
            queued.Should().BeEquivalentTo([gonePrefix + "designs/", StorageKeys.WallTexture(photoPrefix, lost.Id)]);
        });

        // Deleting the room that stayed deletes them, by either route.
        var after = await user.GetAsync<HouseResponse>($"/api/v1/projects/{house.Id}/house");
        using var deleted = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house",
            Empty(current.Id) with { Deleted = [new DeletedHouseRoom(kept.Id, after.Rooms.Single().Version)] });
        deleted.StatusCode.Should().Be(HttpStatusCode.OK, await deleted.Content.ReadAsStringAsync(_ct));
        await Factory.WithDbAsync(async d =>
            (await d.StorageDeletions.AnyAsync(x => x.Key == photoPrefix && x.IsPrefix, _ct)).Should().BeTrue());
    }

    [Fact]
    public async Task Rooms_merged_one_after_another_end_in_the_last()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 3);
        var (a, b, c) = (opened.Rooms[0], opened.Rooms[1], opened.Rooms[2]);
        await user.GiveConsentAsync();
        var photo = await user.AddPhotoAsync(a.Id);
        var lamp = (await SofaAsync()).Id;
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: null);
        await SaveSceneAsync(user, house.Id, proposal.Id, a.Id, SceneWith(lamp, 100, 100, 0));
        var none = new Dictionary<string, string>();

        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", Empty(current.Id) with
        {
            Deleted = [new DeletedHouseRoom(a.Id, a.Version), new DeletedHouseRoom(b.Id, b.Version)],
            Merges = [new HouseRoomMerge(a.Id, b.Id, 1000, 0, 0, none), new HouseRoomMerge(b.Id, c.Id, 0, 2000, 180, none)],
        });

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
        (await user.GetAsync<List<PhotoResponse>>($"/api/v1/rooms/{c.Id}/photos")).Should().ContainSingle().Which.Id.Should().Be(photo.Id);
        var item = (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{proposal.Id}")).Rooms.Single().Scene.Items.Single();
        (item.Position.X, item.Position.Y, item.RotationDeg).Should().Be((-1100, 1900, 180));

        // And the room's own route finds the photo's files as well.
        using var gone = await user.Send(HttpMethod.Delete, $"/api/v1/rooms/{c.Id}");
        gone.StatusCode.Should().Be(HttpStatusCode.NoContent);
        var prefix = StorageKeys.PhotoPrefix(user.Account.Id, house.Id, a.Id, photo.Id);
        await Factory.WithDbAsync(async d => (await d.StorageDeletions.AnyAsync(x => x.Key == prefix && x.IsPrefix, _ct)).Should().BeTrue());
    }

    [Fact]
    public async Task A_merge_that_does_not_fit_or_names_the_wrong_rooms_changes_nothing()
    {
        var (user, house, opened, current) = await OpenHouseAsync(rooms: 2);
        var (_, _, foreignHouse, _) = await OpenHouseAsync(rooms: 1);
        var (kept, gone) = (opened.Rooms[0], opened.Rooms[1]);
        var lamp = (await SofaAsync()).Id;
        var proposal = await CreateVersionAsync(user, house.Id, "Proposal A", duplicateFrom: null);
        var full = SceneLimits.Empty() with { Items = [.. Enumerable.Range(1, 101).Select(i => Item(lamp, $"i{i}", 0, 0, 0))] };
        await SaveSceneAsync(user, house.Id, proposal.Id, kept.Id, full);
        await SaveSceneAsync(user, house.Id, proposal.Id, gone.Id, full);
        var before = await SnapshotAsync(user.Account.Id);
        var none = new Dictionary<string, string>();
        var merge = new HouseRoomMerge(gone.Id, kept.Id, 0, 0, 0, none);
        var foreign = foreignHouse.Rooms[0].Id;

        (SaveHouseRequest Request, HttpStatusCode Status)[] attempts =
        [
            (Merging(current.Id, opened, merge), HttpStatusCode.Conflict),
            (Merging(current.Id, opened, merge with { Into = foreign }), HttpStatusCode.NotFound),
            (Merging(current.Id, opened, merge with { Into = gone.Id }), HttpStatusCode.BadRequest),
            (Merging(current.Id, opened, merge with { RotationDeg = 45 }), HttpStatusCode.BadRequest),
            (Merging(current.Id, opened, merge with { Dx = int.MaxValue }), HttpStatusCode.BadRequest),
            (Merging(current.Id, opened, merge with { Walls = new Dictionary<string, string> { ["w1"] = "../w" } }), HttpStatusCode.BadRequest),
            (Merging(current.Id, opened, merge) with { Deleted = [] }, HttpStatusCode.BadRequest),
        ];
        foreach (var (request, status) in attempts)
        {
            using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{house.Id}/house", request);
            response.StatusCode.Should().Be(status, await response.Content.ReadAsStringAsync(_ct));
        }

        (await SnapshotAsync(user.Account.Id)).Should().Be(before);
    }

    // ---- Helpers ----

    private static SaveHouseRequest Merging(Guid versionId, HouseResponse opened, HouseRoomMerge merge)
    {
        var gone = opened.Rooms.Single(r => r.Id == merge.From);
        return Empty(versionId) with { Deleted = [new DeletedHouseRoom(gone.Id, gone.Version)], Merges = [merge] };
    }

    private static SceneItem Item(Guid catalogueId, string id, int x, int y, int rotation) =>
        new(id, catalogueId, null, new ScenePosition(x, y, 0), rotation, new SceneDimensions(2000, 900, 800), false);

    private static SceneDocument SceneWith(Guid catalogueId, int x, int y, int rotation) =>
        SceneLimits.Empty() with { Items = [Item(catalogueId, "i1", x, y, rotation)] };

    private async Task<CatalogueItemResponse> SofaAsync()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        using var response = await admin.Send(HttpMethod.Post, "/api/v1/admin/catalogue/items",
            new CatalogueItemRequest("Sofa " + Guid.NewGuid().ToString("N")[..8], CatalogueCategory.Living, 2000, 900, 800, 0.5m, 2m,
                [new CatalogueVariantDto("Grey", "#A1B2C3")], "CC0-1.0", null, null));
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<CatalogueItemResponse>();
    }

    private async Task SaveSceneAsync(SignedIn user, Guid houseId, Guid versionId, Guid roomId, SceneDocument scene)
    {
        var part = (await user.GetAsync<HouseVersionResponse>($"/api/v1/house-versions/{versionId}")).Rooms.Single(r => r.RoomId == roomId);
        using var response = await user.Send(HttpMethod.Put, $"/api/v1/projects/{houseId}/house",
            Empty(versionId) with { Scenes = [new HouseSceneChange(roomId, part.DesignId, part.Version, scene)] });
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(_ct));
    }

    private static SaveHouseRequest Empty(Guid versionId) => new(versionId, null, null, null, null, [], [], [], []);

    private async Task<(SignedIn User, ProjectResponse House, HouseResponse Opened, HouseVersionResponse Current)> OpenHouseAsync(int rooms, SignedIn? who = null)
    {
        var user = who ?? await ProjectTestHelpers.SignInUserAsync(Factory);
        var house = await user.CreateProjectAsync(ProjectType.House);
        for (var i = 0; i < rooms; i++)
        {
            await user.CreateRoomAsync(house.Id, $"Room {i + 1}");
        }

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

    private Task AddLegacyProposalAsync(Guid roomId, string name, bool evening = false) =>
        Factory.WithDbAsync(async d =>
        {
            var room = await d.Rooms.IgnoreQueryFilters().SingleAsync(r => r.Id == roomId, _ct);
            var design = Design.CreateProposal(room, name, DateTimeOffset.UtcNow);
            if (evening)
            {
                design.ReplaceScene(SceneDocumentJson.Validate(Evening, _ => null), DateTimeOffset.UtcNow);
            }

            d.Designs.Add(design);
            await d.SaveChangesAsync(_ct);
        });

    private Task PutFileAsync(string key)
    {
        var storage = Factory.Services.GetRequiredService<IFileStorage>();
        return storage.PutAsync(key, new MemoryStream([1, 2, 3]), "text/plain", _ct);
    }

    private Task<string> SnapshotAsync(Guid ownerId) =>
        Factory.WithDbAsync(async d =>
        {
            var rooms = await d.Rooms.IgnoreQueryFilters().AsNoTracking().Where(r => r.OwnerId == ownerId).OrderBy(r => r.Id)
                .Select(r => $"{r.Id}:{r.Name}:{r.PlanXMm}:{Convert.ToBase64String(r.RowVersion)}").ToListAsync(_ct);
            var designs = await d.Designs.IgnoreQueryFilters().AsNoTracking().Where(x => x.OwnerId == ownerId).OrderBy(x => x.Id)
                .Select(x => $"{x.Id}:{x.HouseVersionId}:{Convert.ToBase64String(x.RowVersion)}").ToListAsync(_ct);
            var versions = await d.HouseVersions.IgnoreQueryFilters().AsNoTracking().Where(v => v.OwnerId == ownerId).OrderBy(v => v.Id)
                .Select(v => $"{v.Id}:{v.Name}:{Convert.ToBase64String(v.RowVersion)}").ToListAsync(_ct);
            var layouts = await d.HouseLayouts.IgnoreQueryFilters().AsNoTracking().Where(l => l.OwnerId == ownerId)
                .Select(l => Convert.ToBase64String(l.RowVersion)).ToListAsync(_ct);
            return string.Join("|", rooms.Concat(designs).Concat(versions).Concat(layouts));
        });
}

internal static class HouseTestExtensions
{
    public static async Task<HttpResponseMessage> UploadAsync(this SignedIn who, string path, byte[] content)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, path) { Content = TestFiles.Form(content, "render.png", "image/png") };
        request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", who.Token);
        return await who.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }
}
