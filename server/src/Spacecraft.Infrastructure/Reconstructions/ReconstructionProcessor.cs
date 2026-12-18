using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Reconstructions;

/// <summary>
/// Runs one stage of one job (PLAN section 15.4). A job is claimed with a single atomic UPDATE that skips rows other
/// instances have locked (<c>READPAST</c>), so two workers never take the same job; the claim carries a lease that
/// progress reports extend. A job whose lease ran out (its instance died) is claimed again once, then failed.
/// Every save checks the row version, so a job cancelled while it runs stays cancelled and its results are dropped.
/// There is no signed-in user here: reads ignore the ownership filters and match the job's own room and owner instead.
/// </summary>
public sealed partial class ReconstructionProcessor(
    AppDbContext db,
    IRoomVision vision,
    IFileStorage storage,
    IOptions<ReconstructionSettings> settings,
    TimeProvider time,
    ILogger<ReconstructionProcessor> logger)
{
    private readonly ReconstructionSettings _settings = settings.Value;

    private sealed record ClaimedJob(Guid Id, string Status);

    /// <summary>Claims and runs the next stage waiting; false when there was nothing to do.</summary>
    public async Task<bool> RunNextAsync(CancellationToken cancellationToken)
    {
        await FailAbandonedAsync(cancellationToken);
        var claimed = await ClaimAsync(cancellationToken);
        if (claimed is null)
        {
            return false;
        }

        db.ChangeTracker.Clear();
        var job = await db.Reconstructions.IgnoreQueryFilters().FirstOrDefaultAsync(r => r.Id == claimed.Id, cancellationToken);
        if (job is null)
        {
            return true;
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromMinutes(_settings.JobDeadlineMinutes));
        var started = time.GetTimestamp();
        try
        {
            if (job.Status == ReconstructionStatus.Checking)
            {
                await CheckAsync(job, deadline.Token);
            }
            else if (job.Status == ReconstructionStatus.Building)
            {
                await BuildAsync(job, deadline.Token);
            }

            var elapsedMs = (long)time.GetElapsedTime(started).TotalMilliseconds;
            LogStageFinished(logger, job.Id, claimed.Status, job.Status, elapsedMs);
        }
        catch (DbUpdateConcurrencyException)
        {
            // Cancelled, replaced or deleted with its room while we worked: nothing to save.
            LogStageAbandoned(logger, job.Id, claimed.Status);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            await TryFailAsync(job.Id, "timeout", CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogStageFailed(logger, job.Id, claimed.Status, ex.GetType().Name);
            await TryFailAsync(job.Id, "internal_error", CancellationToken.None);
        }

        return true;
    }

    private async Task CheckAsync(Reconstruction job, CancellationToken cancellationToken)
    {
        var input = ReconstructionDocuments.Read<PhotoJobInput>(job.InputJson);
        var photos = await PhotosAsync(job, input, cancellationToken);
        var measured = new List<(PhotoAssignment, PhotoQuality?)>(input.Photos.Count);
        for (var i = 0; i < input.Photos.Count; i++)
        {
            await ReportAsync(job, "checking", i, input.Photos.Count, cancellationToken);
            var assignment = input.Photos[i];
            measured.Add((assignment, await AnalyseAsync(photos.GetValueOrDefault(assignment.PhotoId), vision.MeasureAsync, cancellationToken)));
        }

        var result = PhotoCheckRules.Check(input.Geometry, measured);
        job.CompleteCheck(result.Verdict, ReconstructionDocuments.Serialize(result), time.GetUtcNow());
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task BuildAsync(Reconstruction job, CancellationToken cancellationToken)
    {
        var input = ReconstructionDocuments.Read<PhotoJobInput>(job.InputJson);
        var photos = await PhotosAsync(job, input, cancellationToken);
        var analysed = new List<AnalysedPhoto>(input.Photos.Count);
        for (var i = 0; i < input.Photos.Count; i++)
        {
            await ReportAsync(job, "detecting", i, input.Photos.Count, cancellationToken);
            var assignment = input.Photos[i];
            if (!photos.TryGetValue(assignment.PhotoId, out var photo))
            {
                continue;
            }

            var detections = await AnalyseAsync(photo, vision.DetectAsync, cancellationToken);
            if (detections is not null)
            {
                analysed.Add(new AnalysedPhoto(assignment, photo.Width, photo.Height, detections));
            }
        }

        await ReportAsync(job, "matching", input.Photos.Count, input.Photos.Count, cancellationToken);
        // Construction items (columns, fireplaces, forms; ADR-131) are parts of the building, not furniture to match;
        // outdoor items (ADR-151) aren't found in a room's photos.
        var catalogue = await db.CatalogueItems.AsNoTracking()
            .Where(c => c.IsActive && c.Category != CatalogueCategory.Construction && c.Category != CatalogueCategory.Outdoor)
            .OrderBy(c => c.Name)
            .Select(c => new CatalogueCandidate(c.Id, c.Name, c.WidthMm, c.DepthMm, c.HeightMm, c.ElevationMm))
            .ToListAsync(cancellationToken);
        // The "Box" stands in for anything without a model; it is never matched to a label itself.
        var box = catalogue.Find(c => c.Id == CatalogueRules.BoxItemId);
        catalogue.RemoveAll(c => c.Id == CatalogueRules.BoxItemId);
        var proposal = FurniturePlacement.Propose(input.Geometry, analysed, catalogue, box);
        job.CompleteBuild(ReconstructionDocuments.Serialize(proposal), time.GetUtcNow());
        await db.SaveChangesAsync(cancellationToken);
    }

    private sealed record PhotoFile(string StorageKey, int Width, int Height);

    /// <summary>The job's photos that still exist (a photo deleted since is treated as unreadable).</summary>
    private async Task<Dictionary<Guid, PhotoFile>> PhotosAsync(Reconstruction job, PhotoJobInput input, CancellationToken cancellationToken)
    {
        var ids = input.Photos.Select(p => p.PhotoId).ToList();
        return await db.Photos.IgnoreQueryFilters().AsNoTracking()
            .Where(p => ids.Contains(p.Id) && p.RoomId == job.RoomId && p.OwnerId == job.OwnerId)
            .ToDictionaryAsync(p => p.Id, p => new PhotoFile(p.StorageKey, p.Width, p.Height), cancellationToken);
    }

    /// <summary>Runs one analysis on a stored photo with its own time limit; null when the photo can't be read.</summary>
    private async Task<T?> AnalyseAsync<T>(PhotoFile? photo, Func<Stream, CancellationToken, Task<T>> analyse, CancellationToken cancellationToken)
        where T : class
    {
        if (photo is null)
        {
            return null;
        }

        using var limit = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        limit.CancelAfter(TimeSpan.FromSeconds(_settings.PhotoTimeoutSeconds));
        try
        {
            await using var file = await storage.OpenReadAsync(photo.StorageKey, limit.Token);
            return file is null ? null : await analyse(file.Content, limit.Token);
        }
        catch (InvalidDataException)
        {
            return null;
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            // This photo took too long; carry on with the others.
            return null;
        }
    }

    private async Task ReportAsync(Reconstruction job, string step, int done, int total, CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        job.ReportProgress(step, done, total, now.AddSeconds(_settings.LeaseSeconds), now);
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task<ClaimedJob?> ClaimAsync(CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var lease = now.AddSeconds(_settings.LeaseSeconds);
        var maxAttempts = ReconstructionRules.MaxAttempts;

        // Raw SQL because EF can't express the table hints. Every value is a parameter; the statuses are our own enum
        // names. UPDLOCK + READPAST: a row another worker is claiming is skipped, not waited for.
        var rows = await db.Database.SqlQuery<ClaimedJob>($"""
            WITH next AS (
                SELECT TOP (1) * FROM dbo.Reconstructions WITH (UPDLOCK, READPAST, ROWLOCK)
                WHERE Status IN ('Queued', 'BuildQueued')
                   OR (Status IN ('Checking', 'Building') AND LeaseUntil < {now} AND Attempts < {maxAttempts})
                ORDER BY CreatedAt)
            UPDATE next SET
                Status = CASE Status WHEN 'Queued' THEN 'Checking' WHEN 'BuildQueued' THEN 'Building' ELSE Status END,
                Attempts = CASE WHEN Status IN ('Queued', 'BuildQueued') THEN 1 ELSE Attempts + 1 END,
                LeaseUntil = {lease},
                UpdatedAt = {now}
            OUTPUT inserted.Id, inserted.Status
            """).ToListAsync(cancellationToken);
        return rows.FirstOrDefault();
    }

    /// <summary>Jobs whose last allowed claim also ran out of lease: their worker keeps dying, so stop retrying.</summary>
    private async Task FailAbandonedAsync(CancellationToken cancellationToken)
    {
        var now = time.GetUtcNow();
        var maxAttempts = ReconstructionRules.MaxAttempts;
        var failed = await db.Database.ExecuteSqlAsync($"""
            UPDATE dbo.Reconstructions SET
                Status = 'Failed', ErrorCode = 'worker_lost', Step = NULL, CheckJson = NULL, ProposalJson = NULL,
                ExpiresAt = NULL, LeaseUntil = NULL, Attempts = 0, UpdatedAt = {now}
            WHERE Status IN ('Checking', 'Building') AND LeaseUntil < {now} AND Attempts >= {maxAttempts}
            """, cancellationToken);
        if (failed > 0)
        {
            LogAbandoned(logger, failed);
        }
    }

    private async Task TryFailAsync(Guid id, string code, CancellationToken cancellationToken)
    {
        try
        {
            db.ChangeTracker.Clear();
            var job = await db.Reconstructions.IgnoreQueryFilters().FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
            if (job is { IsFinished: false })
            {
                job.Fail(code, time.GetUtcNow());
                await db.SaveChangesAsync(cancellationToken);
            }
        }
        catch (DbUpdateConcurrencyException)
        {
            // Changed again meanwhile (cancelled or deleted); leave it.
        }
    }

    [LoggerMessage(EventId = 9020, EventName = "ReconstructionStageFinished", Level = LogLevel.Information,
        Message = "Photo job {JobId} stage {Stage} finished as {Status} in {ElapsedMs} ms.")]
    private static partial void LogStageFinished(ILogger logger, Guid jobId, string stage, ReconstructionStatus status, long elapsedMs);

    [LoggerMessage(EventId = 9021, EventName = "ReconstructionStageAbandoned", Level = LogLevel.Information,
        Message = "Photo job {JobId} stage {Stage} was cancelled or removed while running.")]
    private static partial void LogStageAbandoned(ILogger logger, Guid jobId, string stage);

    [LoggerMessage(EventId = 9022, EventName = "ReconstructionStageFailed", Level = LogLevel.Error,
        Message = "Photo job {JobId} stage {Stage} failed: {ExceptionType}.")]
    private static partial void LogStageFailed(ILogger logger, Guid jobId, string stage, string exceptionType);

    [LoggerMessage(EventId = 9023, EventName = "ReconstructionAbandoned", Level = LogLevel.Warning,
        Message = "{Count} photo jobs failed after their worker was lost twice.")]
    private static partial void LogAbandoned(ILogger logger, int count);
}
