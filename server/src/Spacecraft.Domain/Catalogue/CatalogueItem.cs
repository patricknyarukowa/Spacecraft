using System.Text.Json;
using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Catalogue;

public enum CatalogueCategory
{
    Bedroom = 1,
    Living = 2,
    Kitchen = 3,
    Bathroom = 4,
    Office = 5,
    Decor = 6,

    /// <summary>Columns, fireplaces, partitions and simple forms, offered by the Build panel (ADR-131).</summary>
    Construction = 7,

    /// <summary>Trees, plants, rocks, garden furniture and play equipment, offered by the Outdoor panel (ADR-151).</summary>
    Outdoor = 8,
}

/// <summary>A colour/material variant offered for an item (for example "Oak" #B08A5B).</summary>
public sealed record CatalogueVariant(string Name, string ColourHex);

/// <summary>Everything an admin edits about an item. Validated in Application; guarded again here.</summary>
public sealed record CatalogueItemSpec(
    string Name,
    CatalogueCategory Category,
    int WidthMm,
    int DepthMm,
    int HeightMm,
    decimal MinScale,
    decimal MaxScale,
    IReadOnlyList<CatalogueVariant> Variants,
    string Licence,
    string? Attribution,
    string? SourceUrl,
    int ElevationMm = 0);

public static class CatalogueRules
{
    public const int NameMaxLength = 100;
    public const int AttributionMaxLength = 300;
    public const int SourceUrlMaxLength = 500;
    public const int MinDimensionMm = 10;
    public const int MaxDimensionMm = 10_000;

    /// <summary>Highest default mounting height (wall cabinets, mirrors, a screen on a unit).</summary>
    public const int MaxElevationMm = 5_000;
    public const decimal MinScaleFloor = 0.2m;
    public const decimal MaxScaleCeiling = 6m;

    /// <summary>
    /// The seeded "Box" (ADR-119): a plain 500 mm cube that stands in, at the size seen in a photo, for something the
    /// catalogue has no model for. Its scale range covers 100 mm to 3 m.
    /// </summary>
    public static readonly Guid BoxItemId = Guid.Parse("0193a4f0-0000-7000-8000-c000000003e7");
    public const int MaxVariants = 12;
    public const int VariantNameMaxLength = 40;

    /// <summary>Open licences only (CLAUDE.md section 0.8). CC-BY needs an attribution.</summary>
    public static readonly IReadOnlySet<string> Licences = new HashSet<string>(StringComparer.Ordinal)
    {
        "CC0-1.0", "CC-BY-3.0", "CC-BY-4.0", "MIT", "Apache-2.0", "Original",
    };

    public static bool RequiresAttribution(string licence) => licence.StartsWith("CC-BY", StringComparison.Ordinal);
}

