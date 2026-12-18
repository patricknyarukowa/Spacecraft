using System.Net;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Api.IntegrationTests.Projects;
using Spacecraft.Application.Projects;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Infrastructure.Maintenance;
using Spacecraft.Infrastructure.Reconstructions;
using Spacecraft.Infrastructure.Reconstructions.Vision;

namespace Spacecraft.Api.IntegrationTests.Reconstructions;

/// <summary>
/// Rooms from photos end to end (PLAN section 15) on the real database, with the fake vision deciding what is "found"
/// from each photo's colour. The worker is off in tests; each test runs <see cref="ReconstructionProcessor"/> itself.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class ReconstructionTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    private static readonly byte[] Red = TestFiles.RoomPhoto(200, 60, 50); // a bed and a wardrobe
    private static readonly byte[] Green = TestFiles.RoomPhoto(60, 190, 70); // a sofa, a door, a plant through the doorway
    private static readonly byte[] Blue = TestFiles.RoomPhoto(80, 110, 230); // a desk and a window
    private static readonly byte[] Yellow = TestFiles.RoomPhoto(220, 200, 60); // a suitcase, which has no model
    private static readonly byte[] Grey = TestFiles.RoomPhoto(150, 150, 150); // nothing
    private static readonly byte[] Flat = TestFiles.RoomPhoto(150, 150, 150, sharp: false); // looks blurry

    [Fact]
    public async Task Photos_are_checked_built_reviewed_and_accepted_into_the_room()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red, Green, Blue, Grey);

        using var start = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 5000, 4000, 2700));
        start.StatusCode.Should().Be(HttpStatusCode.Accepted, await start.Content.ReadAsStringAsync(_ct));
        var job = await start.ReadAsync<ReconstructionResponse>();
        start.Headers.Location!.ToString().Should().Be($"/api/v1/reconstructions/{job.Id:D}");
        start.Headers.CacheControl!.NoStore.Should().BeTrue();
        job.Status.Should().Be(ReconstructionStatus.Queued);
        job.Input.Geometry.Walls.Should().HaveCount(4);

        await RunAsync();
        var built = await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}");
        built.Status.Should().Be(ReconstructionStatus.Proposed, "four sharp photos, one per wall, go straight on to building");
        built.Check!.Verdict.Should().Be(CheckVerdict.Ready);
        built.Check.Photos.Should().OnlyContain(p => p.Usable && p.Quality!.Width == 1600);
        built.ExpiresAt.Should().BeAfter(DateTimeOffset.UtcNow.AddDays(6));
        var proposal = built.Proposal!;
        proposal.Items.Select(i => (i.Label, i.WallId)).Should().BeEquivalentTo(
            [("bed", "w1"), ("wardrobe", "w1"), ("sofa", "w2"), ("plant", "w2"), ("desk", "w3")]);
        proposal.Items.Single(i => i.Label == "plant").AnotherRoom.Should().BeTrue();
        proposal.Items.Should().OnlyContain(i => i.CatalogueItemId != Guid.Empty);
        built.Catalogue.Select(c => c.Id).Should().Contain(proposal.Items.Select(i => i.CatalogueItemId), "the review shows each suggested model");
        built.Catalogue.Select(c => c.Name).Should().NotContain("Test desk form", "Construction items are not furniture to detect");
        built.Catalogue.Select(c => c.Name).Should().NotContain("Test raised bed", "Outdoor items are not furniture to detect");
        proposal.Openings.Select(o => (o.Type, o.WallId)).Should().BeEquivalentTo([("door", "w2"), ("window", "w3")]);
        proposal.DoorFound.Should().BeTrue();

        var kept = proposal.Items.Where(i => !i.AnotherRoom).Select(i => new AcceptedItem(i.Id, i.CatalogueItemId)).ToList();
        using var accept = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/accept",
            new AcceptReconstructionRequest(kept, [.. proposal.Openings.Select(o => o.Id)], AcceptTargets.Current));
        accept.StatusCode.Should().Be(HttpStatusCode.OK, await accept.Content.ReadAsStringAsync(_ct));
        var accepted = await accept.ReadAsync<AcceptReconstructionResponse>();
        accepted.DesignId.Should().Be(room.CurrentDesignId!.Value);

        var after = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        after.Geometry.Source.Provider.Should().Be("photo");
        after.Geometry.CeilingHeightMm.Should().Be(2700);
        after.Geometry.Walls.Select(w => w.Id).Should().Equal("w1", "w2", "w3", "w4");
        after.Geometry.Openings.Select(o => o.Type).Should().BeEquivalentTo(["door", "window"]);
        await Factory.WithDbAsync(async d =>
        {
            var design = await d.Designs.IgnoreQueryFilters().AsNoTracking().SingleAsync(x => x.Id == accepted.DesignId, _ct);
            design.Scene().Items.Select(i => i.Id).Should().BeEquivalentTo(kept.Select(k => k.Id));
            var tags = await d.Photos.IgnoreQueryFilters().AsNoTracking().Where(p => p.RoomId == room.Id).ToDictionaryAsync(p => p.Id, p => p.WallTag, _ct);
            tags.Should().BeEquivalentTo(photos.Select((p, i) => KeyValuePair.Create(p.Id, (string?)$"w{i + 1}")));
            var row = await d.Reconstructions.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == job.Id, _ct);
            row.Status.Should().Be(ReconstructionStatus.Accepted);
            row.CheckJson.Should().BeNull("what the photos showed isn't kept once the room is saved");
            row.ProposalJson.Should().BeNull();
        });

        using var again = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/accept", new AcceptReconstructionRequest([], [], AcceptTargets.Current));
        again.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await again.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("reconstruction_not_proposed");
    }

    [Fact]
    public async Task A_check_with_warnings_waits_and_the_user_can_build_anyway()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Flat, Red);
        var job = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));

        await RunAsync();
        var waiting = await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}");
        waiting.Status.Should().Be(ReconstructionStatus.NeedsAttention);
        waiting.CanBuild.Should().BeTrue();
        waiting.Check!.Verdict.Should().Be(CheckVerdict.Warnings);
        waiting.Check.Advice.Select(a => (a.Code, a.WallId)).Should().BeEquivalentTo([
            (PhotoCheckRules.Codes.Blurry, "w1"),
            (PhotoCheckRules.Codes.WallWithoutPhoto, "w1"),
            (PhotoCheckRules.Codes.WallWithoutPhoto, "w3"),
            (PhotoCheckRules.Codes.WallWithoutPhoto, "w4")]);
        (await user.GetAsync<List<ReconstructionSummary>>($"/api/v1/rooms/{room.Id}/reconstructions")).Single().Status
            .Should().Be(ReconstructionStatus.NeedsAttention);

        using var build = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        build.StatusCode.Should().Be(HttpStatusCode.OK);
        (await build.ReadAsync<ReconstructionResponse>()).Status.Should().Be(ReconstructionStatus.BuildQueued);
        await RunAsync();
        var built = await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}");
        built.Status.Should().Be(ReconstructionStatus.Proposed);
        built.Proposal!.Items.Select(i => i.Label).Should().BeEquivalentTo(["bed", "wardrobe"]);
        built.Proposal.DoorFound.Should().BeFalse();

        using var twice = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        twice.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await twice.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("reconstruction_not_waiting");
    }

    [Fact]
    public async Task Starting_and_building_need_current_photo_consent()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Flat, Red);
        var job = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));
        await RunAsync();

        using var withdraw = await user.Send(HttpMethod.Delete, "/api/v1/account/photo-consent");
        withdraw.StatusCode.Should().Be(HttpStatusCode.OK);
        using var build = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        build.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await build.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");
        using var start = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 4000, 3000));
        start.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await start.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");

        // Another user's room stays "not found" whatever the consent state.
        var stranger = await ProjectTestHelpers.SignInUserAsync(Factory);
        using var foreign = await stranger.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 4000, 3000));
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound);

        await user.GiveConsentAsync();
        using var again = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        again.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task No_usable_photo_cannot_be_built()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Flat);
        var job = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));

        await RunAsync();
        var waiting = await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}");
        waiting.Check!.Verdict.Should().Be(CheckVerdict.NotEnough);
        waiting.CanBuild.Should().BeFalse();

        using var build = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        build.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await build.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photos_not_enough");
    }

    [Fact]
    public async Task The_current_floor_plan_can_be_kept_and_furniture_go_into_a_new_design()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(ProjectType.Room, Red);
        var walls = room.Geometry.Walls.Select(w => w.Id).ToList();
        var job = await StartAsync(user, room.Id, new StartReconstructionRequest(new RoomShapeRequest(ShapeKinds.Current, null, null), null,
            [new PhotoAssignmentRequest(photos[0].Id, walls[0])]));
        await RunAsync();
        await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        await RunAsync();
        var proposal = (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}")).Proposal!;

        var bed = proposal.Items.Single(i => i.Label == "bed");
        var swapped = bed.Alternatives.Count > 0 ? bed.Alternatives[0] : bed.CatalogueItemId;
        using var accept = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/accept",
            new AcceptReconstructionRequest([new AcceptedItem(bed.Id, swapped)], [], AcceptTargets.NewDesign));
        accept.StatusCode.Should().Be(HttpStatusCode.OK, await accept.Content.ReadAsStringAsync(_ct));
        var designId = (await accept.ReadAsync<AcceptReconstructionResponse>()).DesignId;

        designId.Should().NotBe(room.CurrentDesignId!.Value);
        var after = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        after.Geometry.Should().BeEquivalentTo(room.Geometry, "the plan the user drew is kept when no door or window is added");
        await Factory.WithDbAsync(async d =>
        {
            var design = await d.Designs.IgnoreQueryFilters().AsNoTracking().SingleAsync(x => x.Id == designId, _ct);
            design.Name.Should().Be(ReconstructionLimits.FromPhotosDesignName);
            design.IsCurrentState.Should().BeFalse();
            design.Scene().Items.Should().ContainSingle().Which.CatalogueItemId.Should().Be(swapped);
        });
    }

    [Fact]
    public async Task A_room_in_a_house_gets_no_design_of_its_own_from_photos()
    {
        // A house room's designs are the house's versions (ADR-141): "new design" is refused as on the design endpoints.
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        using (var open = await user.Send(HttpMethod.Get, $"/api/v1/projects/{room.ProjectId}/house"))
        {
            open.StatusCode.Should().Be(HttpStatusCode.OK, await open.Content.ReadAsStringAsync(_ct));
        }

        var job = await ProposedAsync(user, room.Id, photos);
        var bed = (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job}")).Proposal!.Items.Single(i => i.Label == "bed");
        var designsBefore = await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().CountAsync(x => x.RoomId == room.Id, _ct));

        var newDesign = new AcceptReconstructionRequest([new AcceptedItem(bed.Id, bed.CatalogueItemId)], [], AcceptTargets.NewDesign);
        (await ExpectAsync(user, job, newDesign, HttpStatusCode.Conflict)).Should().Be("house_room");
        (await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().CountAsync(x => x.RoomId == room.Id, _ct))).Should().Be(designsBefore);

        // The current state (the house's) still takes the furniture.
        using var current = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job}/accept", newDesign with { Target = AcceptTargets.Current });
        current.StatusCode.Should().Be(HttpStatusCode.OK, await current.Content.ReadAsStringAsync(_ct));
    }

    [Fact]
    public async Task Accepting_checks_the_room_the_proposal_and_the_target()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var job = await ProposedAsync(user, room.Id, photos);
        var proposal = (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job}")).Proposal!;
        var bed = proposal.Items.Single(i => i.Label == "bed");

        await ExpectAsync(user, job, new AcceptReconstructionRequest([new AcceptedItem("f99", bed.CatalogueItemId)], [], AcceptTargets.Current), HttpStatusCode.BadRequest);
        await ExpectAsync(user, job, new AcceptReconstructionRequest([new AcceptedItem(bed.Id, Guid.NewGuid())], [], AcceptTargets.Current), HttpStatusCode.BadRequest);
        await ExpectAsync(user, job, new AcceptReconstructionRequest([], ["pd9"], AcceptTargets.Current), HttpStatusCode.BadRequest);

        // Furniture already in the current state: "current" refuses, "replace-current" replaces.
        await Factory.WithDbAsync(async d =>
        {
            var current = await d.Designs.IgnoreQueryFilters().SingleAsync(x => x.Id == room.CurrentDesignId, _ct);
            var scene = Spacecraft.Domain.Scenes.SceneDocumentJson.Validate(current.Scene() with
            {
                Items = [new Spacecraft.Domain.Scenes.SceneItem("x1", bed.CatalogueItemId, null, new(1000, 1000, 0), 0, bed.DimensionsMm, false)],
            }, _ => new Spacecraft.Domain.Scenes.CatalogueBounds(bed.DimensionsMm.W, bed.DimensionsMm.D, bed.DimensionsMm.H, 0.5m, 2m, []));
            current.ReplaceScene(scene, DateTimeOffset.UtcNow);
            await d.SaveChangesAsync(_ct);
        });
        var keepBed = new AcceptReconstructionRequest([new AcceptedItem(bed.Id, bed.CatalogueItemId)], [], AcceptTargets.Current);
        (await ExpectAsync(user, job, keepBed, HttpStatusCode.Conflict)).Should().Be("design_not_empty");
        using var replace = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job}/accept", keepBed with { Target = AcceptTargets.ReplaceCurrent });
        replace.StatusCode.Should().Be(HttpStatusCode.OK, await replace.Content.ReadAsStringAsync(_ct));
    }

    [Fact]
    public async Task A_room_changed_since_the_photos_were_checked_is_not_overwritten()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var job = await ProposedAsync(user, room.Id, photos);
        using var rename = await user.Send(HttpMethod.Patch, $"/api/v1/rooms/{room.Id}", new UpdateRoomRequest("Renamed meanwhile", 0));
        rename.StatusCode.Should().Be(HttpStatusCode.OK);

        (await ExpectAsync(user, job, new AcceptReconstructionRequest([], [], AcceptTargets.Current), HttpStatusCode.PreconditionFailed))
            .Should().Be("room_changed");
    }

    [Fact]
    public async Task Start_checks_the_photos_and_walls_and_the_feature_switch()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var otherRoom = await user.CreateRoomAsync(room.ProjectId, "Other");
        var elsewhere = await user.AddPhotoAsync(otherRoom.Id);

        using var foreign = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions",
            new StartReconstructionRequest(new RoomShapeRequest(ShapeKinds.Rectangle, 4000, 3000), null, [new PhotoAssignmentRequest(elsewhere.Id, "w1")]));
        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound, "a photo must belong to the room");
        using var noWall = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions",
            new StartReconstructionRequest(new RoomShapeRequest(ShapeKinds.Rectangle, 4000, 3000), null, [new PhotoAssignmentRequest(photos[0].Id, "w9")]));
        noWall.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var tooSmall = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 500, 3000));
        tooSmall.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        (await user.GetAsync<ReconstructionCapabilities>("/api/v1/reconstructions/capabilities")).Should().Be(new ReconstructionCapabilities(true, 30));
        await using var off = Factory.WithSettings(("Reconstruction:Enabled", "false"));
        using var client = off.CreateClient();
        var signedIn = user with { Client = client };
        (await signedIn.GetAsync<ReconstructionCapabilities>("/api/v1/reconstructions/capabilities")).Enabled.Should().BeFalse();
        using var refused = await signedIn.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 4000, 3000));
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await refused.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("reconstruction_unavailable");
    }

    [Fact]
    public async Task One_job_runs_per_room_and_two_per_user_even_when_started_together()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.House);
        var rooms = new List<(RoomResponse Room, PhotoResponse Photo)>();
        for (var i = 0; i < 5; i++)
        {
            var room = await user.CreateRoomAsync(project.Id, $"Room {i}");
            rooms.Add((room, await user.AddPhotoAsync(room.Id)));
        }

        var responses = await Task.WhenAll(rooms.Select(async r =>
        {
            using var response = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{r.Room.Id}/reconstructions", Rectangle([r.Photo], 4000, 3000));
            return (response.StatusCode, Code: response.StatusCode == HttpStatusCode.Conflict ? (await response.ReadProblemAsync()).GetProperty("code").GetString() : null);
        }));

        responses.Count(r => r.StatusCode == HttpStatusCode.Accepted).Should().Be(ReconstructionRules.MaxRunningPerUser);
        responses.Where(r => r.StatusCode != HttpStatusCode.Accepted).Should().OnlyContain(r => r.Code == "reconstruction_limit_reached");

        var running = await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().Where(r => r.OwnerId == user.Account.Id).Select(r => r.RoomId).ToListAsync(_ct));
        var busy = rooms.Single(r => r.Room.Id == running[0]);
        using var sameRoom = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{busy.Room.Id}/reconstructions", Rectangle([busy.Photo], 4000, 3000));
        (await sameRoom.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("reconstruction_running");
    }

    [Fact]
    public async Task Starts_are_limited_per_day()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Grey);
        await Factory.WithDbAsync(async d =>
        {
            var template = await d.Rooms.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == room.Id, _ct);
            for (var i = 0; i < ReconstructionRules.MaxStartsPerDay; i++)
            {
                var old = Reconstruction.Create(template, "{}", 1, DateTimeOffset.UtcNow.AddHours(-1));
                old.Cancel(DateTimeOffset.UtcNow);
                d.Reconstructions.Add(old);
            }

            await d.SaveChangesAsync(_ct);
        });

        using var refused = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", Rectangle(photos, 4000, 3000));

        refused.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
    }

    [Fact]
    public async Task Starting_again_replaces_a_check_still_waiting_for_the_user()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Flat);
        var first = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));
        await RunAsync();

        var second = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));

        (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{first.Id}")).Status.Should().Be(ReconstructionStatus.Cancelled);
        (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{second.Id}")).Status.Should().Be(ReconstructionStatus.Queued);
    }

    [Fact]
    public async Task A_job_cancelled_while_it_runs_stays_cancelled_and_another_worker_cannot_take_it()
    {
        var gate = new GatedVision();
        await using var host = Factory.WithWebHostBuilder(b => b.ConfigureServices(s =>
        {
            s.RemoveAll<IRoomVision>();
            s.AddSingleton<IRoomVision>(p => gate.Wrap(p.GetRequiredService<FakeRoomVision>()));
        }));
        var (user, room, photos) = await UserWithPhotosAsync(Red, Green);
        await RunAsync(); // nothing else waiting, so the gated host claims this test's job
        var job = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));
        var running = RunOnceAsync(host);
        await gate.Entered.Task.WaitAsync(TimeSpan.FromSeconds(30), _ct);
        (await RunOnceAsync(host)).Should().BeFalse("the job is claimed and its lease is current");
        using var cancel = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/cancel");
        cancel.StatusCode.Should().Be(HttpStatusCode.OK);
        (await cancel.ReadAsync<ReconstructionResponse>()).Status.Should().Be(ReconstructionStatus.Cancelled);
        gate.Release.SetResult();
        (await running).Should().BeTrue();

        var row = await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == job.Id, _ct));
        row.Status.Should().Be(ReconstructionStatus.Cancelled);
        row.CheckJson.Should().BeNull();
        using var cancelAgain = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/cancel");
        cancelAgain.StatusCode.Should().Be(HttpStatusCode.OK, "cancelling a finished job returns it as it is");
    }

    [Fact]
    public async Task A_job_whose_worker_died_is_retried_once_then_failed()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var retried = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));
        await LoseWorkerAsync(retried.Id, attempts: 1);

        await RunAsync();
        var row = await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == retried.Id, _ct));
        row.Status.Should().Be(ReconstructionStatus.NeedsAttention, "the second claim finished the check");

        var (user2, room2, photos2) = await UserWithPhotosAsync(Red);
        var lost = await StartAsync(user2, room2.Id, Rectangle(photos2, 4000, 3000));
        await LoseWorkerAsync(lost.Id, attempts: ReconstructionRules.MaxAttempts);

        await RunAsync();
        var failed = await user2.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{lost.Id}");
        failed.Status.Should().Be(ReconstructionStatus.Failed);
        failed.ErrorCode.Should().Be("worker_lost");
    }

    [Fact]
    public async Task Waiting_jobs_expire_and_finished_jobs_are_deleted_after_30_days()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var job = await ProposedAsync(user, room.Id, photos);
        var (user2, room2, photos2) = await UserWithPhotosAsync(Grey);
        var old = await StartAsync(user2, room2.Id, Rectangle(photos2, 4000, 3000));
        await Factory.WithDbAsync(async d =>
        {
            await d.Reconstructions.IgnoreQueryFilters().Where(r => r.Id == job).ExecuteUpdateAsync(s => s.SetProperty(r => r.ExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1)), _ct);
            await d.Reconstructions.IgnoreQueryFilters().Where(r => r.Id == old.Id).ExecuteUpdateAsync(s => s
                .SetProperty(r => r.Status, ReconstructionStatus.Failed)
                .SetProperty(r => r.UpdatedAt, DateTimeOffset.UtcNow.AddDays(-31)), _ct);
        });

        (await ExpectAsync(user, job, new AcceptReconstructionRequest([], [], AcceptTargets.Current), HttpStatusCode.Conflict))
            .Should().Be("reconstruction_expired", "an expired proposal can't be accepted before the clean-up marks it");

        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            var cleanup = scope.ServiceProvider.GetRequiredService<ReconstructionCleanupJob>();
            (await scope.ServiceProvider.GetRequiredService<MaintenanceRunner>().RunAsync(cleanup, _ct)).Should().BeGreaterThanOrEqualTo(2);
        }

        var expired = await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().AsNoTracking().SingleAsync(r => r.Id == job, _ct));
        expired.Status.Should().Be(ReconstructionStatus.Expired);
        expired.ProposalJson.Should().BeNull();
        (await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().AnyAsync(r => r.Id == old.Id, _ct))).Should().BeFalse();
    }

    [Fact]
    public async Task Deleting_a_room_deletes_its_jobs()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var job = await StartAsync(user, room.Id, Rectangle(photos, 4000, 3000));
        var otherRoom = await user.CreateRoomAsync(room.ProjectId, "Keeps the project");
        _ = otherRoom;

        using var delete = await user.Send(HttpMethod.Delete, $"/api/v1/rooms/{room.Id}");
        delete.StatusCode.Should().Be(HttpStatusCode.NoContent);

        (await Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().AnyAsync(r => r.Id == job.Id, _ct))).Should().BeFalse();
    }

    [Fact]
    public async Task A_room_typed_wall_by_wall_is_built_and_saved_with_all_its_walls()
    {
        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Red, Green);
        // An L: 5 x 4 m without its far 2 x 1.5 m corner (ADR-120).
        RightAngleWallRequest[] walls = [new(0, 5000), new(1, 2500), new(2, 2000), new(1, 1500), new(2, 3000), new(3, 4000)];

        var job = await StartAsync(user, room.Id, new StartReconstructionRequest(
            new RoomShapeRequest(ShapeKinds.Walls, null, null, walls), 2600,
            [new PhotoAssignmentRequest(photos[0].Id, "w1"), new PhotoAssignmentRequest(photos[1].Id, "w5")]));
        job.Input.Geometry.Walls.Should().HaveCount(6);
        await RunAsync();
        using var build = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        await RunAsync();
        var proposal = (await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job.Id}")).Proposal!;
        proposal.Items.Should().NotBeEmpty().And.Contain(i => i.WallId == "w5");

        using var accept = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/accept",
            new AcceptReconstructionRequest([.. proposal.Items.Select(i => new AcceptedItem(i.Id, i.CatalogueItemId))], [], AcceptTargets.Current));
        accept.StatusCode.Should().Be(HttpStatusCode.OK, await accept.Content.ReadAsStringAsync(_ct));
        var after = await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}");
        after.Geometry.Walls.Should().HaveCount(6);
        after.Geometry.Corners.Should().Contain(c => c.X == 3000 && c.Y == 2500, "the inside corner of the L");
    }

    [Fact]
    public async Task Walls_that_do_not_make_a_room_are_refused()
    {
        var (user, room, photos) = await UserWithPhotosAsync(Red);
        var assignment = new[] { new PhotoAssignmentRequest(photos[0].Id, "w1") };
        async Task<string> Refused(RoomShapeRequest shape)
        {
            using var response = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/reconstructions", new StartReconstructionRequest(shape, null, assignment));
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, await response.Content.ReadAsStringAsync(_ct));
            return (await response.ReadProblemAsync()).GetProperty("errors").EnumerateObject().First().Name;
        }

        (await Refused(new RoomShapeRequest(ShapeKinds.Walls, null, null, [new(0, 4000), new(1, 3000), new(2, 4000), new(3, 2900)]))).Should().Be("shape");
        (await Refused(new RoomShapeRequest(ShapeKinds.Walls, null, null, [new(0, 4000), new(1, 3000), new(2, 4000)]))).Should().StartWith("shape");
        (await Refused(new RoomShapeRequest(ShapeKinds.Walls, null, null, [new(0, 1000), new(1, 2500), new(0, 500), new(3, 2500), new(0, 1500), new(1, 2000), new(2, 3000), new(3, 2000)])))
            .Should().Be("shape", "walls that cross are refused by the floor-plan rules");
        (await Refused(new RoomShapeRequest(ShapeKinds.Walls, 4000, 3000, [new(0, 4000), new(1, 3000), new(2, 4000), new(3, 3000)]))).Should().StartWith("shape");
        (await Refused(new RoomShapeRequest(ShapeKinds.Rectangle, 4000, 3000, [new(0, 4000), new(1, 3000), new(2, 4000), new(3, 3000)]))).Should().StartWith("shape");
        (await Refused(new RoomShapeRequest(ShapeKinds.Walls, null, null, [.. Enumerable.Range(0, 65).Select(_ => new RightAngleWallRequest(0, 1000))]))).Should().StartWith("shape");
    }

    private static StartReconstructionRequest Rectangle(IReadOnlyList<PhotoResponse> photos, int length, int width, int? ceiling = null) =>
        new(new RoomShapeRequest(ShapeKinds.Rectangle, length, width), ceiling, [.. photos.Select((p, i) => new PhotoAssignmentRequest(p.Id, $"w{(i % 4) + 1}"))]);

    [Fact]
    public async Task Something_without_a_model_becomes_a_labelled_box_at_the_size_seen()
    {
        // The Box comes with the shipped catalogue: seed it as start-up does, so the test doesn't depend on whether
        // CatalogueSeedTests ran first in the shared database.
        await using (var seeded = Factory.WithSettings(("Seed:Catalogue:Enabled", "true")))
        {
            _ = seeded.Services;
        }

        await SeedCatalogueAsync();
        var (user, room, photos) = await UserWithPhotosAsync(Yellow);
        var job = await ProposedAsync(user, room.Id, photos);

        var built = await user.GetAsync<ReconstructionResponse>($"/api/v1/reconstructions/{job}");
        built.Proposal!.NotInCatalogue.Should().BeEmpty();
        var box = built.Proposal.Items.Should().ContainSingle().Subject;
        box.IsBox.Should().BeTrue();
        box.Label.Should().Be("suitcase");
        box.CatalogueItemId.Should().Be(CatalogueRules.BoxItemId);
        box.Alternatives.Should().BeEmpty();
        box.DimensionsMm.W.Should().Be(400, "10% of the 4 m wall");
        built.Catalogue.Select(c => c.Name).Should().Contain("Box");

        using var accept = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job}/accept",
            new AcceptReconstructionRequest([new AcceptedItem(box.Id, box.CatalogueItemId)], [], AcceptTargets.Current));
        accept.StatusCode.Should().Be(HttpStatusCode.OK, await accept.Content.ReadAsStringAsync(_ct));
        var design = await user.GetAsync<DesignResponse>($"/api/v1/designs/{(await accept.ReadAsync<AcceptReconstructionResponse>()).DesignId}");
        var placed = design.Scene.Items.Should().ContainSingle().Subject;
        placed.Label.Should().Be("Suitcase");
        placed.CatalogueItemId.Should().Be(CatalogueRules.BoxItemId);
        placed.DimensionsMm.Should().Be(box.DimensionsMm);
    }

    private Task<(SignedIn User, RoomResponse Room, List<PhotoResponse> Photos)> UserWithPhotosAsync(params byte[][] files) =>
        UserWithPhotosAsync(ProjectType.House, files);

    private async Task<(SignedIn User, RoomResponse Room, List<PhotoResponse> Photos)> UserWithPhotosAsync(ProjectType type, params byte[][] files)
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(type);
        var room = type == ProjectType.Room
            ? (await user.GetAsync<List<RoomResponse>>($"/api/v1/projects/{project.Id}/rooms")).Single()
            : await user.CreateRoomAsync(project.Id, "Bedroom");
        var photos = new List<PhotoResponse>();
        foreach (var file in files)
        {
            using var upload = await user.UploadPhotoAsync(room.Id, file, "room.png", "image/png");
            upload.StatusCode.Should().Be(HttpStatusCode.Created, await upload.Content.ReadAsStringAsync(_ct));
            photos.Add(await upload.ReadAsync<PhotoResponse>());
        }

        return (user, room, photos);
    }

    private async Task<ReconstructionResponse> StartAsync(SignedIn user, Guid roomId, StartReconstructionRequest request)
    {
        using var response = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{roomId}/reconstructions", request);
        response.StatusCode.Should().Be(HttpStatusCode.Accepted, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<ReconstructionResponse>();
    }

    /// <summary>A job with a proposal for a single photo on w1 (the check warns about the other walls; built anyway).</summary>
    private async Task<Guid> ProposedAsync(SignedIn user, Guid roomId, IReadOnlyList<PhotoResponse> photos)
    {
        var job = await StartAsync(user, roomId, Rectangle(photos, 4000, 3000));
        await RunAsync();
        using var build = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job.Id}/build");
        build.StatusCode.Should().Be(HttpStatusCode.OK);
        await RunAsync();
        return job.Id;
    }

    private async Task<string?> ExpectAsync(SignedIn user, Guid job, AcceptReconstructionRequest request, HttpStatusCode status)
    {
        using var response = await user.Send(HttpMethod.Post, $"/api/v1/reconstructions/{job}/accept", request);
        response.StatusCode.Should().Be(status, await response.Content.ReadAsStringAsync(_ct));
        var problem = await response.ReadProblemAsync();
        return problem.TryGetProperty("code", out var code) ? code.GetString() : null;
    }

    /// <summary>Runs every waiting stage, as the worker would (earlier tests' jobs may be waiting too).</summary>
    private async Task RunAsync()
    {
        for (var i = 0; i < 100 && await RunOnceAsync(Factory); i++)
        {
        }
    }

    private async Task<bool> RunOnceAsync<TEntry>(WebApplicationFactory<TEntry> host) where TEntry : class
    {
        await using var scope = host.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<ReconstructionProcessor>().RunNextAsync(_ct);
    }

    private Task<int> LoseWorkerAsync(Guid id, int attempts) =>
        Factory.WithDbAsync(d => d.Reconstructions.IgnoreQueryFilters().Where(r => r.Id == id).ExecuteUpdateAsync(s => s
            .SetProperty(r => r.Status, ReconstructionStatus.Checking)
            .SetProperty(r => r.Attempts, attempts)
            .SetProperty(r => r.LeaseUntil, DateTimeOffset.UtcNow.AddMinutes(-1)), _ct));

    /// <summary>Catalogue items the fake vision's labels match. Inserted directly: no model files are needed to propose.</summary>
    private Task SeedCatalogueAsync() =>
        Factory.WithDbAsync(async d =>
        {
            if (await d.CatalogueItems.AnyAsync(c => c.Name == "Test double bed", _ct))
            {
                return;
            }

            var now = DateTimeOffset.UtcNow;
            CatalogueItemSpec Spec(string name, CatalogueCategory category, int w, int dp, int h) =>
                new(name, category, w, dp, h, 0.5m, 2m, [], "CC0-1.0", null, null);
            d.CatalogueItems.AddRange(
                CatalogueItem.Create(Spec("Test double bed", CatalogueCategory.Bedroom, 1600, 2000, 600), now),
                CatalogueItem.Create(Spec("Test single bed", CatalogueCategory.Bedroom, 1000, 2000, 600), now),
                CatalogueItem.Create(Spec("Test wardrobe", CatalogueCategory.Bedroom, 1000, 600, 2000), now),
                CatalogueItem.Create(Spec("Test sofa", CatalogueCategory.Living, 2000, 900, 850), now),
                CatalogueItem.Create(Spec("Test desk", CatalogueCategory.Office, 1200, 600, 750), now),
                CatalogueItem.Create(Spec("Test plant", CatalogueCategory.Decor, 400, 400, 1100), now),
                // A Construction item whose name and size match the desk: never offered for a detection (ADR-131).
                CatalogueItem.Create(Spec("Test desk form", CatalogueCategory.Construction, 1200, 600, 750), now),
                // An Outdoor item named and sized like the bed: rooms from photos are indoors (ADR-151).
                CatalogueItem.Create(Spec("Test raised bed", CatalogueCategory.Outdoor, 1600, 2000, 600), now));
            await d.SaveChangesAsync(_ct);
        });

    /// <summary>Wraps the fake vision so a test can hold a stage mid-photo.</summary>
    private sealed class GatedVision
    {
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public TaskCompletionSource Release { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public IRoomVision Wrap(IRoomVision inner) => new Gated(inner, this);

        private sealed class Gated(IRoomVision inner, GatedVision gate) : IRoomVision
        {
            public bool IsAvailable => inner.IsAvailable;

            public async Task<PhotoQuality> MeasureAsync(Stream storedPhoto, CancellationToken cancellationToken)
            {
                gate.Entered.TrySetResult();
                await gate.Release.Task.WaitAsync(cancellationToken);
                return await inner.MeasureAsync(storedPhoto, cancellationToken);
            }

            public Task<IReadOnlyList<Detection>> DetectAsync(Stream storedPhoto, CancellationToken cancellationToken) => inner.DetectAsync(storedPhoto, cancellationToken);
        }
    }
}
