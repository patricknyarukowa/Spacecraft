using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Maintenance;

/// <summary>A daily maintenance job (PLAN section 4.7). Runs without a user, so it opts out of the Owner filter explicitly.</summary>
public interface IMaintenanceJob
{
    string Name { get; }

    /// <summary>Does one pass and returns how many items it changed.</summary>
    Task<int> RunAsync(CancellationToken cancellationToken);
}

/// <summary>
/// Hard-deletes projects soft-deleted more than 30 days ago (the restore window), with their rooms and photos (database
/// cascade). Their files go to the deletion outbox in the same transaction, so erasure survives a storage outage.
/// </summary>
public sealed partial class SoftDeletePurgeJob(AppDbContext db, TimeProvider time, ILogger<SoftDeletePurgeJob> logger) : IMaintenanceJob
{
    public const int BatchSize = 50;

    public string Name => "soft-delete-purge";

    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var purged = 0;
        while (true)
        {
            var cutoff = time.GetUtcNow() - ProjectRules.RestoreWindow;
            db.ChangeTracker.Clear();
            var expired = await db.Projects.IgnoreQueryFilters([QueryFilterNames.Owner, QueryFilterNames.SoftDelete])
                .Where(p => p.DeletedAt != null && p.DeletedAt < cutoff)
                .OrderBy(p => p.DeletedAt)
                .Take(BatchSize)
                .ToListAsync(cancellationToken);
            if (expired.Count == 0)
            {
                break;
            }

            var now = time.GetUtcNow();
            foreach (var project in expired)
            {
                db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.ProjectPrefix(project.OwnerId, project.Id), "ProjectPurged", now));
                db.Projects.Remove(project);
            }

            await db.SaveChangesAsync(cancellationToken);
            purged += expired.Count;
            if (expired.Count < BatchSize)
            {
                break;
            }
        }

        if (purged > 0)
        {
            LogPurged(logger, purged);
        }

        return purged;
    }

    [LoggerMessage(EventId = 5001, EventName = "ProjectsPurged", Level = LogLevel.Information, Message = "Purged {Count} projects deleted more than 30 days ago.")]
    private static partial void LogPurged(ILogger logger, int count);
}

/// <summary>Removes refresh tokens that expired more than 30 days ago (PLAN section 4.7). Live and recent tokens stay for reuse detection.</summary>
public sealed partial class TokenCleanupJob(AppDbContext db, TimeProvider time, ILogger<TokenCleanupJob> logger) : IMaintenanceJob
{
    public static readonly TimeSpan Retention = TimeSpan.FromDays(30);

    public string Name => "token-cleanup";

    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var cutoff = time.GetUtcNow() - Retention;
        var deleted = await db.RefreshTokens.Where(t => t.ExpiresAt < cutoff).ExecuteDeleteAsync(cancellationToken);
        if (deleted > 0)
        {
            LogDeleted(logger, deleted);
        }

        return deleted;
    }

    [LoggerMessage(EventId = 5002, EventName = "RefreshTokensCleaned", Level = LogLevel.Information, Message = "Removed {Count} long-expired refresh tokens.")]
    private static partial void LogDeleted(ILogger logger, int count);
}

/// <summary>Clears IP addresses from audit entries older than 12 months (POPIA minimisation, PLAN section 4.7). The entries themselves stay.</summary>
public sealed partial class AuditRetentionJob(AppDbContext db, TimeProvider time, ILogger<AuditRetentionJob> logger) : IMaintenanceJob
{
    public static readonly TimeSpan IpRetention = TimeSpan.FromDays(365);

    public string Name => "audit-ip-retention";

    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var cutoff = time.GetUtcNow() - IpRetention;
        var cleared = await db.AuditLogs.Where(a => a.OccurredAt < cutoff && a.IpAddress != null)
            .ExecuteUpdateAsync(s => s.SetProperty(a => a.IpAddress, (string?)null), cancellationToken);
        if (cleared > 0)
        {
            LogCleared(logger, cleared);
        }

        return cleared;
    }

    [LoggerMessage(EventId = 5003, EventName = "AuditIpsCleared", Level = LogLevel.Information, Message = "Cleared IP addresses from {Count} audit entries older than 12 months.")]
    private static partial void LogCleared(ILogger logger, int count);
}

