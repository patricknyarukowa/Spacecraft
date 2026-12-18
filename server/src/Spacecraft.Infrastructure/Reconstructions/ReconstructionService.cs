using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Geometry;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Projects;

namespace Spacecraft.Infrastructure.Reconstructions;

/// <summary>
/// Rooms from photos for the signed-in user (PLAN section 15.4). Rooms, photos and jobs are read through the Owner and
/// SoftDelete filters, so other users' ids are "not found". Starting a job counts the per-room, per-user and daily
/// limits under an application lock, so parallel requests can't overshoot them. Accepting applies the floor plan,
/// photo wall tags and furniture in one transaction.
/// </summary>
public sealed partial class ReconstructionService(
    AppDbContext db,
    IRoomVision vision,
    CatalogueService catalogue,
    RoomReconstruction reconstruction,
    TimeProvider time,
    ILogger<ReconstructionService> logger)
{
    private static readonly ReconstructionStatus[] RunningStatuses = [.. ReconstructionRules.Running];

    private static readonly ReconstructionStatus[] WaitingStatuses = [.. ReconstructionRules.Waiting];

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError JobNotFound => AppError.NotFound("reconstruction_not_found", "The photo job was not found.");

    private static AppError Unavailable =>
        AppError.Conflict("reconstruction_unavailable", "Creating rooms from photos isn't available right now.");

    private static AppError Expired =>
        AppError.Conflict("reconstruction_expired", "This photo job has expired. Start again with the room as it is now.");

    private static AppError ConsentRequired =>
        AppError.Forbidden("photo_consent_required", "Please read and accept the photo privacy notice before analysing photos.");

    private static AppError Changed =>
        AppError.Conflict("reconstruction_changed", "This photo job changed in the meantime. Reload it and try again.");

    private async Task<bool> HasPhotoConsentAsync(Guid userId, CancellationToken cancellationToken) =>
        await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.PhotoConsentVersion).SingleOrDefaultAsync(cancellationToken)
            == PrivacyNotice.CurrentPhotoNoticeVersion;

    public ReconstructionCapabilities Capabilities() => new(vision.IsAvailable, ReconstructionRules.MaxPhotos);

    public async Task<Result<ReconstructionResponse>> StartAsync(Guid roomId, StartReconstructionRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!vision.IsAvailable)
        {
            return Unavailable;
        }

        var room = await db.Rooms.AsNoTracking().FirstOrDefaultAsync(r => r.Id == roomId, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        // Analysing photos is covered by the photo notice from version 2 (ADR-116); ownership is checked first.
        if (!await HasPhotoConsentAsync(room.OwnerId, cancellationToken))
        {
            return ConsentRequired;
        }

        var current = room.Geometry();
        var ceiling = request.CeilingHeightMm ?? current.CeilingHeightMm;
        RoomGeometry? shape = request.Shape.Kind switch
        {
            ShapeKinds.Rectangle => RoomShapes.Rectangle(request.Shape.LengthMm!.Value, request.Shape.WidthMm!.Value, ceiling),
            ShapeKinds.Walls => RoomShapes.RightAngle([.. request.Shape.Walls!.Select(w => (w.Heading, w.LengthMm))], ceiling),
            _ => current with { CeilingHeightMm = ceiling },
        };
        if (shape is null)
        {
            return AppError.Validation("shape", "The walls don't meet up. Check that every corner is a right angle and the lengths add up.");
        }

        var target = RoomGeometryJson.Validate(shape);
        if (!target.IsValid)
        {
            return AppError.Validation(new Dictionary<string, string[]> { ["shape"] = [.. target.Errors] }, "The floor plan is not valid.");
        }

        var walls = target.Geometry!.Walls.Select(w => w.Id).ToHashSet(StringComparer.Ordinal);
        if (request.Photos.Any(p => !walls.Contains(p.WallId)))
        {
            return AppError.Validation("photos", "Choose a wall of the floor plan for every photo.");
        }

        var ids = request.Photos.Select(p => p.PhotoId).ToList();
        var found = await db.Photos.CountAsync(p => p.RoomId == roomId && ids.Contains(p.Id), cancellationToken);
        if (found != ids.Count)
        {
            return AppError.NotFound("photo_not_found", "A photo was not found in this room.");
        }

        var now = time.GetUtcNow();
        var input = new PhotoJobInput(
            ReconstructionDocuments.SchemaVersion,
            request.Shape.Kind,
            target.Geometry,
            [.. request.Photos.Select(p => new PhotoAssignment(p.PhotoId, p.WallId))],
            Convert.ToBase64String(room.RowVersion));
        var job = Reconstruction.Create(room, ReconstructionDocuments.Serialize(input), ids.Count, now);

        var strategy = db.Database.CreateExecutionStrategy();
        var error = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Reconstructions(room.OwnerId), ct);
            var dayAgo = now.AddDays(-1);
            var mine = await db.Reconstructions
                .Where(r => r.CreatedAt > dayAgo || RunningStatuses.Contains(r.Status) || (r.RoomId == roomId && WaitingStatuses.Contains(r.Status)))
                .ToListAsync(ct);
            if (mine.Any(r => r.RoomId == roomId && r.IsRunning))
            {
                return AppError.Conflict("reconstruction_running", "This room's photos are already being checked. Wait for the result or cancel it.");
            }

            if (mine.Count(r => r.IsRunning) >= ReconstructionRules.MaxRunningPerUser)
            {
                return AppError.Conflict(
                    "reconstruction_limit_reached",
                    $"You can have {ReconstructionRules.MaxRunningPerUser} rooms checked at a time. Wait for one to finish.");
            }

            if (mine.Count(r => r.CreatedAt > dayAgo) >= ReconstructionRules.MaxStartsPerDay)
            {
                return AppError.TooManyRequests($"You can create rooms from photos {ReconstructionRules.MaxStartsPerDay} times a day. Try again tomorrow.");
            }

            // A new job replaces the room's older checks and proposals still waiting for the user.
            foreach (var waiting in mine.Where(r => r.RoomId == roomId && ReconstructionRules.Waiting.Contains(r.Status)))
            {
                waiting.Cancel(now);
            }

            db.Reconstructions.Add(job);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return null;
        }, cancellationToken);

        if (error is not null)
        {
            db.Entry(job).State = EntityState.Detached;
            return error;
        }

        LogJobStarted(logger, room.OwnerId, job.Id, ids.Count, request.Shape.Kind);
        return await GetAsync(job.Id, cancellationToken);
    }

    /// <summary>The room's latest jobs, newest first (the room page shows the status of the first).</summary>
    public async Task<Result<IReadOnlyList<ReconstructionSummary>>> ListAsync(Guid roomId, CancellationToken cancellationToken)
    {
        if (!await db.Rooms.AnyAsync(r => r.Id == roomId, cancellationToken))
        {
            return RoomNotFound;
        }

        var jobs = await db.Reconstructions.AsNoTracking()
            .Where(r => r.RoomId == roomId)
            .OrderByDescending(r => r.CreatedAt)
            .Take(10)
            .Select(r => new ReconstructionSummary(r.Id, r.RoomId, r.Status, r.Step, r.ProgressDone, r.ProgressTotal, r.Verdict, r.ErrorCode, r.CreatedAt, r.UpdatedAt, r.ExpiresAt))
            .ToListAsync(cancellationToken);
        return jobs;
    }

    public async Task<Result<ReconstructionResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var job = await db.Reconstructions.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        return job is null ? JobNotFound : await ToResponseAsync(job, cancellationToken);
    }

    /// <summary>Build anyway, after a photo check with warnings.</summary>
    public async Task<Result<ReconstructionResponse>> BuildAsync(Guid id, CancellationToken cancellationToken)
    {
        var job = await db.Reconstructions.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (job is null)
        {
            return JobNotFound;
        }

        var now = time.GetUtcNow();
        if (job.ExpiresAt <= now)
        {
            return Expired; // the daily clean-up hasn't marked it yet
        }

        if (!await HasPhotoConsentAsync(job.OwnerId, cancellationToken))
        {
            return ConsentRequired; // withdrawn since the job started
        }

        if (!job.CanBuild)
        {
            return job.Verdict == CheckVerdict.NotEnough && job.Status == ReconstructionStatus.NeedsAttention
                ? AppError.Conflict("photos_not_enough", "None of these photos can be used. Add or retake photos first.")
                : AppError.Conflict("reconstruction_not_waiting", "This photo job isn't waiting to be built.");
        }

        job.RequestBuild(now);
        return await TrySaveAsync(cancellationToken) ? await ToResponseAsync(job, cancellationToken) : Changed;
    }

    /// <summary>Cancels a job; a finished job is returned as it is.</summary>
    public async Task<Result<ReconstructionResponse>> CancelAsync(Guid id, CancellationToken cancellationToken)
    {
        var job = await db.Reconstructions.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (job is null)
        {
            return JobNotFound;
        }

        if (job.Cancel(time.GetUtcNow()) && !await TrySaveAsync(cancellationToken))
        {
            return Changed;
        }

        return await ToResponseAsync(job, cancellationToken);
    }

    public async Task<Result<AcceptReconstructionResponse>> AcceptAsync(Guid id, AcceptReconstructionRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var job = await db.Reconstructions.FirstOrDefaultAsync(r => r.Id == id, cancellationToken);
        if (job is null)
        {
            return JobNotFound;
        }

        if (job.Status != ReconstructionStatus.Proposed || job.ProposalJson is null)
        {
            return AppError.Conflict("reconstruction_not_proposed", "There is no proposal to accept. It may have expired or been replaced.");
        }

        var now = time.GetUtcNow();
        if (job.ExpiresAt <= now)
        {
            return Expired;
        }

        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == job.RoomId, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        if (request.Target == AcceptTargets.NewDesign && await HouseRooms.IsInHouseAsync(db, room.Id, cancellationToken))
        {
            return HouseRooms.Refusal;
        }

        var input = ReconstructionDocuments.Read<PhotoJobInput>(job.InputJson);
        if (!string.Equals(Convert.ToBase64String(room.RowVersion), input.RoomVersion, StringComparison.Ordinal))
        {
            return AppError.PreconditionFailed("room_changed", "The room changed after these photos were checked. Start again with the room as it is now.");
        }

        var proposal = ReconstructionDocuments.Read<Proposal>(job.ProposalJson);
        var proposed = proposal.Items.ToDictionary(i => i.Id, StringComparer.Ordinal);
        if (request.Items.Any(i => !proposed.TryGetValue(i.Id, out var p) || (p.CatalogueItemId != i.CatalogueItemId && !p.Alternatives.Contains(i.CatalogueItemId))))
        {
            return AppError.Validation("items", "Keep only items from the proposal, each with one of its suggested models.");
        }

        var openings = proposal.Openings.ToDictionary(o => o.Id, StringComparer.Ordinal);
        if (request.OpeningIds.Any(o => !openings.ContainsKey(o)))
        {
            return AppError.Validation("openingIds", "Keep only doors and windows from the proposal.");
        }

        // The floor plan: the user's rectangle or walls, or their plan, with the kept doors and windows and the ceiling height.
        IReadOnlyList<string> removedWalls = [];
        if (input.ShapeKind != ShapeKinds.Current || request.OpeningIds.Count > 0 || input.Geometry.CeilingHeightMm != room.Geometry().CeilingHeightMm)
        {
            var added = request.OpeningIds.Select(o => openings[o]).Select(o => o.Type == "door"
                ? RoomShapes.Door(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm)
                : RoomShapes.Window(o.Id, o.WallId, o.OffsetMm, o.WidthMm, o.HeightMm, o.SillMm)).ToList();
            var geometry = await reconstruction.ReconstructAsync(new PhotoReconstructionInput(input.Geometry, added), cancellationToken);
            if (!geometry.IsSuccess)
            {
                return geometry.Error!;
            }

            removedWalls = room.ReplaceGeometry(geometry.Value, now);
        }

        // The furniture, each item placed for the model the user kept.
        var catalogueIds = request.Items.Select(i => i.CatalogueItemId).Distinct().ToList();
        var items = await db.CatalogueItems.AsNoTracking().Where(c => catalogueIds.Contains(c.Id)).ToListAsync(cancellationToken);
        var byId = items.ToDictionary(c => c.Id);
        var walls = WallFrame.All(input.Geometry);
        var sceneItems = new List<SceneItem>(request.Items.Count);
        foreach (var kept in request.Items)
        {
            if (!byId.TryGetValue(kept.CatalogueItemId, out var item))
            {
                return AppError.Validation("items", "A suggested model is no longer in the catalogue.");
            }

            var p = proposed[kept.Id];
            var (position, rotation, dimensions) = kept.CatalogueItemId == p.CatalogueItemId
                ? (p.Position, p.RotationDeg, p.DimensionsMm)
                : FurniturePlacement.Place(
                    walls[p.WallId],
                    p.AlongMm,
                    p.ExtraMm,
                    FurniturePlacement.AtHeight(p.Label, p.Box, new CatalogueCandidate(item.Id, item.Name, item.WidthMm, item.DepthMm, item.HeightMm, item.ElevationMm), input.Geometry.CeilingHeightMm));
            sceneItems.Add(new SceneItem(p.Id, item.Id, null, position, rotation, dimensions, false, p.IsBox ? FurniturePlacement.BoxLabel(p.Label) : null));
        }

        var bounds = items.ToDictionary(
            c => c.Id,
            c => new CatalogueBounds(c.WidthMm, c.DepthMm, c.HeightMm, c.MinScale, c.MaxScale, [.. c.Variants.Select(v => v.Name)]));

        // Created before the retrying strategy, so a retry re-adds the same design rather than a second one.
        var newDesign = request.Target == AcceptTargets.NewDesign ? Design.CreateProposal(room, ReconstructionLimits.FromPhotosDesignName, now) : null;
        Guid designId = Guid.Empty;
        var strategy = db.Database.CreateExecutionStrategy();
        AppError? error;
        try
        {
            error = await strategy.ExecuteAsync(async ct =>
            {
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await AppLocks.AcquireAsync(db, AppLocks.Designs(room.Id), ct);
                Design design;
                if (newDesign is not null)
                {
                    if (await db.Designs.CountAsync(d => d.RoomId == room.Id && d.Id != newDesign.Id, ct) >= DesignRules.MaxDesignsPerRoom)
                    {
                        return AppError.Conflict("design_limit_reached", $"A room can have at most {DesignRules.MaxDesignsPerRoom} designs. Delete one, or put the furniture in the current state.");
                    }

                    design = newDesign;
                    if (db.Entry(design).State == EntityState.Detached)
                    {
                        db.Designs.Add(design);
                    }
                }
                else
                {
                    design = await db.Designs.FirstAsync(d => d.RoomId == room.Id && d.IsCurrentState, ct);
                    if (request.Target == AcceptTargets.Current && design.Scene().Items.Count > 0)
                    {
                        return AppError.Conflict("design_not_empty", "The current state already has furniture. Replace it or put the furniture in a new design.");
                    }
                }

                var scene = SceneDocumentJson.Validate(design.Scene() with { Items = sceneItems }, c => bounds.GetValueOrDefault(c));
                if (!scene.IsValid)
                {
                    return AppError.Validation(new Dictionary<string, string[]> { ["items"] = [.. scene.Errors] }, "The furniture doesn't fit the design.");
                }

                design.ReplaceScene(scene, now);
                await db.SaveChangesAsync(ct);
                await RoomWalls.ClearRemovedAsync(db, room.Id, removedWalls, now, ct);
                foreach (var group in input.Photos.GroupBy(p => p.WallId, StringComparer.Ordinal))
                {
                    var photoIds = group.Select(p => p.PhotoId).ToList();
                    await db.Photos.Where(p => p.RoomId == room.Id && photoIds.Contains(p.Id))
                        .ExecuteUpdateAsync(s => s.SetProperty(p => p.WallTag, group.Key), ct);
                }

                if (job.Status == ReconstructionStatus.Proposed)
                {
                    job.Accept(now);
                }

                await db.SaveChangesAsync(ct);
                await db.Projects.Where(p => p.Id == room.ProjectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), ct);
                await transaction.CommitAsync(ct);
                designId = design.Id;
                return null;
            }, cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return AppError.PreconditionFailed("room_changed", "The room or this photo job changed in the meantime. Reload and try again.");
        }

        if (error is not null)
        {
            if (newDesign is not null)
            {
                db.Entry(newDesign).State = EntityState.Detached;
            }

            return error;
        }

        LogJobAccepted(logger, room.OwnerId, job.Id, sceneItems.Count, request.OpeningIds.Count, request.Target);
        return new AcceptReconstructionResponse(room.Id, designId);
    }

    private async Task<bool> TrySaveAsync(CancellationToken cancellationToken)
    {
        try
        {
            await db.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (DbUpdateConcurrencyException)
        {
            return false;
        }
    }

    private async Task<ReconstructionResponse> ToResponseAsync(Reconstruction job, CancellationToken cancellationToken)
    {
        var check = job.CheckJson is null ? null : ReconstructionDocuments.Read<CheckResult>(job.CheckJson);
        var proposal = job.ProposalJson is null ? null : ReconstructionDocuments.Read<Proposal>(job.ProposalJson);
        IReadOnlyList<CatalogueItemResponse> items = proposal is null
            ? []
            : await catalogue.ByIdsAsync([.. proposal.Items.SelectMany(i => i.Alternatives.Prepend(i.CatalogueItemId)).Distinct()], cancellationToken);
        return new ReconstructionResponse(
            job.Id,
            job.RoomId,
            job.Status,
            job.Step,
            job.ProgressDone,
            job.ProgressTotal,
            ReconstructionDocuments.Read<PhotoJobInput>(job.InputJson),
            check,
            proposal,
            items,
            job.ErrorCode,
            job.CanBuild,
            job.CreatedAt,
            job.UpdatedAt,
            job.ExpiresAt);
    }

    [LoggerMessage(EventId = 9010, EventName = "ReconstructionStarted", Level = LogLevel.Information,
        Message = "User {UserId} started photo job {JobId} with {Photos} photos ({Shape}).")]
    private static partial void LogJobStarted(ILogger logger, Guid userId, Guid jobId, int photos, string shape);

    [LoggerMessage(EventId = 9011, EventName = "ReconstructionAccepted", Level = LogLevel.Information,
        Message = "User {UserId} accepted photo job {JobId}: {Items} items, {Openings} openings, into {Target}.")]
    private static partial void LogJobAccepted(ILogger logger, Guid userId, Guid jobId, int items, int openings, string target);
}
