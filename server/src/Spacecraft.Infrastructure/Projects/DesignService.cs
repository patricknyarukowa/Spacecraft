using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Application.Geometry;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Designs of a room (PLAN section 6): the current state and proposals, blank or duplicated, up to
/// <see cref="DesignRules.MaxDesignsPerRoom"/> per room. Reads go through the Owner and SoftDelete filters, so another
/// user's ids and designs of deleted projects are "not found". Saving a scene requires the version the planner loaded
/// (If-Match). Thumbnails are renders from the planner, re-encoded by the image pipeline and kept in their own table
/// so storing one never changes the design's version (ADR-095).
/// </summary>
public sealed partial class DesignService(
    AppDbContext db,
    CatalogueService catalogue,
    ProjectService projects,
    RoomReconstruction reconstruction,
    IFileStorage storage,
    IImageProcessor images,
    IMalwareScanner scanner,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<DesignService> logger)
{
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError DesignNotFound => AppError.NotFound("design_not_found", "The design was not found.");

    private static AppError Stale =>
        AppError.PreconditionFailed("stale_version", "This design was saved somewhere else since you opened it.");

    private static AppError StaleRoom =>
        AppError.PreconditionFailed("stale_version", "This room's shape was changed somewhere else since you opened it.");

    private static AppError DesignLimit =>
        AppError.Conflict("design_limit_reached", $"A room can have at most {DesignRules.MaxDesignsPerRoom} designs. Delete one to add another.");

    private static AppError HouseRoom => AppError.Conflict(
        "house_room",
        "This room is part of a house, whose versions cover every room. Add, copy, rename or delete versions from the house.");

    /// <summary>Rooms of a house have one design per house version (ADR-141), so their designs are managed there.</summary>
    private Task<bool> InHouseAsync(Guid roomId, CancellationToken cancellationToken) =>
        db.Rooms.Where(r => r.Id == roomId).AnyAsync(r => db.Projects.Any(p => p.Id == r.ProjectId && p.Type == ProjectType.House), cancellationToken);

    public async Task<Result<IReadOnlyList<DesignSummary>>> ListAsync(Guid roomId, CancellationToken cancellationToken)
    {
        if (!await db.Rooms.AnyAsync(r => r.Id == roomId, cancellationToken))
        {
            return RoomNotFound;
        }

        var rows = await db.Designs.AsNoTracking()
            .Where(d => d.RoomId == roomId)
            .OrderByDescending(d => d.IsCurrentState).ThenBy(d => d.CreatedAt)
            .Select(d => new { Design = d, Thumbnail = db.DesignThumbnails.Where(t => t.DesignId == d.Id).Select(t => t.StorageKey).FirstOrDefault() })
            .ToListAsync(cancellationToken);
        var existing = rows.Select(r => r.Design.Id).ToHashSet();
        var summaries = new List<DesignSummary>(rows.Count);
        foreach (var row in rows)
        {
            summaries.Add(await ToSummaryAsync(row.Design, row.Thumbnail, existing, cancellationToken));
        }

        return summaries;
    }

    /// <summary>A blank proposal in the room.</summary>
    public async Task<Result<DesignSummary>> CreateAsync(Guid roomId, CreateDesignRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var room = await db.Rooms.AsNoTracking().FirstOrDefaultAsync(r => r.Id == roomId, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        if (await InHouseAsync(roomId, cancellationToken))
        {
            return HouseRoom;
        }

        var design = Design.CreateProposal(room, request.Name, time.GetUtcNow());
        return await AddWithinLimitAsync(design, cancellationToken);
    }

    /// <summary>A proposal in the same room that starts as a copy of the design.</summary>
    public async Task<Result<DesignSummary>> DuplicateAsync(Guid id, DuplicateDesignRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var source = await db.Designs.AsNoTracking().FirstOrDefaultAsync(d => d.Id == id, cancellationToken);
        if (source is null)
        {
            return DesignNotFound;
        }

        if (await InHouseAsync(source.RoomId, cancellationToken))
        {
            return HouseRoom;
        }

        return await AddWithinLimitAsync(source.Duplicate(request.Name, time.GetUtcNow()), cancellationToken);
    }

    /// <summary>Renames the design. A sent If-Match must be current (412 otherwise); without one, the last rename wins.</summary>
    public async Task<Result<DesignSummary>> RenameAsync(Guid id, UpdateDesignRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var design = await db.Designs.FirstOrDefaultAsync(d => d.Id == id, cancellationToken);
        if (design is null)
        {
            return DesignNotFound;
        }

        if (await InHouseAsync(design.RoomId, cancellationToken))
        {
            return HouseRoom;
        }

        if (ifMatch is not null)
        {
            if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(design.RowVersion))
            {
                return Stale;
            }

            db.Entry(design).Property(d => d.RowVersion).OriginalValue = expected;
        }

        design.Rename(request.Name, time.GetUtcNow());
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale;
        }

        return await SummaryAsync(design.Id, cancellationToken);
    }

    /// <summary>Deletes a proposal and, through the deletion outbox, its files. The current state can't be deleted.</summary>
    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await db.Designs
            .Where(d => d.Id == id)
            .Select(d => new { Design = d, ProjectId = db.Rooms.Where(r => r.Id == d.RoomId).Select(r => r.ProjectId).First() })
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            return DesignNotFound;
        }

        var design = row.Design;
        if (await InHouseAsync(design.RoomId, cancellationToken))
        {
            return HouseRoom;
        }

        if (design.IsCurrentState)
        {
            return AppError.Conflict("current_state_design", "The current state of a room can't be deleted. Delete the room instead.");
        }

        var now = time.GetUtcNow();
        db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageKeys.DesignPrefix(design.OwnerId, row.ProjectId, design.RoomId, design.Id), "DesignDeleted", now));
        db.Designs.Remove(design);
        await db.SaveChangesAsync(cancellationToken);
        LogDesignDeleted(logger, design.OwnerId, design.Id);
        return Result.Success();
    }

    /// <summary>
    /// Stores a render of the design as its thumbnail, replacing the previous one (whose file goes to the deletion
    /// outbox). The image goes through the same pipeline as any upload: magic bytes, size and dimension limits, explicit
    /// decoder, re-encoded to WebP with metadata stripped, malware scan hook.
    /// </summary>
    public async Task<Result<DesignSummary>> SetThumbnailAsync(Guid id, Stream content, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var row = await db.Designs.AsNoTracking()
            .Where(d => d.Id == id)
            .Select(d => new { Design = d, ProjectId = db.Rooms.Where(r => r.Id == d.RoomId).Select(r => r.ProjectId).First() })
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            return DesignNotFound;
        }

        var design = row.Design;
        var processed = await images.ProcessAsync(content, ImageProfile.Thumbnail, cancellationToken);
        if (!processed.IsSuccess)
        {
            LogThumbnailRejected(logger, design.OwnerId, design.Id, processed.Error!.Code);
            return processed.Error;
        }

        var image = processed.Value;
        await using (var scanStream = new MemoryStream(image.Main, writable: false))
        {
            if (await scanner.ScanAsync(scanStream, cancellationToken) != MalwareScanVerdict.Clean)
            {
                LogThumbnailRejected(logger, design.OwnerId, design.Id, UploadErrors.Infected);
                return new AppError(ErrorKind.Validation, UploadErrors.Infected, "The file was rejected by the malware scanner.")
                {
                    FieldErrors = new Dictionary<string, string[]> { ["file"] = ["The file was rejected by the malware scanner."] },
                };
            }
        }

        var key = StorageKeys.DesignThumbnail(design.OwnerId, row.ProjectId, design.RoomId, design.Id, image.MainSha256);
        var now = time.GetUtcNow();
        await using (var stream = new MemoryStream(image.Main, writable: false))
        {
            await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
        }

        try
        {
            var strategy = db.Database.CreateExecutionStrategy();
            var stored = await strategy.ExecuteAsync(async ct =>
            {
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await AppLocks.AcquireAsync(db, AppLocks.DesignThumbnail(design.Id), ct);
                if (!await db.Designs.AnyAsync(d => d.Id == design.Id, ct))
                {
                    return false;
                }

                var thumbnail = await db.DesignThumbnails.FirstOrDefaultAsync(t => t.DesignId == design.Id, ct);
                if (thumbnail is null)
                {
                    db.DesignThumbnails.Add(DesignThumbnail.Create(design, key, image.Width, image.Height, now));
                }
                else
                {
                    // An identical render has the same key: keep the file, just note when it was rendered.
                    if (thumbnail.StorageKey != key)
                    {
                        db.StorageDeletions.Add(StorageDeletion.ForKey(thumbnail.StorageKey, "DesignThumbnailReplaced", now));
                    }

                    thumbnail.Replace(key, image.Width, image.Height, now);
                }

                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
                return true;
            }, cancellationToken);

            if (!stored)
            {
                await storage.DeleteAsync(key, cancellationToken);
                return DesignNotFound;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Leave the file: an identical render shares its key and may already be the stored thumbnail. If nothing
            // points to it, the orphan sweeper removes it after 24 hours.
            LogThumbnailCleanupDeferred(logger, design.Id, ex.GetType().Name);
            throw;
        }

        LogThumbnailStored(logger, design.OwnerId, design.Id, image.Main.Length, image.Width, image.Height);
        return await SummaryAsync(design.Id, cancellationToken);
    }

    public async Task<Result<DesignResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await db.Designs.AsNoTracking()
            .Where(d => d.Id == id)
            .Select(d => new { Design = d, ProjectId = db.Rooms.Where(r => r.Id == d.RoomId).Select(r => r.ProjectId).First() })
            .FirstOrDefaultAsync(cancellationToken);
        if (row is null)
        {
            return DesignNotFound;
        }

        var scene = row.Design.Scene();
        var placed = await catalogue.ByIdsAsync([.. scene.Items.Select(i => i.CatalogueItemId).Distinct()], cancellationToken);
        return ToResponse(row.Design, scene, placed, row.ProjectId);
    }

    /// <summary>
    /// Replaces the scene. The document is validated against the catalogue items it places (sizes within each
    /// item's scale range, variants it offers); where items sit is the planner's concern (PLAN section 5.3).
    /// </summary>
    public async Task<Result<DesignResponse>> UpdateSceneAsync(Guid id, SceneDocument scene, string? ifMatch, CancellationToken cancellationToken)
    {
        var design = await db.Designs.FirstOrDefaultAsync(d => d.Id == id, cancellationToken);
        if (design is null)
        {
            return DesignNotFound;
        }

        if (ifMatch is null)
        {
            return AppError.PreconditionRequired();
        }

        if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(design.RowVersion))
        {
            return Stale;
        }

        var bounds = await CatalogueBoundsAsync(scene, cancellationToken);
        var validated = SceneDocumentJson.Validate(scene, catalogueId => bounds.GetValueOrDefault(catalogueId));
        if (!validated.IsValid)
        {
            return AppError.Validation(new Dictionary<string, string[]> { ["scene"] = [.. validated.Errors] }, "The design is not valid.");
        }

        // The UPDATE checks this version too, so a save that lands between the read and this one fails.
        db.Entry(design).Property(d => d.RowVersion).OriginalValue = expected;
        var now = time.GetUtcNow();
        design.ReplaceScene(validated, now);
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale;
        }

        LogSceneSaved(logger, design.OwnerId, design.Id, validated.Scene!.Items.Count);
        return await GetAsync(id, cancellationToken);
    }

    /// <summary>
    /// Saves a new room shape together with this design's scene (ADR-121), so furniture moved for the new walls is never
    /// stored without the walls, or the other way round. Both versions must be current: the design's in
    /// <c>If-Match</c>, the room's in the body. The geometry goes through the reconstruction provider and removed walls
    /// lose their photo tags and textures, as for <c>PUT /rooms/{id}/geometry</c>.
    /// </summary>
    public async Task<Result<DesignRoomResponse>> UpdateRoomAsync(Guid id, UpdateDesignRoomRequest request, string? ifMatch, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var design = await db.Designs.FirstOrDefaultAsync(d => d.Id == id, cancellationToken);
        if (design is null)
        {
            return DesignNotFound;
        }

        if (ifMatch is null)
        {
            return AppError.PreconditionRequired();
        }

        if (!Versions.TryParse(ifMatch, out var designVersion) || !designVersion.AsSpan().SequenceEqual(design.RowVersion))
        {
            return Stale;
        }

        // Same owner filter: the design's room is always the caller's when the design is.
        var room = await db.Rooms.FirstOrDefaultAsync(r => r.Id == design.RoomId, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        if (!Versions.TryParse(request.RoomVersion, out var roomVersion) || !roomVersion.AsSpan().SequenceEqual(room.RowVersion))
        {
            return StaleRoom;
        }

        var reconstructed = await reconstruction.ReconstructAsync(new ManualReconstructionInput(request.Geometry), cancellationToken);
        if (!reconstructed.IsSuccess)
        {
            return reconstructed.Error!;
        }

        var bounds = await CatalogueBoundsAsync(request.Scene, cancellationToken);
        var scene = SceneDocumentJson.Validate(request.Scene, catalogueId => bounds.GetValueOrDefault(catalogueId));
        if (!scene.IsValid)
        {
            return AppError.Validation(new Dictionary<string, string[]> { ["scene"] = [.. scene.Errors] }, "The design is not valid.");
        }

        // Each UPDATE checks the version that was read, so a save that lands in between fails the whole transaction.
        db.Entry(design).Property(d => d.RowVersion).OriginalValue = designVersion;
        db.Entry(room).Property(r => r.RowVersion).OriginalValue = roomVersion;
        var now = time.GetUtcNow();
        var removedWalls = room.ReplaceGeometry(reconstructed.Value, now);
        design.ReplaceScene(scene, now);

        var strategy = db.Database.CreateExecutionStrategy();
        var saved = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            try
            {
                await db.SaveChangesAsync(ct);
            }
            catch (DbUpdateConcurrencyException)
            {
                return false;
            }

            await RoomWalls.ClearRemovedAsync(db, room.Id, removedWalls, now, ct);
            await db.Projects.Where(p => p.Id == room.ProjectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);

        if (!saved)
        {
            return Stale;
        }

        LogRoomChanged(logger, design.OwnerId, design.Id, room.Id, reconstructed.Value.Geometry!.Corners.Count, scene.Scene!.Items.Count);
        var roomResponse = await projects.GetRoomAsync(room.Id, cancellationToken);
        var designResponse = await GetAsync(design.Id, cancellationToken);
        return roomResponse.IsSuccess && designResponse.IsSuccess
            ? new DesignRoomResponse(roomResponse.Value, designResponse.Value)
            : DesignNotFound;
    }

    private Task<Dictionary<Guid, CatalogueBounds>> CatalogueBoundsAsync(SceneDocument? scene, CancellationToken cancellationToken) =>
        SceneCatalogue.BoundsAsync(db, scene, cancellationToken);

    /// <summary>Adds the design if its room is under the limit, counting under an application lock (ADR-072).</summary>
    private async Task<Result<DesignSummary>> AddWithinLimitAsync(Design design, CancellationToken cancellationToken)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        var added = await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.Designs(design.RoomId), ct);
            if (await db.Designs.CountAsync(d => d.RoomId == design.RoomId, ct) >= DesignRules.MaxDesignsPerRoom)
            {
                return false;
            }

            db.Designs.Add(design);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);
        if (!added)
        {
            db.Entry(design).State = EntityState.Detached;
            return DesignLimit;
        }

        LogDesignCreated(logger, design.OwnerId, design.Id, design.DuplicatedFromId is not null);
        return await SummaryAsync(design.Id, cancellationToken);
    }

    private async Task<DesignSummary> SummaryAsync(Guid id, CancellationToken cancellationToken)
    {
        var row = await db.Designs.AsNoTracking()
            .Where(d => d.Id == id)
            .Select(d => new
            {
                Design = d,
                Thumbnail = db.DesignThumbnails.Where(t => t.DesignId == d.Id).Select(t => t.StorageKey).FirstOrDefault(),
                SourceExists = d.DuplicatedFromId != null && db.Designs.Any(x => x.Id == d.DuplicatedFromId),
            })
            .FirstAsync(cancellationToken);
        var existing = row.SourceExists ? new HashSet<Guid> { row.Design.DuplicatedFromId!.Value } : [];
        return await ToSummaryAsync(row.Design, row.Thumbnail, existing, cancellationToken);
    }

    private async Task<DesignSummary> ToSummaryAsync(Design d, string? thumbnailKey, HashSet<Guid> existingIds, CancellationToken cancellationToken) => new(
        d.Id,
        d.RoomId,
        d.Name,
        d.IsCurrentState,
        d.Scene().Items.Count,
        d.DuplicatedFromId is { } source && existingIds.Contains(source) ? source : null,
        thumbnailKey is null ? null : await storage.GetReadUrlAsync(thumbnailKey, _readUrlLifetime, cancellationToken),
        d.CreatedAt,
        d.UpdatedAt,
        Convert.ToBase64String(d.RowVersion));

    private static DesignResponse ToResponse(Design d, SceneDocument scene, IReadOnlyList<CatalogueItemResponse> placed, Guid projectId) => new(
        d.Id,
        d.RoomId,
        projectId,
        d.Name,
        d.IsCurrentState,
        scene,
        placed,
        d.CreatedAt,
        d.UpdatedAt,
        Convert.ToBase64String(d.RowVersion));

    [LoggerMessage(EventId = 4030, EventName = "DesignSceneSaved", Level = LogLevel.Information,
        Message = "User {UserId} saved design {DesignId} ({Items} items).")]
    private static partial void LogSceneSaved(ILogger logger, Guid userId, Guid designId, int items);

    [LoggerMessage(EventId = 4031, EventName = "DesignCreated", Level = LogLevel.Information,
        Message = "User {UserId} created design {DesignId} (duplicate: {Duplicate}).")]
    private static partial void LogDesignCreated(ILogger logger, Guid userId, Guid designId, bool duplicate);

    [LoggerMessage(EventId = 4032, EventName = "DesignDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted design {DesignId}.")]
    private static partial void LogDesignDeleted(ILogger logger, Guid userId, Guid designId);

    [LoggerMessage(EventId = 4033, EventName = "DesignThumbnailStored", Level = LogLevel.Information,
        Message = "User {UserId} stored a thumbnail for design {DesignId} ({Bytes} bytes, {Width}x{Height}).")]
    private static partial void LogThumbnailStored(ILogger logger, Guid userId, Guid designId, int bytes, int width, int height);

    [LoggerMessage(EventId = 4035, EventName = "DesignRoomChanged", Level = LogLevel.Information,
        Message = "User {UserId} changed the shape of room {RoomId} from design {DesignId} ({Corners} corners, {Items} items).")]
    private static partial void LogRoomChanged(ILogger logger, Guid userId, Guid designId, Guid roomId, int corners, int items);

    [LoggerMessage(EventId = 3004, EventName = "DesignThumbnailRejected", Level = LogLevel.Warning,
        Message = "Thumbnail upload by {UserId} for design {DesignId} rejected: {Reason}.")]
    private static partial void LogThumbnailRejected(ILogger logger, Guid userId, Guid designId, string reason);

    [LoggerMessage(EventId = 4034, EventName = "DesignThumbnailCleanupDeferred", Level = LogLevel.Warning,
        Message = "Storing the thumbnail of design {DesignId} failed ({ExceptionType}); the orphan sweeper removes the file.")]
    private static partial void LogThumbnailCleanupDeferred(ILogger logger, Guid designId, string exceptionType);
}