/// <summary>
/// Deletes stored files that no database row points to and that are older than 24 hours (PLAN section 4.7): left behind
/// when a request stored a file and then failed before its row was saved. The age guard keeps uploads in flight safe.
/// <para>
/// Every column that holds a storage key must be listed in <see cref="ReferencedAsync"/>; a test fails when a new key
/// column appears without being added here. A safety stop refuses to delete when an implausibly large share of files
/// look orphaned (for example a misconfigured connection pointing at an empty database).
/// </para>
/// </summary>
public sealed partial class OrphanBlobSweepJob(AppDbContext db, IFileStorage storage, TimeProvider time, ILogger<OrphanBlobSweepJob> logger) : IMaintenanceJob
{
    public static readonly TimeSpan MinimumAge = TimeSpan.FromHours(24);
    public static readonly IReadOnlyList<string> Prefixes = ["users/", "catalogue/", "templates/"];

    /// <summary>The sweep stops without deleting when more than this many files, or more than half of a large scan, look orphaned.</summary>
    public const int SafetyLimit = 1000;

    public const int MinimumScanForRatioCheck = 20;

    private const int LookupBatch = 500;

    public string Name => "orphan-blob-sweep";

    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var cutoff = time.GetUtcNow() - MinimumAge;
        var scanned = 0;
        var orphans = new List<string>();
        var batch = new List<string>(LookupBatch);
        foreach (var prefix in Prefixes)
        {
            await foreach (var item in storage.ListAsync(prefix, cancellationToken))
            {
                scanned++;
                if (item.LastModified >= cutoff)
                {
                    continue;
                }

                batch.Add(item.Key);
                if (batch.Count == LookupBatch)
                {
                    orphans.AddRange(await UnreferencedAsync(batch, cancellationToken));
                    batch.Clear();
                }
            }
        }

        if (batch.Count > 0)
        {
            orphans.AddRange(await UnreferencedAsync(batch, cancellationToken));
        }

        if (orphans.Count > SafetyLimit || (scanned >= MinimumScanForRatioCheck && orphans.Count * 2 > scanned))
        {
            LogSafetyStop(logger, orphans.Count, scanned);
            return 0;
        }

        foreach (var key in orphans)
        {
            await storage.DeleteAsync(key, cancellationToken);
        }

        if (orphans.Count > 0)
        {
            LogSwept(logger, orphans.Count, scanned);
        }

