using System.Net;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Api.IntegrationTests.Projects;
using Spacecraft.Application.Catalogue;
using Spacecraft.Domain.Catalogue;

namespace Spacecraft.Api.IntegrationTests.Admin;

/// <summary>
/// The shipped furniture catalogue (ADR-087): every model and thumbnail in assets/catalogue passes the real upload
/// pipeline, and seeding is idempotent and leaves admins' changes alone.
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed class CatalogueSeedTests(SqlServerFixture db)
{
    private static readonly Guid DoubleBed = new("0193a4f0-0000-7000-8000-c00000000001");
    private static readonly Guid WallCabinet = new("0193a4f0-0000-7000-8000-c0000000002f");
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task The_shipped_catalogue_is_seeded_once_through_the_upload_pipeline()
    {
        var manifest = JsonDocument.Parse(await File.ReadAllBytesAsync(Path.Combine(AppContext.BaseDirectory, "SeedData", "catalogue", "manifest.json"), _ct));
        var ids = manifest.RootElement.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetGuid()).ToList();
        ids.Should().HaveCountGreaterThanOrEqualTo(60).And.OnlyHaveUniqueItems();

        await SeedAsync();

        var rows = await Factory.WithDbAsync(d => d.CatalogueItems.AsNoTracking().Where(i => ids.Contains(i.Id)).ToListAsync(_ct));
        rows.Should().HaveCount(ids.Count);
        rows.Should().OnlyContain(i => i.IsActive && i.ModelKey != null && i.ThumbnailKey != null);
        rows.Should().OnlyContain(i => (i.Licence == "CC0-1.0" && i.Attribution != null) || (i.Licence == "Original" && i.Attribution == null),
            "kit models are CC0 with Kenney's attribution; the shapes drawn by our build script are original work");
        rows.Count(i => i.Licence == "Original").Should().Be(81, "40 generated shapes, the Box, 10 Construction items and 30 outdoor shapes (ADR-118, ADR-119, ADR-131, ADR-151)");
        var box = rows.Single(i => i.Id == CatalogueRules.BoxItemId);
        (box.Name, box.MinScale * box.WidthMm, box.MaxScale * box.WidthMm).Should().Be(("Box", 100m, 3000m), "a labelled box covers 100 mm to 3 m (ADR-119)");
        rows.Select(i => i.Category).Distinct().Should().BeEquivalentTo(Enum.GetValues<CatalogueCategory>(), "every category has items");

        var user = await ProjectTestHelpers.SignInUserAsync(Factory);
        var bed = await user.GetAsync<CatalogueItemResponse>($"/api/v1/catalogue/items/{DoubleBed}");
        bed.Name.Should().Be("Double bed");
        bed.WidthMm.Should().Be(1600);
        bed.Variants.Should().Contain(v => v.Name == "Sage");
        (await user.GetAsync<CatalogueItemResponse>($"/api/v1/catalogue/items/{WallCabinet}")).ElevationMm.Should().Be(1450);
        using (var model = await user.Get(bed.ModelUrl!))
        {
            model.StatusCode.Should().Be(HttpStatusCode.OK);
            model.Content.Headers.ContentType!.MediaType.Should().Be("model/gltf-binary");
        }

        // An admin's change survives a restart; an interrupted seed (a missing file) is completed.
        await Factory.WithDbAsync(d => d.CatalogueItems.Where(i => i.Id == DoubleBed)
            .ExecuteUpdateAsync(s => s.SetProperty(i => i.Name, "King bed").SetProperty(i => i.ThumbnailKey, (string?)null), _ct));
        var audits = await AuditCountAsync();

        await SeedAsync();

        var after = await Factory.WithDbAsync(d => d.CatalogueItems.AsNoTracking().SingleAsync(i => i.Id == DoubleBed, _ct));
        after.Name.Should().Be("King bed");
        after.ThumbnailKey.Should().NotBeNull();
        (await AuditCountAsync()).Should().Be(audits + 1, "only the missing thumbnail was uploaded again");
    }

    private async Task SeedAsync()
    {
        // Program runs CatalogueSeeder at startup; a derived host with seeding enabled does exactly that.
        await using var host = Factory.WithSettings(("Seed:Catalogue:Enabled", "true"));
        _ = host.Services;
    }

    private Task<int> AuditCountAsync() =>
        Factory.WithDbAsync(d => d.AuditLogs.CountAsync(a => a.ActorUserId == null && a.Action.StartsWith("Admin.Catalogue."), _ct));
}
