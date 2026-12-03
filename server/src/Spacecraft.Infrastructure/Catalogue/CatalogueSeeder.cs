using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Catalogue;

/// <summary>
/// Seeds the furniture catalogue shipped in assets/catalogue (ADR-087, built by scripts/catalogue/build-catalogue.mjs).
/// Every item goes through <see cref="CatalogueService.SeedAsync"/>, so models and thumbnails pass the same
/// inspection, scanning and re-encoding as admin uploads. Items already present are left alone.
/// </summary>
public static partial class CatalogueSeeder
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new JsonStringEnumConverter() },
    };

    public static async Task SeedAsync(IServiceProvider services, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(services);
        var settings = services.GetRequiredService<IOptions<SeedCatalogueSettings>>().Value;
        if (!settings.Enabled)
        {
            return;
        }

        var logger = services.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(CatalogueSeeder));
        var root = Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, settings.Path));
        var manifestPath = Path.Combine(root, "manifest.json");
        if (!File.Exists(manifestPath))
        {
            LogMissing(logger, root);
            return;
        }

        var manifest = JsonSerializer.Deserialize<SeedManifest>(await File.ReadAllBytesAsync(manifestPath, cancellationToken), Json)
            ?? throw new InvalidOperationException("The catalogue seed manifest is empty.");
        int created = 0, completed = 0;
        foreach (var entry in manifest.Items)
        {
            // A fresh scope per item keeps each change set (and the DbContext's tracked entities) small.
            await using var scope = services.CreateAsyncScope();
            var catalogue = scope.ServiceProvider.GetRequiredService<CatalogueService>();
            var spec = new CatalogueItemSpec(entry.Name, entry.Category, entry.WidthMm, entry.DepthMm, entry.HeightMm, entry.MinScale,
                entry.MaxScale, [.. entry.Variants.Select(v => new CatalogueVariant(v.Name, v.ColourHex))], entry.Licence, entry.Attribution,
                entry.SourceUrl, entry.ElevationMm);
            var outcome = await catalogue.SeedAsync(entry.Id, spec,
                await File.ReadAllBytesAsync(Within(root, entry.Model), cancellationToken),
                await File.ReadAllBytesAsync(Within(root, entry.Thumbnail), cancellationToken),
                cancellationToken);
            created += outcome == CatalogueSeedOutcome.Created ? 1 : 0;
            completed += outcome == CatalogueSeedOutcome.Completed ? 1 : 0;
        }

        if (created + completed > 0)
        {
            LogSeeded(logger, created, completed, manifest.Items.Count);
        }
    }

    /// <summary>Resolves a manifest path, refusing anything that would leave the seed folder.</summary>
    private static string Within(string root, string relative)
    {
        var full = Path.GetFullPath(Path.Combine(root, relative));
        return full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)
            ? full
            : throw new InvalidOperationException($"The catalogue seed manifest points outside its folder: {relative}");
    }

    [LoggerMessage(EventId = 3101, EventName = "CatalogueSeeded", Level = LogLevel.Information,
        Message = "Seeded the furniture catalogue: {Created} new, {Completed} completed, {Total} in the manifest.")]
    private static partial void LogSeeded(ILogger logger, int created, int completed, int total);

    [LoggerMessage(EventId = 3102, EventName = "CatalogueSeedMissing", Level = LogLevel.Warning,
        Message = "Catalogue seeding is enabled but no manifest was found in {Folder}.")]
    private static partial void LogMissing(ILogger logger, string folder);

    private sealed record SeedManifest(IReadOnlyList<SeedItem> Items);

    private sealed record SeedVariant(string Name, string ColourHex);

    private sealed record SeedItem(
        Guid Id,
        string Name,
        CatalogueCategory Category,
        int WidthMm,
        int DepthMm,
        int HeightMm,
        int ElevationMm,
        decimal MinScale,
        decimal MaxScale,
        IReadOnlyList<SeedVariant> Variants,
        string Licence,
        string? Attribution,
        string? SourceUrl,
        string Model,
        string Thumbnail);
}
