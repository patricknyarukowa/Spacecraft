namespace Spacecraft.Domain.Projects;

/// <summary>
/// The latest render of a design, shown on design, room and project cards. Kept out of <see cref="Design"/> so that
/// storing a render does not change the design's row version: the planner uploads one while it is open, and its
/// next autosave must not look like a conflicting save (ADR-095).
/// </summary>
public sealed class DesignThumbnail : IOwned
{
    private DesignThumbnail() { }

    public Guid DesignId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string StorageKey { get; private set; } = string.Empty;

    public int Width { get; private set; }

    public int Height { get; private set; }

    public DateTimeOffset RenderedAt { get; private set; }

    public static DesignThumbnail Create(Design design, string storageKey, int width, int height, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(design);
        return new DesignThumbnail { DesignId = design.Id, OwnerId = design.OwnerId, StorageKey = storageKey, Width = width, Height = height, RenderedAt = now };
    }

    public void Replace(string storageKey, int width, int height, DateTimeOffset now)
    {
        StorageKey = storageKey;
        Width = width;
        Height = height;
        RenderedAt = now;
    }
}
