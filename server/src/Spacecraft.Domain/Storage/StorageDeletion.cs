using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Storage;

/// <summary>
/// Outbox entry for blob deletion (ADR-021). Written in the same transaction as the database delete,
/// so erasure is guaranteed even if storage is unavailable at that moment. Drained by a background
/// worker with exponential backoff.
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

    public const int LastErrorMaxLength = 1000;

    /// <summary>Retries back off exponentially from one minute up to this cap.</summary>
    public static readonly TimeSpan MaxBackoff = TimeSpan.FromHours(6);

    public static StorageDeletion ForKey(string key, string reason, DateTimeOffset now)
    {
        if (!StorageKeys.IsValid(key))
        {
            throw new ArgumentException("Not a valid storage key.", nameof(key));
        }

        ArgumentException.ThrowIfNullOrWhiteSpace(reason);
        return new StorageDeletion { Id = Ids.New(now), Key = key, IsPrefix = false, Reason = reason, EnqueuedAt = now, NextAttemptAt = now };
    }

    /// <summary>Records a failed attempt and schedules the next one (1, 2, 4 ... minutes, capped at 6 hours).</summary>
    public void RecordFailure(string error, DateTimeOffset now)
    {
        Attempts++;
        LastError = error is { Length: > LastErrorMaxLength } ? error[..LastErrorMaxLength] : error;
        var minutes = Math.Min(Math.Pow(2, Math.Min(Attempts - 1, 20)), MaxBackoff.TotalMinutes);
        NextAttemptAt = now + TimeSpan.FromMinutes(minutes);
    }

    public static StorageDeletion ForPrefix(string prefix, string reason, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(prefix);
        ArgumentException.ThrowIfNullOrWhiteSpace(reason);
        if (!StorageKeys.IsValidPrefix(prefix))
        {
            throw new ArgumentException("A prefix must be a valid key path ending with '/' so it cannot match a sibling key.", nameof(prefix));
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
