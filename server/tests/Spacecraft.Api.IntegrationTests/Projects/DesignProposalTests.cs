using System.Net;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Phase 7: proposals (blank or duplicated), renaming, deleting, the per-room limit and planner renders as thumbnails.
/// Ownership for these routes is covered by <see cref="OwnershipMatrixTests"/>.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class DesignProposalTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task A_proposal_starts_blank_or_as_a_copy_of_another_design()
    {
        var (user, room) = await RoomAsync();
        var current = await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}");
        var painted = current.Scene with
        {
            Finishes = current.Scene.Finishes with { WallDefault = new WallFinish("paint", "#7A8F7B", "satin") },
            Lighting = new SceneLighting("evening"),
        };
        using (var saved = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{current.Id}/scene", painted, current.Version))
        {
            saved.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        using var copied = await user.Send(HttpMethod.Post, $"/api/v1/designs/{current.Id}/duplicate", new DuplicateDesignRequest("  Proposal A  "));
        copied.StatusCode.Should().Be(HttpStatusCode.Created);
        var copy = await copied.ReadAsync<DesignSummary>();
        copied.Headers.Location!.ToString().Should().Be($"/api/v1/designs/{copy.Id}");
        copy.Name.Should().Be("Proposal A");
        copy.IsCurrentState.Should().BeFalse();
        copy.DuplicatedFromId.Should().Be(current.Id);
        copy.ThumbnailUrl.Should().BeNull();
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{copy.Id}")).Scene.Should().BeEquivalentTo(painted);

        using var created = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/designs", new CreateDesignRequest("Proposal B"));
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var blank = await created.ReadAsync<DesignSummary>();
        blank.DuplicatedFromId.Should().BeNull();
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{blank.Id}")).Scene.Should().BeEquivalentTo(SceneLimits.Empty());

        var designs = await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{room.Id}/designs");
        designs.Select(d => d.Name).Should().Equal("Current state", "Proposal A", "Proposal B");
        (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).DesignCount.Should().Be(3);

        // Editing the copy leaves the original alone.
        var copyDesign = await user.GetAsync<DesignResponse>($"/api/v1/designs/{copy.Id}");
        using (var edited = await user.SendWithIfMatch(HttpMethod.Put, $"/api/v1/designs/{copy.Id}/scene", SceneLimits.Empty(), copyDesign.Version))
        {
            edited.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{current.Id}")).Scene.Should().BeEquivalentTo(painted);
    }

    [Fact]
    public async Task Designs_can_be_renamed_and_proposals_deleted()
    {
        var (user, room) = await RoomAsync();
        var proposal = await user.DuplicateDesignAsync(room.CurrentDesignId!.Value);
        var copyOfCopy = await user.DuplicateDesignAsync(proposal.Id, "Proposal A2");

        using (var stale = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/designs/{proposal.Id}", new UpdateDesignRequest("Sage walls"), Convert.ToBase64String(new byte[8])))
        {
            stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);
        }

        using (var renamed = await user.SendWithIfMatch(HttpMethod.Patch, $"/api/v1/designs/{proposal.Id}", new UpdateDesignRequest("Sage walls"), proposal.Version))
        {
            renamed.StatusCode.Should().Be(HttpStatusCode.OK);
            var body = await renamed.ReadAsync<DesignSummary>();
            body.Name.Should().Be("Sage walls");
            renamed.Headers.ETag!.Tag.Should().Be($"\"{body.Version}\"");
        }

        using (var lastWins = await user.Send(HttpMethod.Patch, $"/api/v1/designs/{room.CurrentDesignId}", new UpdateDesignRequest("As it is today")))
        {
            lastWins.StatusCode.Should().Be(HttpStatusCode.OK, "without If-Match the rename applies");
        }

        foreach (var bad in new[] { "", "   ", new string('x', DesignRules.NameMaxLength + 1), "Bad\u0000name" })
        {
            using var refused = await user.Send(HttpMethod.Patch, $"/api/v1/designs/{proposal.Id}", new UpdateDesignRequest(bad));
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            using var refusedCreate = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/designs", new CreateDesignRequest(bad));
            refusedCreate.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        }

        using (var keepCurrent = await user.Send(HttpMethod.Delete, $"/api/v1/designs/{room.CurrentDesignId}"))
        {
            keepCurrent.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await keepCurrent.Content.ReadAsStringAsync(_ct)).Should().Contain("current_state_design");
        }

        await user.SetDesignThumbnailAsync(proposal.Id);
        using (var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/designs/{proposal.Id}"))
        {
            deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        (await user.Send(HttpMethod.Get, $"/api/v1/designs/{proposal.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await Factory.WithDbAsync(d => d.DesignThumbnails.IgnoreQueryFilters().CountAsync(t => t.DesignId == proposal.Id, _ct))).Should().Be(0);
        var prefix = StorageKeys.DesignPrefix(user.Account.Id, room.ProjectId, room.Id, proposal.Id);
        (await Factory.WithDbAsync(d => d.StorageDeletions.CountAsync(s => s.Key == prefix && s.IsPrefix, _ct))).Should().Be(1);

        var remaining = await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{room.Id}/designs");
        remaining.Select(d => d.Name).Should().Equal("As it is today", "Proposal A2");
        remaining.Single(d => d.Id == copyOfCopy.Id).DuplicatedFromId.Should().BeNull("its source no longer exists");
    }

    [Fact]
    public async Task A_room_has_at_most_twenty_designs_even_when_requests_race()
    {
        var (user, room) = await RoomAsync();

        // One slot left, then many requests for it at once: only an exact count under the lock lets just one in.
        for (var i = 1; i < DesignRules.MaxDesignsPerRoom - 1; i++)
        {
            await user.DuplicateDesignAsync(room.CurrentDesignId!.Value, $"Copy {i}");
        }

        var results = await Task.WhenAll(Enumerable.Range(0, 12).Select(async i =>
        {
            using var response = i % 2 == 0
                ? await user.Send(HttpMethod.Post, $"/api/v1/designs/{room.CurrentDesignId}/duplicate", new DuplicateDesignRequest($"Racer {i}"))
                : await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/designs", new CreateDesignRequest($"Racer {i}"));
            return response.StatusCode;
        }));

        results.Count(s => s == HttpStatusCode.Created).Should().Be(1, "one slot was left");
        results.Count(s => s == HttpStatusCode.Conflict).Should().Be(11);
        (await Factory.WithDbAsync(d => d.Designs.IgnoreQueryFilters().CountAsync(x => x.RoomId == room.Id, _ct))).Should().Be(DesignRules.MaxDesignsPerRoom);

        using var blank = await user.Send(HttpMethod.Post, $"/api/v1/rooms/{room.Id}/designs", new CreateDesignRequest("One too many"));
        blank.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await blank.Content.ReadAsStringAsync(_ct)).Should().Contain("design_limit_reached");
    }

    [Fact]
    public async Task A_render_becomes_the_thumbnail_without_changing_the_design_version()
    {
        var (user, room) = await RoomAsync();
        await user.GiveConsentAsync();
        await user.AddPhotoAsync(room.Id);
        var design = await user.GetAsync<DesignResponse>($"/api/v1/designs/{room.CurrentDesignId}");
        var photoCover = (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).CoverThumbnailUrl;

        var first = await user.SetDesignThumbnailAsync(design.Id, TestFiles.Png(640, 400));
        first.ThumbnailUrl.Should().NotBeNull();
        first.Version.Should().Be(design.Version, "a stored render must not make the planner's next autosave a conflict");
        using (var image = await user.Get(first.ThumbnailUrl!))
        {
            image.StatusCode.Should().Be(HttpStatusCode.OK);
            image.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        }

        var row = await Factory.WithDbAsync(d => d.DesignThumbnails.IgnoreQueryFilters().SingleAsync(t => t.DesignId == design.Id, _ct));
        row.Width.Should().Be(512, "renders are scaled to the thumbnail size");
        row.StorageKey.Should().StartWith(StorageKeys.DesignPrefix(user.Account.Id, room.ProjectId, room.Id, design.Id));

        // The room and project covers prefer the latest render to the latest photo.
        var roomCover = (await user.GetAsync<RoomResponse>($"/api/v1/rooms/{room.Id}")).CoverThumbnailUrl;
        // Signed URLs carry an expiry in seconds, so two reads can differ in their query: compare the media path.
        MediaPath(roomCover).Should().NotBe(MediaPath(photoCover));
        roomCover!.Should().Contain($"designs/{design.Id:D}/thumb-");
        MediaPath((await user.GetAsync<ProjectResponse>($"/api/v1/projects/{room.ProjectId}")).CoverThumbnailUrl).Should().Be(MediaPath(roomCover));

        // A new render replaces the old one; its file goes to the deletion outbox.
        var second = await user.SetDesignThumbnailAsync(design.Id, TestFiles.Png(320, 200));
        MediaPath(second.ThumbnailUrl).Should().NotBe(MediaPath(first.ThumbnailUrl));
        (await Factory.WithDbAsync(d => d.StorageDeletions.CountAsync(s => s.Key == row.StorageKey && !s.IsPrefix, _ct))).Should().Be(1);
        (await user.GetAsync<DesignResponse>($"/api/v1/designs/{design.Id}")).Version.Should().Be(design.Version);

        // The same pipeline as any upload: no SVG, no decompression bombs, no oversized files.
        foreach (var (bytes, name, type) in new[]
        {
            (TestFiles.Svg(), "render.svg", "image/svg+xml"),
            (TestFiles.PngBomb(), "render.png", "image/png"),
            (TestFiles.TruncatedJpeg(), "render.jpg", "image/jpeg"),
        })
        {
            using var refused = await user.UploadDesignThumbnailAsync(design.Id, bytes, name, type);
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest, name);
        }

        // Past the file limit plus the multipart allowance, the request is refused before anything is read.
        using var tooBig = await user.UploadDesignThumbnailAsync(design.Id, new byte[DesignRules.MaxThumbnailBytes + (256 * 1024)]);
        tooBig.StatusCode.Should().BeOneOf(HttpStatusCode.BadRequest, HttpStatusCode.RequestEntityTooLarge);
        (await user.GetAsync<List<DesignSummary>>($"/api/v1/rooms/{room.Id}/designs")).Single().ThumbnailUrl.Should().NotBeNull("a refused upload leaves the last render in place");
    }

    private async Task<(SignedIn User, RoomResponse Room)> RoomAsync()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        // A Room project: a room in a house has its versions managed by the house (ADR-141, HouseTests).
        var project = await user.CreateProjectAsync(ProjectType.Room);
        return (user, (await user.GetAsync<List<RoomResponse>>($"/api/v1/projects/{project.Id}/rooms")).Single());
    }

    private static string MediaPath(string? signedUrl)
    {
        signedUrl.Should().NotBeNull();
        return signedUrl!.Split('?')[0];
    }
}
