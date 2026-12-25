using Spacecraft.Domain.Common;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Projects;

public static class PhotoRules
{
    /// <summary>Enough to cover every wall several times; bounded so one room cannot hold unbounded personal data.</summary>
    public const int MaxPhotosPerRoom = 60;

    public const int WallTagMaxLength = 16;

    /// <summary>Stored output is always WebP: every upload is re-encoded (ADR-010).</summary>
    public const string StoredContentType = "image/webp";
}

/// <summary>
/// A room photo (personal information under POPIA: it shows the inside of a home). Files live under random keys inside
/// the owner's storage prefix and are only served through short-lived signed URLs. The original filename is kept for
/// display only, after sanitising.
/// </summary>
public sealed class Photo : IOwned
{
    private Photo() { }

    public Guid Id { get; private set; }

    public Guid RoomId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string StorageKey { get; private set; } = string.Empty;

    public string ThumbnailKey { get; private set; } = string.Empty;

    public string OriginalFileName { get; private set; } = string.Empty;

    public string ContentType { get; private set; } = PhotoRules.StoredContentType;

    public long SizeBytes { get; private set; }

    public int Width { get; private set; }

    public int Height { get; private set; }

    /// <summary>The geometry wall id the photo shows, or null when untagged.</summary>
    public string? WallTag { get; private set; }

    /// <summary>SHA-256 of the stored main image (hex), for integrity checks and duplicate hints.</summary>
    public string Sha256 { get; private set; } = string.Empty;

    public DateTimeOffset UploadedAt { get; private set; }

    /// <summary>A new photo id, chosen before the files are stored so their keys can include it.</summary>
    public static Guid NewId(DateTimeOffset now) => Ids.New(now);

    public static Photo Create(
        Guid id,
        Room room,
        Guid projectId,
        string? originalFileName,
        long sizeBytes,
        int width,
        int height,
        string sha256Hex,
        DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(room);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(sizeBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(width);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(height);
        if (sha256Hex is not { Length: 64 } || !sha256Hex.All(Uri.IsHexDigit))
        {
            throw new ArgumentException("Expected a SHA-256 hex digest.", nameof(sha256Hex));
        }

        if (room.ProjectId != projectId)
        {
            throw new ArgumentException("The room does not belong to that project.", nameof(projectId));
        }

        return new Photo
        {
            Id = id,
            RoomId = room.Id,
            OwnerId = room.OwnerId,
            StorageKey = StorageKeys.PhotoMain(room.OwnerId, projectId, room.Id, id),
            ThumbnailKey = StorageKeys.PhotoThumbnail(room.OwnerId, projectId, room.Id, id),
            OriginalFileName = FileNames.Sanitise(originalFileName),
            SizeBytes = sizeBytes,
            Width = width,
            Height = height,
            Sha256 = sha256Hex.ToLowerInvariant(),
            UploadedAt = now,
        };
    }

    /// <summary>
    /// The photo becomes another room's, when its room is merged into that one (ADR-165). Its files stay where they are,
    /// so what deletes a room's files must go by its photos too, not only by the room's prefix.
    /// </summary>
    public void MoveTo(Room room, string? wallTag)
    {
        ArgumentNullException.ThrowIfNull(room);
        if (room.OwnerId != OwnerId)
        {
            throw new ArgumentException("A photo stays with its owner.", nameof(room));
        }

        RoomId = room.Id;
        TagWall(wallTag);
    }

    /// <summary>Tags the photo with a wall of its room (or clears the tag with null). The caller checks the wall exists.</summary>
    public void TagWall(string? wallId)
    {
        if (wallId is not null && (wallId.Length is 0 or > PhotoRules.WallTagMaxLength || !wallId.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c))))
        {
            throw new ArgumentException("A wall id is 1 to 16 lowercase letters or digits.", nameof(wallId));
        }

        WallTag = wallId;
    }

    /// <summary>Everything stored for this photo (main image and thumbnail) lives under this prefix.</summary>
    public string StoragePrefix => StorageKey[..(StorageKey.LastIndexOf('/') + 1)];
}
