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
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Room photos (PLAN section 4.5). Uploads need current photo consent (ADR-037), go through the hardened image pipeline
/// (magic bytes, dimension ping, explicit coder, metadata stripped, WebP re-encode), are stored under random keys in
/// the owner's prefix and are only ever served through short-lived signed URLs. Like rooms, photos are found through
/// the Owner and SoftDelete filters, so other users' photos are 404.
/// </summary>
public sealed partial class PhotoService(
    AppDbContext db,
    ICurrentUser currentUser,
    IFileStorage storage,
    IImageProcessor images,
    IMalwareScanner scanner,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<PhotoService> logger)
{
    /// <summary>Signed photo URLs expire quickly: they grant access to the inside of someone's home (ADR-019).</summary>
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError PhotoNotFound => AppError.NotFound("photo_not_found", "The photo was not found.");

    private static AppError PhotoLimit =>
        AppError.Conflict("photo_limit_reached", $"A room can have at most {PhotoRules.MaxPhotosPerRoom} photos. Delete some to add more.");

    private Guid UserId => currentUser.UserId ?? throw new InvalidOperationException("Photo operations need a signed-in user.");

    public async Task<Result<IReadOnlyList<PhotoResponse>>> ListAsync(Guid roomId, CancellationToken cancellationToken)
    {
        if (!await db.Rooms.AnyAsync(r => r.Id == roomId, cancellationToken))
        {
            return RoomNotFound;
        }

        var photos = await db.Photos.AsNoTracking()
            .Where(p => p.RoomId == roomId)
            .OrderBy(p => p.UploadedAt).ThenBy(p => p.Id)
            .ToListAsync(cancellationToken);
        var items = new List<PhotoResponse>(photos.Count);
        foreach (var photo in photos)
        {
            items.Add(await ToResponseAsync(photo, cancellationToken));
        }

        return items;
    }

    public async Task<Result<PhotoResponse>> GetAsync(Guid id, CancellationToken cancellationToken)
    {
        var photo = await db.Photos.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        return photo is null ? PhotoNotFound : await ToResponseAsync(photo, cancellationToken);
    }

    public async Task<Result<PhotoResponse>> UploadAsync(Guid roomId, Stream content, string? fileName, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var userId = UserId;

        // Ownership first, so another user's room is 404 whatever their consent state.
        var room = await db.Rooms.AsNoTracking().FirstOrDefaultAsync(r => r.Id == roomId, cancellationToken);
        if (room is null)
        {
            return RoomNotFound;
        }

        var consent = await db.Users.AsNoTracking().Where(u => u.Id == userId).Select(u => u.PhotoConsentVersion).SingleOrDefaultAsync(cancellationToken);
        if (consent != PrivacyNotice.CurrentPhotoNoticeVersion)
        {
            LogUploadRejected(logger, userId, roomId, "photo_consent_required");
            return AppError.Forbidden("photo_consent_required", "Please read and accept the photo privacy notice before uploading.");
        }

        // Cheap early check before decoding anything; the authoritative check runs under the lock below.
        if (await db.Photos.CountAsync(p => p.RoomId == roomId, cancellationToken) >= PhotoRules.MaxPhotosPerRoom)
        {
            return PhotoLimit;
        }

        var processed = await images.ProcessAsync(content, ImageProfile.Photo, cancellationToken);
        if (!processed.IsSuccess)
        {
            LogUploadRejected(logger, userId, roomId, processed.Error!.Code);
            return processed.Error;
        }

        var image = processed.Value;
        await using (var scanStream = new MemoryStream(image.Main, writable: false))
        {
            if (await scanner.ScanAsync(scanStream, cancellationToken) != MalwareScanVerdict.Clean)
            {
                LogUploadRejected(logger, userId, roomId, UploadErrors.Infected);
                return new AppError(ErrorKind.Validation, UploadErrors.Infected, "The file was rejected by the malware scanner.")
                {
                    FieldErrors = new Dictionary<string, string[]> { ["file"] = ["The file was rejected by the malware scanner."] },
                };
            }
        }

        var now = time.GetUtcNow();
        var photo = Photo.Create(Photo.NewId(now), room, room.ProjectId, fileName, image.Main.Length, image.Width, image.Height, image.MainSha256, now);
        try
        {
            await PutAsync(photo.StorageKey, image.Main, cancellationToken);
            await PutAsync(photo.ThumbnailKey, image.Thumbnail ?? throw new InvalidOperationException("The photo profile produces a thumbnail."), cancellationToken);

            var strategy = db.Database.CreateExecutionStrategy();
            var limited = await strategy.ExecuteAsync(async ct =>
            {
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await AppLocks.AcquireAsync(db, AppLocks.Photos(roomId), ct);
                if (await db.Photos.CountAsync(p => p.RoomId == roomId, ct) >= PhotoRules.MaxPhotosPerRoom)
                {
                    return true;
                }

                db.Photos.Add(photo);
                await db.SaveChangesAsync(ct);
                await db.Projects.Where(p => p.Id == room.ProjectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.UpdatedAt, now), ct);
                await transaction.CommitAsync(ct);
                return false;
            }, cancellationToken);

            if (limited)
            {
                await storage.DeletePrefixAsync(photo.StoragePrefix, cancellationToken);
                return PhotoLimit;
            }
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Best effort: do not leave files behind for a photo that was never saved. If this fails too, the
            // orphan sweeper removes them after 24 hours.
            await TryDeletePrefixAsync(photo.StoragePrefix);
            throw;
        }

        LogPhotoUploaded(logger, userId, photo.Id, image.DetectedFormat, image.Main.Length, image.Width, image.Height);
        return await ToResponseAsync(photo, cancellationToken);
    }

    /// <summary>Tags the photo with a wall of its room's current geometry, or clears the tag.</summary>
    public async Task<Result<PhotoResponse>> UpdateAsync(Guid id, UpdatePhotoRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var photo = await db.Photos.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (photo is null)
        {
            return PhotoNotFound;
        }

        if (request.WallTag is not null)
        {
            var room = await db.Rooms.AsNoTracking().FirstAsync(r => r.Id == photo.RoomId, cancellationToken);
            if (!room.HasWall(request.WallTag))
            {
                return AppError.Validation("wallTag", "Choose a wall of this room.");
            }
        }

        photo.TagWall(request.WallTag);
        await db.SaveChangesAsync(cancellationToken);
        return await ToResponseAsync(photo, cancellationToken);
    }

    /// <summary>Deletes the photo; both files go to the deletion outbox in the same transaction.</summary>
    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var photo = await db.Photos.FirstOrDefaultAsync(p => p.Id == id, cancellationToken);
        if (photo is null)
        {
            return PhotoNotFound;
        }

        db.StorageDeletions.Add(StorageDeletion.ForPrefix(photo.StoragePrefix, "PhotoDeleted", time.GetUtcNow()));
        db.Photos.Remove(photo);
        await db.SaveChangesAsync(cancellationToken);
        LogPhotoDeleted(logger, photo.OwnerId, id);
        return Result.Success();
    }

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

    private async Task<PhotoResponse> ToResponseAsync(Photo photo, CancellationToken cancellationToken)
    {
        var expires = time.GetUtcNow() + _readUrlLifetime;
        return new PhotoResponse(
            photo.Id,
            photo.RoomId,
            photo.OriginalFileName,
            photo.ContentType,
            photo.SizeBytes,
            photo.Width,
            photo.Height,
            photo.WallTag,
            photo.UploadedAt,
            await storage.GetReadUrlAsync(photo.StorageKey, _readUrlLifetime, cancellationToken),
            await storage.GetReadUrlAsync(photo.ThumbnailKey, _readUrlLifetime, cancellationToken),
            expires);
    }

    [LoggerMessage(EventId = 4010, EventName = "PhotoUploaded", Level = LogLevel.Information,
        Message = "User {UserId} uploaded photo {PhotoId} (sniffed {Format}, {Bytes} bytes stored, {Width}x{Height}).")]
    private static partial void LogPhotoUploaded(ILogger logger, Guid userId, Guid photoId, string format, int bytes, int width, int height);

    [LoggerMessage(EventId = 3003, EventName = "UploadRejected", Level = LogLevel.Warning,
        Message = "Photo upload by {UserId} to room {RoomId} rejected: {Reason}.")]
    private static partial void LogUploadRejected(ILogger logger, Guid userId, Guid roomId, string reason);

    [LoggerMessage(EventId = 4011, EventName = "PhotoDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted photo {PhotoId}.")]
    private static partial void LogPhotoDeleted(ILogger logger, Guid userId, Guid photoId);

    [LoggerMessage(EventId = 4012, EventName = "PhotoCleanupFailed", Level = LogLevel.Warning,
        Message = "Could not remove the files of an unsaved photo ({ExceptionType}); the orphan sweeper will.")]
    private static partial void LogCleanupFailed(ILogger logger, string exceptionType);
}
