using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Projects.PlanRecognition;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Floor-plan images to trace rooms from (PLAN 19.3, 19.4; ADR-138, ADR-139). A plan can show an address or names, so
/// it is handled like a room photo: uploading needs current photo consent (notice version 3 names plans), the image
/// goes through the same hardened pipeline (magic bytes, dimension ping, explicit coder, metadata stripped, WebP
/// re-encode, malware hook), files live under random keys in the owner's prefix and are served only through
/// short-lived signed URLs. PDFs are refused: they are not in the pipeline's allow-list. Plans are found through the
/// Owner and SoftDelete filters, so another user's plans, or a deleted project's, are 404.
/// </summary>
public sealed partial class FloorPlanService(
    AppDbContext db,
    ICurrentUser currentUser,
    IFileStorage storage,
    IImageProcessor images,
    IMalwareScanner scanner,
    PlanRecognitionGate recognitionGate,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<FloorPlanService> logger)
{
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError ProjectNotFound => AppError.NotFound("project_not_found", "The project was not found.");

    private static AppError PlanNotFound => AppError.NotFound("floor_plan_not_found", "The floor plan was not found.");

    private static AppError Stale => AppError.PreconditionFailed("stale_version", "This was changed somewhere else. Reload it and try again.");

    private static AppError PlanLimit =>
        AppError.Conflict("floor_plan_limit_reached", $"A project can have at most {FloorPlanRules.MaxPlansPerProject} floor plans. Delete one to add another.");

    private Guid UserId => currentUser.UserId ?? throw new InvalidOperationException("Floor-plan operations need a signed-in user.");

    public async Task<Result<IReadOnlyList<FloorPlanResponse>>> ListAsync(Guid projectId, CancellationToken cancellationToken)
    {
        if (!await db.Projects.AnyAsync(p => p.Id == projectId, cancellationToken))
        {
            return ProjectNotFound;
        }

        var rows = await Rows(db.FloorPlans.AsNoTracking().Where(p => p.ProjectId == projectId).OrderBy(p => p.UploadedAt).ThenBy(p => p.Id))
            .ToListAsync(cancellationToken);
        var items = new List<FloorPlanResponse>(rows.Count);
        foreach (var row in rows)
        {
            items.Add(await ToResponseAsync(row, cancellationToken));
        }

        return items;
    }

    public async Task<Result<FloorPlanResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await Rows(db.FloorPlans.AsNoTracking().Where(p => p.Id == id)).FirstOrDefaultAsync(cancellationToken);
        return row is null ? PlanNotFound : await ToResponseAsync(row, cancellationToken);
    }

    public async Task<Result<FloorPlanResponse>> UploadAsync(Guid projectId, Stream content, string? fileName, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var userId = UserId;

        // Ownership first, so another user's project is 404 whatever their consent state.
        var project = await db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, cancellationToken);
        if (project is null)
        {
            return ProjectNotFound;
        }

        var consent = await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.PhotoConsentVersion).SingleOrDefaultAsync(cancellationToken);
        if (consent != PrivacyNotice.CurrentPhotoNoticeVersion)
        {
            LogUploadRejected(logger, userId, projectId, "photo_consent_required");
            return AppError.Forbidden("photo_consent_required", "Please read and accept the photo privacy notice before uploading.");
        }

        if (await db.FloorPlans.CountAsync(p => p.ProjectId == projectId, cancellationToken) >= FloorPlanRules.MaxPlansPerProject)
        {
            return PlanLimit;
        }

        var processed = await images.ProcessAsync(content, ImageProfile.Plan, cancellationToken);
        if (!processed.IsSuccess)
        {
            LogUploadRejected(logger, userId, projectId, processed.Error!.Code);
            return processed.Error;
        }

        var image = processed.Value;
        await using (var scanStream = new MemoryStream(image.Main, writable: false))
        {
            if (await scanner.ScanAsync(scanStream, cancellationToken) != MalwareScanVerdict.Clean)
            {
                LogUploadRejected(logger, userId, projectId, UploadErrors.Infected);
                return new AppError(ErrorKind.Validation, UploadErrors.Infected, "The file was rejected by the malware scanner.")
                {
                    FieldErrors = new Dictionary<string, string[]> { ["file"] = ["The file was rejected by the malware scanner."] },
                };
            }
        }

        var now = time.GetUtcNow();
        var plan = FloorPlan.Create(FloorPlan.NewId(now), project, fileName, image.Main.Length, image.Width, image.Height, image.MainSha256, now);
        try
        {
            await PutAsync(plan.StorageKey, image.Main, cancellationToken);
            await PutAsync(plan.ThumbnailKey, image.Thumbnail ?? throw new InvalidOperationException("The plan profile produces a thumbnail."), cancellationToken);

            var strategy = db.Database.CreateExecutionStrategy();
            var limited = await strategy.ExecuteAsync(async ct =>
            {
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await AppLocks.AcquireAsync(db, AppLocks.FloorPlans(projectId), ct);
                if (await db.FloorPlans.CountAsync(p => p.ProjectId == projectId, ct) >= FloorPlanRules.MaxPlansPerProject)
                {
                    return true;
                }

                db.FloorPlans.Add(plan);
                await db.SaveChangesAsync(ct);
                await db.Projects.Where(p => p.Id == projectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), ct);
                await transaction.CommitAsync(ct);
                return false;
            }, cancellationToken);

            if (limited)
            {
                await storage.DeletePrefixAsync(plan.StoragePrefix, cancellationToken);
                return PlanLimit;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Best effort: do not leave files behind for a plan that was never saved; the orphan sweeper is the backstop.
            await TryDeletePrefixAsync(plan.StoragePrefix);
            throw;
        }

        LogPlanUploaded(logger, userId, plan.Id, image.DetectedFormat, image.Main.Length, image.Width, image.Height);
        return await GetAsync(plan.Id, cancellationToken);
    }

    /// <summary>Saves the scale, turn, floor level and draft. <c>If-Match</c> is required, as for room geometry.</summary>
    public async Task<Result<FloorPlanResponse>> UpdateAsync(Guid id, UpdateFloorPlanRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var plan = await db.FloorPlans.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (plan is null)
        {
            return PlanNotFound;
        }

        if (ifMatch is null)
        {
            return AppError.PreconditionRequired();
        }

        if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(plan.RowVersion))
        {
            return Stale;
        }

        var errors = new Dictionary<string, string[]>();
        var scale = request.Scale is { } s ? new FloorPlanScale(s.AX, s.AY, s.BX, s.BY, s.LengthMm) : null;
        if (scale?.Problem(plan.Width, plan.Height) is { } scaleProblem)
        {
            errors["scale"] = [scaleProblem];
        }

        var draftProblems = request.Draft.Problems(plan.Width, plan.Height);
        if (draftProblems.Count > 0)
        {
            errors["draft"] = [.. draftProblems];
        }

        if (errors.Count > 0)
        {
            return AppError.Validation(errors, "The floor plan could not be saved.");
        }

        db.Entry(plan).Property(p => p.RowVersion).OriginalValue = expected;
        var now = time.GetUtcNow();
        plan.Update(scale, request.Rotation, request.FloorLevel, FloorPlanDraft.Serialize(request.Draft), now);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale;
        }

        return await GetAsync(id, cancellationToken);
    }

    /// <summary>
    /// Finds rooms, doors and windows on the plan (PLAN 22.2, ADR-152 to ADR-154) and returns them as suggested draft
    /// rooms without saving anything. Needs the scale (409 without it). The stored image (our own WebP) is decoded by
    /// the hardened Magick.NET reader and read by <see cref="PlanRecognizer"/> on this server; only a few plans are read
    /// at once across all users (429 when none comes free in time). Logs counts and time, never the image.
    /// </summary>
    public async Task<Result<FindRoomsResponse>> FindRoomsAsync(Guid id, CancellationToken cancellationToken)
    {
        var plan = await db.FloorPlans.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (plan is null)
        {
            return PlanNotFound;
        }

        if (plan.Scale is not { } scale)
        {
            return AppError.Conflict("scale_required", "Set the plan's scale first: finding rooms needs to know how long things are.");
        }

        // Reading a plan is analysis, covered by the photo notice from version 4 (ADR-156); ownership is checked first.
        var consent = await db.Users.AsNoTracking().Where(u => u.Id == plan.OwnerId).Select(u => u.PhotoConsentVersion).SingleOrDefaultAsync(cancellationToken);
        if (consent != PrivacyNotice.CurrentPhotoNoticeVersion)
        {
            return AppError.Forbidden("photo_consent_required", "Please read and accept the photo privacy notice before finding rooms on a plan.");
        }

        if (!await recognitionGate.EnterAsync(cancellationToken))
        {
            LogRecognitionBusy(logger, UserId, id);
            return AppError.TooManyRequests("The server is busy reading other plans. Try again in a minute.");
        }

        try
        {
            var clock = System.Diagnostics.Stopwatch.StartNew();
            Result<AnalysisImage> decoded;
            await using (var source = await storage.OpenReadAsync(plan.StorageKey, cancellationToken))
            {
                if (source is null)
                {
                    return AppError.Conflict("floor_plan_file_missing", "The plan's image is missing. Upload it again.");
                }

                var longEdge = Math.Min(PlanRecognizer.WorkingEdge, Math.Max(plan.Width, plan.Height));
                decoded = await images.DecodeForAnalysisAsync(source.Content, longEdge, grey: true, cancellationToken);
            }

            if (!decoded.IsSuccess)
            {
                return decoded.Error!;
            }

            var image = decoded.Value!;
            var toImage = plan.Width / (double)image.Width;
            var mmPerPx = scale.MillimetresPerPixel;
            var reading = await Task.Run(() => PlanRecognizer.Read(image.Pixels, image.Width, image.Height, mmPerPx * toImage, cancellationToken), cancellationToken);
            var found = PlanSuggestions.Build(reading, toImage, plan.Width, plan.Height, mmPerPx);
            LogRoomsFound(logger, UserId, id, found.Rooms.Count, found.Doors, found.Windows, found.Passages, reading.Problem ?? "none", (long)clock.Elapsed.TotalMilliseconds);
            return new FindRoomsResponse(found.Rooms, found.Doors, found.Windows, found.Passages);
        }
        finally
        {
            recognitionGate.Release();
        }
    }

    /// <summary>
    /// Deletes the plan; its files go to the deletion outbox in the same transaction. Rooms traced from it stay, with
    /// their positions, and forget which plan they came from (ADR-139).
    /// </summary>
    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var plan = await db.FloorPlans.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (plan is null)
        {
            return PlanNotFound;
        }

        var strategy = db.Database.CreateExecutionStrategy();
        await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);

            // Every room of the project, including any hidden by a filter, so the foreign key can never block the delete.
            await db.Rooms.IgnoreQueryFilters()
                .Where(r => r.FloorPlanId == plan.Id && r.ProjectId == plan.ProjectId && r.OwnerId == plan.OwnerId)
                .ExecuteUpdateAsync(s => s.SetProperty(r => r.FloorPlanId, (Guid?)null), ct);
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(plan.StoragePrefix, "FloorPlanDeleted", time.GetUtcNow()));
            db.FloorPlans.Remove(plan);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }, cancellationToken);

        LogPlanDeleted(logger, plan.OwnerId, id);
        return Result.Success();
    }

    private sealed record PlanRow(FloorPlan Plan, int RoomCount);

    private IQueryable<PlanRow> Rows(IQueryable<FloorPlan> plans) =>
        plans.Select(p => new PlanRow(p, db.Rooms.Count(r => r.FloorPlanId == p.Id)));

    private async Task PutAsync(string key, byte[] bytes, CancellationToken cancellationToken)
    {
        await using var stream = new MemoryStream(bytes, writable: false);
        await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
    }

    private async Task TryDeletePrefixAsync(string prefix)
    {
        try
        {
            await storage.DeletePrefixAsync(prefix, CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogCleanupFailed(logger, ex.GetType().Name);
        }
    }

    private async Task<FloorPlanResponse> ToResponseAsync(PlanRow row, CancellationToken cancellationToken)
    {
        var plan = row.Plan;
        var scale = plan.Scale;
        return new FloorPlanResponse(
            plan.Id,
            plan.ProjectId,
            plan.OriginalFileName,
            plan.SizeBytes,
            plan.Width,
            plan.Height,
            scale is null ? null : new FloorPlanScaleDto(scale.AX, scale.AY, scale.BX, scale.BY, scale.LengthMm),
            scale?.MillimetresPerPixel,
            plan.Rotation,
            plan.FloorLevel,
            FloorPlanDraft.Parse(plan.DraftJson),
            row.RoomCount,
            plan.UploadedAt,
            plan.UpdatedAt,
            await storage.GetReadUrlAsync(plan.StorageKey, _readUrlLifetime, cancellationToken),
            await storage.GetReadUrlAsync(plan.ThumbnailKey, _readUrlLifetime, cancellationToken),
            time.GetUtcNow() + _readUrlLifetime,
            Convert.ToBase64String(plan.RowVersion));
    }

    [LoggerMessage(EventId = 4017, EventName = "FloorPlanUploaded", Level = LogLevel.Information,
        Message = "User {UserId} uploaded floor plan {PlanId} (sniffed {Format}, {Bytes} bytes stored, {Width}x{Height}).")]
    private static partial void LogPlanUploaded(ILogger logger, Guid userId, Guid planId, string format, int bytes, int width, int height);

    [LoggerMessage(EventId = 3005, EventName = "FloorPlanUploadRejected", Level = LogLevel.Warning,
        Message = "Floor-plan upload by {UserId} to project {ProjectId} rejected: {Reason}.")]
    private static partial void LogUploadRejected(ILogger logger, Guid userId, Guid projectId, string reason);

    [LoggerMessage(EventId = 4018, EventName = "FloorPlanDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted floor plan {PlanId}.")]
    private static partial void LogPlanDeleted(ILogger logger, Guid userId, Guid planId);

    [LoggerMessage(EventId = 4020, EventName = "FloorPlanRoomsFound", Level = LogLevel.Information,
        Message = "User {UserId} found rooms on floor plan {PlanId}: {Rooms} rooms, {Doors} doors, {Windows} windows, {Passages} passages ({Problem}; {Ms} ms).")]
    private static partial void LogRoomsFound(ILogger logger, Guid userId, Guid planId, int rooms, int doors, int windows, int passages, string problem, long ms);

    [LoggerMessage(EventId = 3006, EventName = "FloorPlanRecognitionBusy", Level = LogLevel.Warning,
        Message = "Find rooms for user {UserId} on floor plan {PlanId} refused: every reading slot was busy.")]
    private static partial void LogRecognitionBusy(ILogger logger, Guid userId, Guid planId);

    [LoggerMessage(EventId = 4019, EventName = "FloorPlanCleanupFailed", Level = LogLevel.Warning,
        Message = "Could not remove the files of an unsaved floor plan ({ExceptionType}); the orphan sweeper will.")]
    private static partial void LogCleanupFailed(ILogger logger, string exceptionType);
}
