using System.Net;
using ImageMagick;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Admin;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>The room photo pipeline end to end (PLAN section 4.5): consent, hostile files, metadata stripping, signed URLs, tags, deletion.</summary>
[Collection(DatabaseTests.Name)]
public sealed class PhotoTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Uploads_need_current_photo_consent()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);

        using var refused = await user.UploadPhotoAsync(room.Id, TestFiles.JpegWithGps(320, 240));

        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await refused.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");
        FilesUnder(StorageKeys.RoomPrefix(user.Account.Id, project.Id, room.Id)).Should().BeEmpty();

        await user.GiveConsentAsync();
        using var accepted = await user.UploadPhotoAsync(room.Id, TestFiles.JpegWithGps(320, 240));
        accepted.StatusCode.Should().Be(HttpStatusCode.Created);
    }

    [Fact]
    public async Task Withdrawn_consent_blocks_new_uploads_but_keeps_stored_photos()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        await user.GiveConsentAsync();
        using var first = await user.UploadPhotoAsync(room.Id, TestFiles.JpegWithGps(320, 240));
        first.StatusCode.Should().Be(HttpStatusCode.Created);

        using var withdraw = await user.Send(HttpMethod.Delete, "/api/v1/account/photo-consent");
        withdraw.StatusCode.Should().Be(HttpStatusCode.OK);
        using var refused = await user.UploadPhotoAsync(room.Id, TestFiles.JpegWithGps(320, 240));

        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await refused.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("photo_consent_required");
        using var list = await user.Get($"/api/v1/rooms/{room.Id}/photos");
        (await list.ReadAsync<List<PhotoResponse>>()).Should().ContainSingle();
    }

    [Fact]
    public async Task Photos_are_reencoded_stripped_of_metadata_and_served_through_signed_urls()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);

        using var response = await user.UploadPhotoAsync(room.Id, TestFiles.JpegWithGps(1600, 1200), "..\\..\\Users\\me\\kitchen‮gnp.jpg");

        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        var photo = await response.ReadAsync<PhotoResponse>();
        response.Headers.Location!.ToString().Should().Be($"/api/v1/photos/{photo.Id}");
        photo.OriginalFileName.Should().Be("kitchengnp.jpg", "path segments and bidirectional overrides are removed");
        photo.ContentType.Should().Be("image/webp");
        (photo.Width, photo.Height).Should().Be((1600, 1200));
        photo.UrlsExpireAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddMinutes(5), TimeSpan.FromMinutes(1));

        using var anonymous = Factory.CreateClient();
        using var main = await anonymous.GetAsync(photo.Url, _ct);
        main.StatusCode.Should().Be(HttpStatusCode.OK);
        main.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        main.Headers.CacheControl!.Private.Should().BeTrue();
        main.Headers.GetValues("X-Content-Type-Options").Should().Contain("nosniff");
        var mainBytes = await main.Content.ReadAsByteArrayAsync(_ct);
        using (var image = new MagickImage(mainBytes, new MagickReadSettings { Format = MagickFormat.WebP }))
        {
            image.GetExifProfile().Should().BeNull("GPS and camera metadata must be stripped");
            image.GetXmpProfile().Should().BeNull();
            image.Comment.Should().BeNullOrEmpty();
        }

        Contains(mainBytes, "TestCam").Should().BeFalse("the camera make from EXIF must not survive anywhere in the file");
        Contains(mainBytes, "secret comment").Should().BeFalse();

        using var thumb = await anonymous.GetAsync(photo.ThumbnailUrl, _ct);
        using (var thumbnail = new MagickImage(await thumb.Content.ReadAsByteArrayAsync(_ct), new MagickReadSettings { Format = MagickFormat.WebP }))
        {
            Math.Max(thumbnail.Width, thumbnail.Height).Should().Be(480);
        }

        // The signed URL is the only way in: unsigned, tampered or re-targeted URLs are refused.
        var key = StorageKeys.PhotoMain(user.Account.Id, project.Id, room.Id, photo.Id);
        photo.Url.Should().StartWith("/media/" + key + "?");
        (await anonymous.GetAsync("/media/" + key, _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await anonymous.GetAsync(photo.Url.Replace("sig=", "sig=A", StringComparison.Ordinal), _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await anonymous.GetAsync(photo.Url.Replace("main.webp", "thumb.webp", StringComparison.Ordinal), _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        var stored = await Factory.WithDbAsync(d => d.Photos.IgnoreQueryFilters().AsNoTracking().SingleAsync(p => p.Id == photo.Id, _ct));
        stored.StorageKey.Should().Be(key);
        stored.Sha256.Should().Be(Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(mainBytes)));
        stored.OwnerId.Should().Be(user.Account.Id);

        using var room2 = await user.Get($"/api/v1/rooms/{room.Id}");
        var withCover = await room2.ReadAsync<RoomResponse>();
        withCover.PhotoCount.Should().Be(1);
        withCover.CoverThumbnailUrl.Should().StartWith("/media/" + StorageKeys.PhotoThumbnail(user.Account.Id, project.Id, room.Id, photo.Id));
    }

    public static TheoryData<string, byte[], string> HostileFiles() => new()
    {
        { "svg", TestFiles.Svg(), UploadErrors.UnsupportedType },
        { "mvg", TestFiles.Mvg(), UploadErrors.UnsupportedType },
        { "bomb", TestFiles.PngBomb(), UploadErrors.DimensionsTooLarge },
        { "truncated", TestFiles.TruncatedJpeg(), UploadErrors.Corrupt },
        { "empty", [], UploadErrors.Empty },
        { "polyglot", [.. TestFiles.Png(4, 4), .. System.Text.Encoding.ASCII.GetBytes("<script>alert(1)</script>")], "accepted" },
    };

    [Theory]
    [MemberData(nameof(HostileFiles))]
    public async Task Hostile_files_are_refused_or_neutralised(string name, byte[] content, string expected)
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);

        using var response = await user.UploadPhotoAsync(room.Id, content, name + ".jpg");

        if (expected == "accepted")
        {
            // A PNG with a script appended is a valid image; re-encoding drops everything that is not pixels.
            response.StatusCode.Should().Be(HttpStatusCode.Created);
            var photo = await response.ReadAsync<PhotoResponse>();
            using var served = await Factory.CreateClient().GetAsync(photo.Url, _ct);
            Contains(await served.Content.ReadAsByteArrayAsync(_ct), "<script>").Should().BeFalse();
            return;
        }

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var problem = await response.ReadProblemAsync();
        problem.GetProperty("code").GetString().Should().Be(expected, problem.ToString());
        problem.GetProperty("errors").TryGetProperty("file", out _).Should().BeTrue();
        FilesUnder(StorageKeys.RoomPrefix(user.Account.Id, project.Id, room.Id)).Should().BeEmpty();
        (await Factory.WithDbAsync(d => d.Photos.IgnoreQueryFilters().CountAsync(p => p.RoomId == room.Id, _ct))).Should().Be(0);
    }

    [Fact]
    public async Task Oversized_requests_are_refused_before_processing()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        var tooBig = new byte[Spacecraft.Infrastructure.Imaging.MagickImageProcessor.MaxInputBytes + 1];
        TestFiles.Png(4, 4).CopyTo(tooBig, 0);

        using var response = await user.UploadPhotoAsync(room.Id, tooBig, "huge.png", "image/png");

        response.StatusCode.Should().BeOneOf(HttpStatusCode.BadRequest, HttpStatusCode.RequestEntityTooLarge);
        FilesUnder(StorageKeys.RoomPrefix(user.Account.Id, project.Id, room.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task Photos_are_tagged_with_walls_of_their_room_only()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        var photo = await user.AddPhotoAsync(room.Id);
        var wall = room.Geometry.Walls[1].Id;

        using var tagged = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new UpdatePhotoRequest(wall));
        tagged.StatusCode.Should().Be(HttpStatusCode.OK);
        (await tagged.ReadAsync<PhotoResponse>()).WallTag.Should().Be(wall);

        using var unknown = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new UpdatePhotoRequest("w99"));
        unknown.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        using var hostile = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new UpdatePhotoRequest("<w1>"));
        hostile.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var cleared = await user.Send(HttpMethod.Patch, $"/api/v1/photos/{photo.Id}", new UpdatePhotoRequest(null));
        (await cleared.ReadAsync<PhotoResponse>()).WallTag.Should().BeNull();

        using var list = await user.Get($"/api/v1/rooms/{room.Id}/photos");
        (await list.ReadAsync<IReadOnlyList<PhotoResponse>>()).Should().ContainSingle().Which.Id.Should().Be(photo.Id);
    }

    [Fact]
    public async Task Deleting_a_photo_removes_its_files_through_the_outbox()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        var photo = await user.AddPhotoAsync(room.Id);
        var prefix = StorageKeys.PhotoPrefix(user.Account.Id, project.Id, room.Id, photo.Id);
        FilesUnder(prefix).Should().HaveCount(2);

        using var deleted = await user.Send(HttpMethod.Delete, $"/api/v1/photos/{photo.Id}");

        deleted.StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await user.Get($"/api/v1/photos/{photo.Id}")).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await Factory.WithDbAsync(d => d.StorageDeletions.AnyAsync(s => s.Key == prefix && s.IsPrefix, _ct))).Should().BeTrue();
        await DrainOutboxAsync();
        FilesUnder(prefix).Should().BeEmpty();
    }

    [Fact]
    public async Task Parallel_uploads_cannot_exceed_the_photo_limit()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        await Factory.WithDbAsync(async d =>
        {
            var row = await d.Rooms.IgnoreQueryFilters().SingleAsync(r => r.Id == room.Id, _ct);
            for (var i = 0; i < PhotoRules.MaxPhotosPerRoom - 1; i++)
            {
                d.Photos.Add(Photo.Create(Photo.NewId(DateTimeOffset.UtcNow), row, project.Id, "seed.jpg", 10, 4, 4, new string('a', 64), DateTimeOffset.UtcNow));
            }

            await d.SaveChangesAsync(_ct);
        });

        var image = TestFiles.Png(64, 48);
        var responses = await Task.WhenAll(Enumerable.Range(0, 4).Select(_ => user.UploadPhotoAsync(room.Id, image, "race.png", "image/png")));

        responses.Count(r => r.StatusCode == HttpStatusCode.Created).Should().Be(1);
        responses.Count(r => r.StatusCode == HttpStatusCode.Conflict).Should().Be(3);
        foreach (var response in responses)
        {
            response.Dispose();
        }

        (await Factory.WithDbAsync(d => d.Photos.IgnoreQueryFilters().CountAsync(p => p.RoomId == room.Id, _ct))).Should().Be(PhotoRules.MaxPhotosPerRoom);

        // The losers' files were removed straight away; only the winner's two files remain.
        FilesUnder(StorageKeys.RoomPrefix(user.Account.Id, project.Id, room.Id)).Should().HaveCount(2);
    }

    [Fact]
    public async Task Deleting_the_account_erases_projects_rooms_photos_and_files()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync();
        var room = await user.CreateRoomAsync(project.Id);
        await user.AddPhotoAsync(room.Id);
        FilesUnder(StorageDeletion.UserPrefix(user.Account.Id)).Should().HaveCount(2);

        using var deleted = await user.Send(HttpMethod.Delete, "/api/v1/account", new Application.Auth.DeleteAccountRequest(user.Account.Password));

        deleted.StatusCode.Should().Be(HttpStatusCode.Accepted);
        await Factory.WithDbAsync(async d =>
        {
            (await d.Projects.IgnoreQueryFilters().AnyAsync(p => p.OwnerId == user.Account.Id, _ct)).Should().BeFalse();
            (await d.Rooms.IgnoreQueryFilters().AnyAsync(r => r.OwnerId == user.Account.Id, _ct)).Should().BeFalse();
            (await d.Photos.IgnoreQueryFilters().AnyAsync(p => p.OwnerId == user.Account.Id, _ct)).Should().BeFalse();
        });
        await DrainOutboxAsync();
        FilesUnder(StorageDeletion.UserPrefix(user.Account.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task Heic_photos_from_phones_are_converted_and_lose_their_location()
    {
        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        await user.GiveConsentAsync();
        var project = await user.CreateProjectAsync(ProjectType.Room);
        var room = await RoomOf(user, project.Id);
        var heic = TestFiles.Heic();
        Contains(heic, "Spacecraft test fixture").Should().BeTrue("the fixture carries EXIF to strip");

        // Content type and name as an iPhone or Android gallery sends them; the server goes by the bytes.
        using var response = await user.UploadPhotoAsync(room.Id, heic, "IMG_0001.HEIC", "image/heic");

        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        var photo = await response.ReadAsync<PhotoResponse>();
        photo.ContentType.Should().Be("image/webp");
        (photo.Width, photo.Height).Should().Be((640, 480));
        using var anonymous = Factory.CreateClient();
        var bytes = await anonymous.GetByteArrayAsync(photo.Url, _ct);
        using (var image = new MagickImage(bytes, new MagickReadSettings { Format = MagickFormat.WebP }))
        {
            image.GetExifProfile().Should().BeNull("HEIC location metadata must be stripped like JPEG's");
        }

        Contains(bytes, "Spacecraft test fixture").Should().BeFalse();
    }

    private static bool Contains(byte[] haystack, string ascii) => haystack.AsSpan().IndexOf(System.Text.Encoding.ASCII.GetBytes(ascii)) >= 0;

    private static async Task<RoomResponse> RoomOf(SignedIn user, Guid projectId)
    {
        using var response = await user.Get($"/api/v1/projects/{projectId}/rooms");
        return (await response.ReadAsync<IReadOnlyList<RoomResponse>>()).Single();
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
