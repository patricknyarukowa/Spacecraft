using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Projects;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Projects;

/// <summary>
/// Wall textures rectified from room photos (ADR-034). The input is always the stored, already re-encoded photo, never
/// new user bytes, so this adds no new upload surface. Textures are personal information like their photo: stored
/// under the photo's prefix, found through the ownership filters, served through signed URLs.
/// </summary>
public sealed partial class WallTextureService(
    AppDbContext db,
    IFileStorage storage,
    IImageProcessor images,
    IOptions<StorageSettings> storageSettings,
    TimeProvider time,
    ILogger<WallTextureService> logger)
{
    private readonly TimeSpan _readUrlLifetime = storageSettings.Value.ReadUrlLifetime;

    private static AppError PhotoNotFound => AppError.NotFound("photo_not_found", "The photo was not found.");

    private static AppError RoomNotFound => AppError.NotFound("room_not_found", "The room was not found.");

    private static AppError TextureNotFound => AppError.NotFound("wall_texture_not_found", "The wall texture was not found.");

    public async Task<Result<IReadOnlyList<WallTextureResponse>>> ListAsync(Guid roomId, CancellationToken cancellationToken)
    {
        if (!await db.Rooms.AnyAsync(r => r.Id == roomId, cancellationToken))
        {
            return RoomNotFound;
        }

        var textures = await db.WallTextures.AsNoTracking().Where(t => t.RoomId == roomId).OrderBy(t => t.WallId).ToListAsync(cancellationToken);
        var items = new List<WallTextureResponse>(textures.Count);
        foreach (var texture in textures)
        {
            items.Add(await ToResponseAsync(texture, cancellationToken));
        }

        return items;
    }

    /// <summary>Rectifies the marked wall from the photo. A wall's previous texture is replaced.</summary>
    public async Task<Result<WallTextureResponse>> CreateAsync(Guid photoId, CreateWallTextureRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var photo = await db.Photos.AsNoTracking().FirstOrDefaultAsync(p => p.Id == photoId, cancellationToken);
        if (photo is null)
        {
            return PhotoNotFound;
        }

        var room = await db.Rooms.AsNoTracking().FirstAsync(r => r.Id == photo.RoomId, cancellationToken);
        var geometry = room.Geometry();
        var wall = geometry.Walls.FirstOrDefault(w => string.Equals(w.Id, request.WallId, StringComparison.Ordinal));
        if (wall is null)
        {
            return AppError.Validation("wallId", "Choose a wall of this room.");
        }

        var (corners, error) = WallTextureCorners.Create(request.Corners?.Select(p => new PhotoPoint(p.X, p.Y)).ToList());
        if (corners is null)
        {
            return AppError.Validation("corners", error!);
        }

        var from = geometry.Corners.First(c => c.Id == wall.From);
        var to = geometry.Corners.First(c => c.Id == wall.To);
        var wallLength = Math.Sqrt(Math.Pow(to.X - from.X, 2) + Math.Pow(to.Y - from.Y, 2));
        var aspect = wallLength / geometry.CeilingHeightMm;

        Result<ProcessedImage> rectified;
        await using (var source = await storage.OpenReadAsync(photo.StorageKey, cancellationToken))
        {
            if (source is null)
            {
                LogSourceMissing(logger, photo.Id);
                return AppError.Conflict("photo_file_missing", "The photo's file is missing. Upload it again.");
            }

            rectified = await images.RectifyAsync(source.Content, corners, aspect, cancellationToken);
        }

        if (!rectified.IsSuccess)
        {
            return rectified.Error!;
        }

        var now = time.GetUtcNow();
        var texture = WallTexture.Create(WallTexture.NewId(now), photo, room.ProjectId, wall.Id, corners, rectified.Value.Width, rectified.Value.Height, now);
        try
        {
            await using (var stream = new MemoryStream(rectified.Value.Main, writable: false))
            {
                await storage.PutAsync(texture.StorageKey, stream, StorageContentTypes.FromKey(texture.StorageKey), cancellationToken);
            }

            var strategy = db.Database.CreateExecutionStrategy();
            await strategy.ExecuteAsync(async ct =>
            {
                await using var transaction = await db.Database.BeginTransactionAsync(ct);
                await AppLocks.AcquireAsync(db, AppLocks.WallTextures(room.Id), ct);
                var previous = await db.WallTextures.Where(t => t.RoomId == room.Id && t.WallId == wall.Id).ToListAsync(ct);
                foreach (var old in previous)
                {
                    db.StorageDeletions.Add(StorageDeletion.ForKey(old.StorageKey, "WallTextureReplaced", now));
                    db.WallTextures.Remove(old);
                }

                // Delete first: the unique (room, wall) index would refuse the insert in the same batch otherwise.
                await db.SaveChangesAsync(ct);
                db.WallTextures.Add(texture);
                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
            }, cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            db.ChangeTracker.Clear();
            await TryDeleteAsync(texture.StorageKey);
            throw;
        }

        LogTextureCreated(logger, photo.OwnerId, texture.Id, texture.Width, texture.Height);
        return await ToResponseAsync(texture, cancellationToken);
    }

    public async Task<Result> DeleteAsync(Guid id, CancellationToken cancellationToken)
    {
        var texture = await db.WallTextures.FirstOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (texture is null)
        {
            return TextureNotFound;
        }

        db.StorageDeletions.Add(StorageDeletion.ForKey(texture.StorageKey, "WallTextureDeleted", time.GetUtcNow()));
        db.WallTextures.Remove(texture);
        await db.SaveChangesAsync(cancellationToken);
        return Result.Success();
    }

    private async Task TryDeleteAsync(string key)
    {
        try
        {
            await storage.DeleteAsync(key, CancellationToken.None);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogCleanupFailed(logger, ex.GetType().Name);
        }
    }

    private async Task<WallTextureResponse> ToResponseAsync(WallTexture texture, CancellationToken cancellationToken) =>
        new(
            texture.Id,
            texture.RoomId,
            texture.PhotoId,
            texture.WallId,
            [.. texture.Corners().Select(p => new TexturePoint(p.X, p.Y))],
            texture.Width,
            texture.Height,
            texture.CreatedAt,
            await storage.GetReadUrlAsync(texture.StorageKey, _readUrlLifetime, cancellationToken),
            time.GetUtcNow() + _readUrlLifetime);

    [LoggerMessage(EventId = 4020, EventName = "WallTextureCreated", Level = LogLevel.Information,
        Message = "User {UserId} created wall texture {TextureId} ({Width}x{Height}).")]
    private static partial void LogTextureCreated(ILogger logger, Guid userId, Guid textureId, int width, int height);

    [LoggerMessage(EventId = 4021, EventName = "WallTextureSourceMissing", Level = LogLevel.Warning,
        Message = "The stored file of photo {PhotoId} is missing; no texture was made.")]
    private static partial void LogSourceMissing(ILogger logger, Guid photoId);

    [LoggerMessage(EventId = 4022, EventName = "WallTextureCleanupFailed", Level = LogLevel.Warning,
        Message = "Could not remove the file of an unsaved wall texture ({ExceptionType}); the orphan sweeper will.")]
    private static partial void LogCleanupFailed(ILogger logger, string exceptionType);
}
