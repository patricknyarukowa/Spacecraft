using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Storage;

/// <summary>
/// Outbox entry for blob deletion (ADR-021). Written in the same transaction as the database delete,
/// so erasure is guaranteed even if storage is unavailable at that moment. Drained by a background
/// worker (Phase 4).
/// </summary>
public sealed class StorageDeletion
{
    private StorageDeletion() { }

    public Guid Id { get; private set; }

    public string Key { get; private set; } = string.Empty;

    public bool IsPrefix { get; private set; }

    public string Reason { get; private set; } = string.Empty;

    public int Attempts { get; private set; }

    public string? LastError { get; private set; }

    public DateTimeOffset EnqueuedAt { get; private set; }

    public DateTimeOffset NextAttemptAt { get; private set; }

    /// <summary>Everything stored for a user lives under this prefix (PLAN section 4.5).</summary>
    public static string UserPrefix(Guid userId) => $"users/{userId:D}/";

    public static StorageDeletion ForPrefix(string prefix, string reason, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(prefix);
        ArgumentException.ThrowIfNullOrWhiteSpace(reason);
        if (!prefix.EndsWith('/'))
        {
            throw new ArgumentException("A prefix must end with '/' so it cannot match a sibling key.", nameof(prefix));
        }

        return new StorageDeletion
        {
            Id = Ids.New(now),
            Key = prefix,
            IsPrefix = true,
            Reason = reason,
            EnqueuedAt = now,
            NextAttemptAt = now,
        };
    }
}
