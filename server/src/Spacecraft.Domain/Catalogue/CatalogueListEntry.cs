namespace Spacecraft.Domain.Catalogue;

/// <summary>The two lists My items shows (ADR-129).</summary>
public enum CatalogueListKind
{
    Favourite = 1,
    Recent = 2,
}

/// <summary>
/// One catalogue item on one of a user's lists (ADR-129). One row per entry, so favouriting on two devices at once
/// adds two rows instead of one device's whole list overwriting the other's.
/// </summary>
public sealed class CatalogueListEntry
{
    private CatalogueListEntry() { }

    public CatalogueListEntry(Guid userId, CatalogueListKind kind, Guid catalogueItemId, DateTimeOffset at)
    {
        UserId = userId;
        Kind = kind;
        CatalogueItemId = catalogueItemId;
        At = at;
    }

    public Guid UserId { get; private set; }

    public CatalogueListKind Kind { get; private set; }

    public Guid CatalogueItemId { get; private set; }

    /// <summary>When the item was favourited, or last added to a design.</summary>
    public DateTimeOffset At { get; private set; }
}

public static class CatalogueListRules
{
    public const int MaxFavourites = 200;

    /// <summary>Recent keeps the last this many items; older ones drop off.</summary>
    public const int MaxRecent = 24;
}
