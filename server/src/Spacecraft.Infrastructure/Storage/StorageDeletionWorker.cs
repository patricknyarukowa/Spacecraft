using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Storage;

/// <summary>
/// Drains the storage-deletion outbox (ADR-021). Each batch runs under a SQL Server application lock, so with several
/// API instances only one deletes at a time. Blob deletes are idempotent, so a batch that fails to commit is simply
/// retried; failures back off exponentially per entry.
/// </summary>
public sealed partial class StorageDeletionProcessor(AppDbContext db, IFileStorage storage, TimeProvider time, ILogger<StorageDeletionProcessor> logger)
{
    public const int BatchSize = 50;
    public const string LockResource = "spacecraft:storage-deletion";

    /// <summary>Processes one batch and returns how many entries were completed, or -1 when another instance holds the lock.</summary>
    public async Task<int> ProcessBatchAsync(CancellationToken cancellationToken)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear();
            await using var transaction = await db.Database.BeginTransactionAsync(ct);

            // Fixed SQL with no user input; the lock is released when the transaction ends.
            var lockResult = (await db.Database
                .SqlQuery<int>($"DECLARE @r int; EXEC @r = sp_getapplock @Resource = {LockResource}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 0; SELECT @r AS [Value]")
                .ToListAsync(ct)).Single();
            if (lockResult < 0)
            {
                return -1;
            }

            var now = time.GetUtcNow();
            var due = await db.StorageDeletions
                .Where(d => d.NextAttemptAt <= now)
                .OrderBy(d => d.NextAttemptAt)
                .Take(BatchSize)
                .ToListAsync(ct);

            var completed = 0;
            foreach (var entry in due)
            {
                try
                {
                    if (entry.IsPrefix)
                    {
                        await storage.DeletePrefixAsync(entry.Key, ct);
                    }
                    else
                    {
                        await storage.DeleteAsync(entry.Key, ct);
                    }

                    db.StorageDeletions.Remove(entry);
                    completed++;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    entry.RecordFailure(ex.GetType().Name + ": " + ex.Message, time.GetUtcNow());
                    LogDeletionFailed(logger, entry.Id, entry.Attempts, ex.GetType().Name);
                }
            }

            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            if (completed > 0)
            {
                LogBatchCompleted(logger, completed);
            }

            return completed;
        }, cancellationToken);
    }

    [LoggerMessage(EventId = 3020, EventName = "StorageDeletionFailed", Level = LogLevel.Warning,
        Message = "Storage deletion {EntryId} failed (attempt {Attempts}): {ExceptionType}.")]
    private static partial void LogDeletionFailed(ILogger logger, Guid entryId, int attempts, string exceptionType);

    [LoggerMessage(EventId = 3021, EventName = "StorageDeletionBatch", Level = LogLevel.Information, Message = "Deleted {Count} stored objects.")]
    private static partial void LogBatchCompleted(ILogger logger, int count);
}

public sealed partial class StorageDeletionWorker(IServiceScopeFactory scopes, IOptions<StorageSettings> settings, ILogger<StorageDeletionWorker> logger)
    : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var interval = settings.Value.DeletionWorkerIntervalSeconds;
        if (interval <= 0)
        {
            return;
        }

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(interval));
        do
        {
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var processor = scope.ServiceProvider.GetRequiredService<StorageDeletionProcessor>();
                while (await processor.ProcessBatchAsync(stoppingToken) == StorageDeletionProcessor.BatchSize)
                {
                    // A full batch: there may be more due, so keep going.
                }
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                LogWorkerFailed(logger, ex.GetType().Name);
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    [LoggerMessage(EventId = 3022, EventName = "StorageDeletionWorkerFailed", Level = LogLevel.Error, Message = "The storage deletion worker failed: {ExceptionType}.")]
    private static partial void LogWorkerFailed(ILogger logger, string exceptionType);
}