        return orphans.Count;
    }

    private async Task<IEnumerable<string>> UnreferencedAsync(List<string> keys, CancellationToken cancellationToken)
    {
        var referenced = await ReferencedAsync(keys, cancellationToken);
        return keys.Where(k => !referenced.Contains(k)).ToList();
    }

    /// <summary>Which of <paramref name="keys"/> a row still points to. Add every new storage-key column here.</summary>
    private async Task<HashSet<string>> ReferencedAsync(List<string> keys, CancellationToken cancellationToken)
    {
        // A job has no user, so the Owner filter would hide every row: opt out of all filters explicitly. Soft-deleted
        // projects' photos still count as referenced until the purge job removes them.
        var found = new HashSet<string>(StringComparer.Ordinal);
        found.UnionWith(await db.Photos.IgnoreQueryFilters().Where(p => keys.Contains(p.StorageKey)).Select(p => p.StorageKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.Photos.IgnoreQueryFilters().Where(p => keys.Contains(p.ThumbnailKey)).Select(p => p.ThumbnailKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.FloorPlans.IgnoreQueryFilters().Where(p => keys.Contains(p.StorageKey)).Select(p => p.StorageKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.FloorPlans.IgnoreQueryFilters().Where(p => keys.Contains(p.ThumbnailKey)).Select(p => p.ThumbnailKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.WallTextures.IgnoreQueryFilters().Where(t => keys.Contains(t.StorageKey)).Select(t => t.StorageKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.DesignThumbnails.IgnoreQueryFilters().Where(t => keys.Contains(t.StorageKey)).Select(t => t.StorageKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.HouseVersionThumbnails.IgnoreQueryFilters().Where(t => keys.Contains(t.StorageKey)).Select(t => t.StorageKey).ToListAsync(cancellationToken));
        found.UnionWith(await db.CatalogueItems.Where(i => i.ModelKey != null && keys.Contains(i.ModelKey)).Select(i => i.ModelKey!).ToListAsync(cancellationToken));
        found.UnionWith(await db.CatalogueItems.Where(i => i.ThumbnailKey != null && keys.Contains(i.ThumbnailKey)).Select(i => i.ThumbnailKey!).ToListAsync(cancellationToken));
        found.UnionWith(await db.RoomTemplates.Where(t => t.ThumbnailKey != null && keys.Contains(t.ThumbnailKey)).Select(t => t.ThumbnailKey!).ToListAsync(cancellationToken));
        return found;
    }

    /// <summary>The storage-key columns <see cref="ReferencedAsync"/> checks, as <c>Entity.Property</c> (for the guard test).</summary>
    public static readonly IReadOnlySet<string> CheckedColumns = new HashSet<string>(StringComparer.Ordinal)
    {
        "Photo.StorageKey", "Photo.ThumbnailKey", "FloorPlan.StorageKey", "FloorPlan.ThumbnailKey", "WallTexture.StorageKey", "DesignThumbnail.StorageKey", "HouseVersionThumbnail.StorageKey", "CatalogueItem.ModelKey", "CatalogueItem.ThumbnailKey", "RoomTemplate.ThumbnailKey",
    };

    [LoggerMessage(EventId = 5004, EventName = "OrphanBlobsSwept", Level = LogLevel.Information, Message = "Deleted {Count} orphaned files ({Scanned} scanned).")]
    private static partial void LogSwept(ILogger logger, int count, int scanned);

    [LoggerMessage(EventId = 5005, EventName = "OrphanSweepSafetyStop", Level = LogLevel.Error,
        Message = "Orphan sweep stopped without deleting: {Count} of {Scanned} files look orphaned. Check the database connection and key columns.")]
    private static partial void LogSafetyStop(ILogger logger, int count, int scanned);
}

/// <summary>
/// Photo jobs (PLAN section 15.4): checks and proposals left waiting past their expiry are expired, which clears what
/// they say about the inside of a home; finished jobs are deleted after <see cref="ReconstructionRules.FinishedRetention"/>.
/// </summary>
public sealed partial class ReconstructionCleanupJob(AppDbContext db, TimeProvider time, ILogger<ReconstructionCleanupJob> logger) : IMaintenanceJob
{
    private static readonly ReconstructionStatus[] Waiting = [.. ReconstructionRules.Waiting];

    private static readonly ReconstructionStatus[] Finished = [.. Enum.GetValues<ReconstructionStatus>().Where(ReconstructionRules.IsFinished)];

    public string Name => "reconstruction-cleanup";

    public async Task<int> RunAsync(CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var expired = 0;
        var due = await db.Reconstructions.IgnoreQueryFilters()
            .Where(r => Waiting.Contains(r.Status) && r.ExpiresAt < now)
            .ToListAsync(cancellationToken);
        foreach (var job in due)
        {
            job.Expire(now);
            try
            {
                await db.SaveChangesAsync(cancellationToken);
                expired++;
            }
            catch (DbUpdateConcurrencyException)
            {
                // Accepted, cancelled or deleted meanwhile.
                db.ChangeTracker.Clear();
            }
        }

        var cutoff = now - ReconstructionRules.FinishedRetention;
        var deleted = await db.Reconstructions.IgnoreQueryFilters()
            .Where(r => Finished.Contains(r.Status) && r.UpdatedAt < cutoff)
            .ExecuteDeleteAsync(cancellationToken);
        if (expired + deleted > 0)
        {
            LogCleaned(logger, expired, deleted);
        }

        return expired + deleted;
    }

    [LoggerMessage(EventId = 5020, EventName = "ReconstructionsCleaned", Level = LogLevel.Information,
        Message = "Expired {Expired} waiting photo jobs and deleted {Deleted} finished ones.")]
    private static partial void LogCleaned(ILogger logger, int expired, int deleted);
}