/// <summary>
/// A furniture item in the shared catalogue. Retired items keep their row so saved scenes that reference them
/// still render (PLAN section 5.1); there is no hard delete.
/// </summary>
public sealed class CatalogueItem
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    private CatalogueItem() { }

    public Guid Id { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public CatalogueCategory Category { get; private set; }

    public int WidthMm { get; private set; }

    public int DepthMm { get; private set; }

    public int HeightMm { get; private set; }

    /// <summary>Where the planner places the item's base when it is added: 0 for floor-standing items.</summary>
    public int ElevationMm { get; private set; }

    public decimal MinScale { get; private set; }

    public decimal MaxScale { get; private set; }

    /// <summary>Storage key of the GLB; null until uploaded (the planner then shows a sized placeholder box).</summary>
    public string? ModelKey { get; private set; }

    public long? ModelBytes { get; private set; }

    public string? ThumbnailKey { get; private set; }

    public string VariantsJson { get; private set; } = "[]";

    public string Licence { get; private set; } = string.Empty;

    public string? Attribution { get; private set; }

    public string? SourceUrl { get; private set; }

    public bool IsActive { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public IReadOnlyList<CatalogueVariant> Variants =>
        JsonSerializer.Deserialize<List<CatalogueVariant>>(VariantsJson, Json) ?? [];

    /// <summary>Creates an active item. Seeded items pass a fixed <c>id</c> so that seeding is idempotent.</summary>
    public static CatalogueItem Create(CatalogueItemSpec spec, DateTimeOffset now, Guid? id = null)
    {
        var item = new CatalogueItem { Id = id ?? Ids.New(now), IsActive = true, CreatedAt = now };
        item.Apply(spec, now);
        return item;
    }

    public void Update(CatalogueItemSpec spec, DateTimeOffset now) => Apply(spec, now);

    /// <summary>Points the item at a new model and returns the key it replaced (to queue for deletion).</summary>
    public string? ReplaceModel(string key, long bytes, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(key);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(bytes);
        var previous = ModelKey;
        ModelKey = key;
        ModelBytes = bytes;
        UpdatedAt = now;
        return previous == key ? null : previous;
    }

    /// <summary>Points the item at a new thumbnail and returns the key it replaced.</summary>
    public string? ReplaceThumbnail(string key, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(key);
        var previous = ThumbnailKey;
        ThumbnailKey = key;
        UpdatedAt = now;
        return previous == key ? null : previous;
    }

    public void Retire(DateTimeOffset now)
    {
        IsActive = false;
        UpdatedAt = now;
    }

    public void Restore(DateTimeOffset now)
    {
        IsActive = true;
        UpdatedAt = now;
    }

    private void Apply(CatalogueItemSpec spec, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(spec);
        ArgumentException.ThrowIfNullOrWhiteSpace(spec.Name);
        if (spec.Name.Length > CatalogueRules.NameMaxLength || !Enum.IsDefined(spec.Category))
        {
            throw new ArgumentException("The item name or category is invalid.", nameof(spec));
        }

        foreach (var size in new[] { spec.WidthMm, spec.DepthMm, spec.HeightMm })
        {
            ArgumentOutOfRangeException.ThrowIfLessThan(size, CatalogueRules.MinDimensionMm, nameof(spec));
            ArgumentOutOfRangeException.ThrowIfGreaterThan(size, CatalogueRules.MaxDimensionMm, nameof(spec));
        }

        ArgumentOutOfRangeException.ThrowIfNegative(spec.ElevationMm, nameof(spec));
        ArgumentOutOfRangeException.ThrowIfGreaterThan(spec.ElevationMm, CatalogueRules.MaxElevationMm, nameof(spec));

        if (spec.MinScale < CatalogueRules.MinScaleFloor || spec.MaxScale > CatalogueRules.MaxScaleCeiling
            || spec.MinScale > 1m || spec.MaxScale < 1m)
        {
            throw new ArgumentOutOfRangeException(nameof(spec), "The scale range must include 1 and stay within 0.2 to 6.");
        }

        if (!CatalogueRules.Licences.Contains(spec.Licence)
            || (CatalogueRules.RequiresAttribution(spec.Licence) && string.IsNullOrWhiteSpace(spec.Attribution)))
        {
            throw new ArgumentException("The licence is not allowed, or needs an attribution.", nameof(spec));
        }

        if (spec.Variants.Count > CatalogueRules.MaxVariants)
        {
            throw new ArgumentException($"An item can have at most {CatalogueRules.MaxVariants} variants.", nameof(spec));
        }

        Name = spec.Name;
        Category = spec.Category;
        WidthMm = spec.WidthMm;
        DepthMm = spec.DepthMm;
        HeightMm = spec.HeightMm;
        ElevationMm = spec.ElevationMm;
        MinScale = spec.MinScale;
        MaxScale = spec.MaxScale;
        VariantsJson = JsonSerializer.Serialize(spec.Variants, Json);
        Licence = spec.Licence;
        Attribution = string.IsNullOrWhiteSpace(spec.Attribution) ? null : spec.Attribution;
        SourceUrl = string.IsNullOrWhiteSpace(spec.SourceUrl) ? null : spec.SourceUrl;
        UpdatedAt = now;
    }
}
