namespace Spacecraft.Domain.Common;

/// <summary>
/// Identifier generation (ADR-016). Every entity key is a version-7 GUID: unguessable for public
/// use (74 random bits) yet time-ordered, so clustered-index inserts stay near-sequential.
/// Never expose sequential integers.
/// </summary>
public static class Ids
{
    public static Guid New() => Guid.CreateVersion7();

    /// <summary>Creates a v7 id for a specific timestamp (deterministic ordering in tests and data seeding).</summary>
    public static Guid New(DateTimeOffset timestamp) => Guid.CreateVersion7(timestamp);
}
