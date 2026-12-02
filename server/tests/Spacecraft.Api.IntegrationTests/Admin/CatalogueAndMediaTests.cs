using System.Net;
using System.Net.Http.Headers;
using ImageMagick;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Persistence.Seed;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Api.IntegrationTests.Admin;

[Collection(DatabaseTests.Name)]
public sealed class CatalogueAndMediaTests(SqlServerFixture db)
{
    private const string Items = "/api/v1/admin/catalogue/items";
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    private static CatalogueItemRequest NewItem(string? name = null, CatalogueCategory category = CatalogueCategory.Living) =>
        new(name ?? "Sofa " + Guid.NewGuid().ToString("N")[..8], category, 2000, 900, 800, 0.5m, 2m,
            [new CatalogueVariantDto("Grey", "#a1b2c3")], "CC0-1.0", null, "https://polyhaven.com/a/sofa");

    [Fact]
    public async Task Admins_create_and_update_items_with_optimistic_concurrency()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);

        using var created = await admin.Send(HttpMethod.Post, Items, NewItem());
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var item = await created.ReadAsync<CatalogueItemResponse>();
        created.Headers.Location!.ToString().Should().Be($"{Items}/{item.Id}");
        created.Headers.ETag!.Tag.Should().Be($"\"{item.Version}\"");
        item.Variants.Should().ContainSingle().Which.ColourHex.Should().Be("#A1B2C3");

        var update = NewItem("Renamed sofa");
        using var ok = await SendWithIfMatch(admin, $"{Items}/{item.Id}", update, item.Version);
        ok.StatusCode.Should().Be(HttpStatusCode.OK);

        using var stale = await SendWithIfMatch(admin, $"{Items}/{item.Id}", NewItem("Lost update"), item.Version);
        stale.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);

        using var noPrecondition = await admin.Send(HttpMethod.Put, $"{Items}/{item.Id}", NewItem("Last write wins"));
        noPrecondition.StatusCode.Should().Be(HttpStatusCode.OK);
        (await noPrecondition.ReadAsync<CatalogueItemResponse>()).Name.Should().Be("Last write wins");

        using var garbage = await SendWithIfMatch(admin, $"{Items}/{item.Id}", update, "not-a-version");
        garbage.StatusCode.Should().Be(HttpStatusCode.PreconditionFailed);

        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueCreated, item.Id);
        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueUpdated, item.Id);
    }

    [Fact]
    public async Task Invalid_items_are_rejected_with_field_errors()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);

        using var response = await admin.Send(HttpMethod.Post, Items, NewItem() with { Licence = "CC-BY-4.0", SourceUrl = "javascript:alert(1)", WidthMm = 1 });
        var problem = await response.ReadProblemAsync();

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        var errors = problem.GetProperty("errors");
        errors.TryGetProperty("attribution", out _).Should().BeTrue();
        errors.TryGetProperty("sourceUrl", out _).Should().BeTrue();
        errors.TryGetProperty("widthMm", out _).Should().BeTrue();
    }

    [Fact]
    public async Task Model_and_thumbnail_uploads_are_validated_stored_and_served()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);

        using var model = await admin.Upload($"{Items}/{item.Id}/model", TestFiles.Glb(), "sofa.glb", "model/gltf-binary");
        model.StatusCode.Should().Be(HttpStatusCode.OK, await model.Content.ReadAsStringAsync(_ct));
        var withModel = await model.ReadAsync<CatalogueItemResponse>();
        withModel.ModelUrl.Should().MatchRegex($"^/media/catalogue/{item.Id}/model-[0-9a-f]{{32}}\\.glb$");
        withModel.ModelBytes.Should().Be(TestFiles.Glb().Length);

        // The admin claims a PNG called evil.php: only the bytes count, and the output is our own WebP.
        using var thumb = await admin.Upload($"{Items}/{item.Id}/thumbnail", TestFiles.JpegWithGps(), "../../evil.php", "text/html");
        thumb.StatusCode.Should().Be(HttpStatusCode.OK, await thumb.Content.ReadAsStringAsync(_ct));
        var withThumb = await thumb.ReadAsync<CatalogueItemResponse>();
        withThumb.ThumbnailUrl.Should().MatchRegex($"^/media/catalogue/{item.Id}/thumb-[0-9a-f]{{32}}\\.webp$");

        using var anonymous = Factory.CreateClient();
        using var image = await anonymous.GetAsync(withThumb.ThumbnailUrl, _ct);
        image.StatusCode.Should().Be(HttpStatusCode.OK);
        image.Content.Headers.ContentType!.MediaType.Should().Be("image/webp");
        image.Headers.CacheControl!.ToString().Should().Contain("immutable");
        image.Headers.GetValues("X-Content-Type-Options").Should().Equal("nosniff");
        image.Headers.GetValues("Cross-Origin-Resource-Policy").Should().Equal("cross-origin");
        image.Content.Headers.ContentDisposition!.DispositionType.Should().Be("inline");
        using (var served = new MagickImage(await image.Content.ReadAsByteArrayAsync(_ct)))
        {
            served.GetExifProfile().Should().BeNull("EXIF/GPS must be stripped before storage");
        }

        using var glb = await anonymous.GetAsync(withModel.ModelUrl, _ct);
        glb.Content.Headers.ContentType!.MediaType.Should().Be("model/gltf-binary");
        (await glb.Content.ReadAsByteArrayAsync(_ct)).Should().Equal(TestFiles.Glb());

        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueModelUploaded, item.Id);
        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueThumbnailUploaded, item.Id);
    }

    [Fact]
    public async Task Replaced_files_are_queued_for_deletion_and_the_worker_removes_them()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);
        using var first = await admin.Upload($"{Items}/{item.Id}/thumbnail", TestFiles.Png(300, 200), "a.png", "image/png");
        var firstUrl = (await first.ReadAsync<CatalogueItemResponse>()).ThumbnailUrl!;
        using var second = await admin.Upload($"{Items}/{item.Id}/thumbnail", TestFiles.Png(400, 200), "b.png", "image/png");
        var secondUrl = (await second.ReadAsync<CatalogueItemResponse>()).ThumbnailUrl!;
        secondUrl.Should().NotBe(firstUrl);

        await using var scope = Factory.Services.CreateAsyncScope();
        var processor = scope.ServiceProvider.GetRequiredService<StorageDeletionProcessor>();
        while (await processor.ProcessBatchAsync(_ct) > 0)
        {
        }

        using var anonymous = Factory.CreateClient();
        (await anonymous.GetAsync(firstUrl, _ct)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await anonymous.GetAsync(secondUrl, _ct)).StatusCode.Should().Be(HttpStatusCode.OK);
        var oldKey = firstUrl[MediaPaths.Prefix.Length..];
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().StorageDeletions.AnyAsync(d => d.Key == oldKey, _ct)).Should().BeFalse();
    }

    [Theory]
    [InlineData("svg")]
    [InlineData("mvg")]
    [InlineData("bomb")]
    [InlineData("truncated")]
    [InlineData("glb-as-image")]
    public async Task Hostile_thumbnails_are_rejected_and_audited(string kind)
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);
        var payload = kind switch
        {
            "svg" => TestFiles.Svg(),
            "mvg" => TestFiles.Mvg(),
            "bomb" => TestFiles.PngBomb(10_000),
            "truncated" => TestFiles.TruncatedJpeg(),
            _ => TestFiles.Glb(),
        };

        using var response = await admin.Upload($"{Items}/{item.Id}/thumbnail", payload, "photo.png", "image/png");

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await response.ReadProblemAsync()).GetProperty("errors").TryGetProperty("file", out _).Should().BeTrue();
        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.CatalogueItems.SingleAsync(i => i.Id == item.Id, _ct)).ThumbnailKey.Should().BeNull();
        (await context.AuditLogs.AnyAsync(a => a.Action == AuditActions.AdminCatalogueThumbnailUploaded && a.TargetId == item.Id.ToString("D") && a.Outcome == AuditOutcome.Denied, _ct))
            .Should().BeTrue();
    }

    [Fact]
    public async Task Hostile_models_are_rejected()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);
        var external = TestFiles.Glb(TestFiles.MinimalGltfJson.Replace("\"buffers\":[{\"byteLength\":36}]", "\"buffers\":[{\"uri\":\"https://evil.example/x.bin\",\"byteLength\":36}]", StringComparison.Ordinal));

        using var uri = await admin.Upload($"{Items}/{item.Id}/model", external, "x.glb");
        using var png = await admin.Upload($"{Items}/{item.Id}/model", TestFiles.Png(), "x.glb");

        uri.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        png.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await png.ReadProblemAsync()).GetProperty("code").GetString().Should().Be(UploadErrors.UnsupportedType);
    }

    [Fact]
    public async Task Oversized_uploads_are_refused()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);

        using var response = await admin.Upload($"{Items}/{item.Id}/thumbnail", new byte[UploadLimitsForTests.ImageBytes + (256 * 1024)], "big.png", "image/png");

        response.StatusCode.Should().BeOneOf(HttpStatusCode.RequestEntityTooLarge, HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Uploads_without_a_file_field_are_rejected()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var item = await CreateItem(admin);
        using var form = new MultipartFormDataContent { { new StringContent("x"), "notfile" } };
        using var request = new HttpRequestMessage(HttpMethod.Put, $"{Items}/{item.Id}/thumbnail") { Content = form };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", admin.Token);

        using var response = await admin.Client.SendAsync(request, _ct);

        response.StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [Fact]
    public async Task Users_see_only_active_items_and_filter_by_category_and_size()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var user = await AdminTestHelpers.SignInAsync(Factory, admin: false);
        var tag = Guid.NewGuid().ToString("N")[..8];
        var bed = await CreateItem(admin, NewItem($"Bed {tag}", CatalogueCategory.Bedroom) with { WidthMm = 1600 });
        var retired = await CreateItem(admin, NewItem($"Old bed {tag}", CatalogueCategory.Bedroom));
        (await admin.Send(HttpMethod.Post, $"{Items}/{retired.Id}/retire")).Dispose();

        using var list = await user.Get($"/api/v1/catalogue/items?search={tag}&category=bedroom");
        (await list.ReadAsync<PagedResponse<CatalogueItemResponse>>()).Items.Select(i => i.Id).Should().Equal(bed.Id);
        using var narrow = await user.Get($"/api/v1/catalogue/items?search={tag}&maxWidthMm=1000");
        (await narrow.ReadAsync<PagedResponse<CatalogueItemResponse>>()).Items.Should().BeEmpty();
        using var hidden = await user.Get($"/api/v1/catalogue/items/{retired.Id}");
        hidden.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var includeRetired = await user.Get($"/api/v1/catalogue/items?search={tag}&includeRetired=true");
        (await includeRetired.ReadAsync<PagedResponse<CatalogueItemResponse>>()).Items.Should().ContainSingle("users cannot opt in to retired items");

        using var adminList = await admin.Get($"{Items}?search={tag}&includeRetired=true");
        (await adminList.ReadAsync<PagedResponse<CatalogueItemResponse>>()).TotalCount.Should().Be(2);
        using var badCategory = await user.Get("/api/v1/catalogue/items?category=1");
        badCategory.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        (await admin.Send(HttpMethod.Post, $"{Items}/{retired.Id}/restore")).Dispose();
        using var restored = await user.Get($"/api/v1/catalogue/items/{retired.Id}");
        restored.StatusCode.Should().Be(HttpStatusCode.OK);
        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueRetired, retired.Id);
        await AssertAudited(admin.Account.Id, AuditActions.AdminCatalogueRestored, retired.Id);
    }

    [Fact]
    public async Task Built_in_templates_are_seeded_and_read_only()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var user = await AdminTestHelpers.SignInAsync(Factory, admin: false);

        using var list = await user.Get("/api/v1/room-templates");
        var templates = await list.ReadAsync<List<RoomTemplateResponse>>();
        templates.Where(t => t.IsBuiltIn).Select(t => t.Id).Should().BeEquivalentTo(BuiltInTemplates.All.Select(d => d.Id));

        var rectangle = BuiltInTemplates.All[0].Id;
        using var edit = await admin.Send(HttpMethod.Put, $"/api/v1/admin/room-templates/{rectangle}",
            new RoomTemplateRequest("Hijacked", null, RoomShapes.Rectangle(4000, 3000)));
        edit.StatusCode.Should().Be(HttpStatusCode.Conflict);
    }

    [Fact]
    public async Task Admins_manage_templates_with_validated_geometry_and_thumbnails()
    {
        var admin = await AdminTestHelpers.SignInAsync(Factory, admin: true);
        var user = await AdminTestHelpers.SignInAsync(Factory, admin: false);
        var name = "Studio " + Guid.NewGuid().ToString("N")[..8];

        using var invalid = await admin.Send(HttpMethod.Post, "/api/v1/admin/room-templates",
            new RoomTemplateRequest(name, null, RoomShapes.Rectangle(4000, 3000, ceilingMm: 900)));
        invalid.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await invalid.ReadProblemAsync()).GetProperty("errors").TryGetProperty("geometry", out _).Should().BeTrue();

        using var unknownMember = await admin.Send(HttpMethod.Post, "/api/v1/admin/room-templates", new { name, geometry = new { schemaVersion = 1, evil = true } });
        unknownMember.StatusCode.Should().Be(HttpStatusCode.BadRequest);

        using var created = await admin.Send(HttpMethod.Post, "/api/v1/admin/room-templates",
            new RoomTemplateRequest(name, "Open plan", RoomShapes.LShape(6000, 5000, 2000, 2000, openings: [RoomShapes.Door("d1", "w1", 500)])));
        created.StatusCode.Should().Be(HttpStatusCode.Created);
        var template = await created.ReadAsync<RoomTemplateResponse>();
        template.Geometry.Openings.Should().ContainSingle();

        using var thumb = await admin.Upload($"/api/v1/admin/room-templates/{template.Id}/thumbnail", TestFiles.Png(), "t.png", "image/png");
        thumb.StatusCode.Should().Be(HttpStatusCode.OK);
        (await thumb.ReadAsync<RoomTemplateResponse>()).ThumbnailUrl.Should().StartWith($"/media/templates/{template.Id}/thumb-");

        (await admin.Send(HttpMethod.Post, $"/api/v1/admin/room-templates/{template.Id}/retire")).Dispose();
        using var hidden = await user.Get($"/api/v1/room-templates/{template.Id}");
        hidden.StatusCode.Should().Be(HttpStatusCode.NotFound);
        using var adminView = await admin.Get($"/api/v1/admin/room-templates/{template.Id}");
        (await adminView.ReadAsync<RoomTemplateResponse>()).IsActive.Should().BeFalse();

        await AssertAudited(admin.Account.Id, AuditActions.AdminTemplateCreated, template.Id);
        await AssertAudited(admin.Account.Id, AuditActions.AdminTemplateThumbnailUploaded, template.Id);
        await AssertAudited(admin.Account.Id, AuditActions.AdminTemplateRetired, template.Id);
    }

    [Fact]
    public async Task Private_media_needs_a_valid_unexpired_signature()
    {
        var key = $"users/{Guid.NewGuid():D}/photos/p.webp";
        var storage = Factory.Services.GetRequiredService<IFileStorage>();
        await storage.PutAsync(key, new MemoryStream(TestFiles.Png()), "image/webp", _ct);
        var url = await storage.GetReadUrlAsync(key, TimeSpan.FromMinutes(5), _ct);
        using var client = Factory.CreateClient();

        using var ok = await client.GetAsync(url, _ct);
        ok.StatusCode.Should().Be(HttpStatusCode.OK);
        ok.Headers.CacheControl!.Private.Should().BeTrue();

        (await client.GetAsync("/media/" + key, _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await client.GetAsync(url.Replace("sig=", "sig=x", StringComparison.Ordinal), _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        var otherUser = url.Replace(key, $"users/{Guid.NewGuid():D}/photos/p.webp", StringComparison.Ordinal);
        (await client.GetAsync(otherUser, _ct)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Theory]
    [InlineData("/media/..%2f..%2fappsettings.json")]
    [InlineData("/media/catalogue/%2e%2e/%2e%2e/appsettings.json")]
    [InlineData("/media/catalogue/x/..%5c..%5cweb.config")]
    [InlineData("/media/CATALOGUE/x.webp")]
    [InlineData("/media/catalogue/missing/thumb-0.webp")]
    public async Task Media_keys_cannot_traverse_or_guess(string path)
    {
        using var client = Factory.CreateClient();

        using var response = await client.GetAsync(path, _ct);

        // Encoded dot segments are normalised before routing, so such a request leaves /media and gets the generic 401.
        response.StatusCode.Should().BeOneOf(HttpStatusCode.NotFound, HttpStatusCode.Forbidden, HttpStatusCode.BadRequest, HttpStatusCode.Unauthorized);
        (await response.Content.ReadAsStringAsync(_ct)).Should().NotContain("ConnectionStrings");
    }

    private async Task<CatalogueItemResponse> CreateItem(SignedIn admin, CatalogueItemRequest? request = null)
    {
        using var response = await admin.Send(HttpMethod.Post, Items, request ?? NewItem());
        response.StatusCode.Should().Be(HttpStatusCode.Created, await response.Content.ReadAsStringAsync(_ct));
        return await response.ReadAsync<CatalogueItemResponse>();
    }

    private async Task<HttpResponseMessage> SendWithIfMatch(SignedIn who, string path, object body, string version)
    {
        using var request = new HttpRequestMessage(HttpMethod.Put, path) { Content = System.Net.Http.Json.JsonContent.Create(body, options: TestAccounts.Json) };
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", who.Token);
        request.Headers.TryAddWithoutValidation("If-Match", $"\"{version}\"");
        return await who.Client.SendAsync(request, _ct);
    }

    private async Task AssertAudited(Guid actor, string action, Guid target)
    {
        await using var scope = Factory.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().AuditLogs
            .AnyAsync(a => a.ActorUserId == actor && a.Action == action && a.TargetId == target.ToString("D") && a.Outcome == AuditOutcome.Success, _ct))
            .Should().BeTrue($"{action} should be audited");
    }
}

internal static class UploadLimitsForTests
{
    public const int ImageBytes = Spacecraft.Api.Common.UploadLimits.ImageBytes;
}
