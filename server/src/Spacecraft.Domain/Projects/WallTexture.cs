using Spacecraft.Domain.Common;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Projects;

public static class WallTextureRules
{
    /// <summary>Long-edge cap for a rectified texture (ADR-034).</summary>
    public const int MaxLongEdge = 2048;

    /// <summary>Short-edge floor, so a texture is never a sliver.</summary>
    public const int MinShortEdge = 16;

    /// <summary>The marked area must cover at least 1% of the photo, so a mis-tap can't make a smeared texture.</summary>
    public const double MinAreaFraction = 0.01;
}

/// <summary>A point in a photo, as a fraction of its width (x, from the left) and height (y, from the top).</summary>
public readonly record struct PhotoPoint(double X, double Y);

/// <summary>
/// The four corners of a wall marked on a photo, in the order top-left, top-right, bottom-right, bottom-left as the
/// wall is seen (ADR-034). Coordinates are fractions of the image size, so they don't depend on the stored resolution.
/// </summary>
public sealed record WallTextureCorners
{
    private WallTextureCorners(IReadOnlyList<PhotoPoint> points) => Points = points;

    public IReadOnlyList<PhotoPoint> Points { get; }

    /// <summary>Validates the corners: inside the photo, a convex quadrilateral in the expected order, big enough.</summary>
    public static (WallTextureCorners? Corners, string? Error) Create(IReadOnlyList<PhotoPoint>? points)
    {
        if (points is not { Count: 4 })
        {
            return (null, "Mark exactly four corners.");
        }

        if (points.Any(p => !double.IsFinite(p.X) || !double.IsFinite(p.Y) || p.X is < 0 or > 1 || p.Y is < 0 or > 1))
        {
            return (null, "Every corner must be inside the photo.");
        }

        // In image coordinates (y down) top-left → top-right → bottom-right → bottom-left turns clockwise on screen,
        // which is a positive cross product at every corner.
        for (var i = 0; i < 4; i++)
        {
            var a = points[i];
            var b = points[(i + 1) % 4];
            var c = points[(i + 2) % 4];
            var cross = ((b.X - a.X) * (c.Y - b.Y)) - ((b.Y - a.Y) * (c.X - b.X));
            if (cross <= 0)
            {
                return (null, "Mark the corners in order (top-left, top-right, bottom-right, bottom-left) so they form a four-sided shape.");
            }
        }

        if (Area(points) < WallTextureRules.MinAreaFraction)
        {
            return (null, "The marked area is too small. Mark the corners of the wall.");
        }

        return (new WallTextureCorners(points.Select(p => new PhotoPoint(Math.Round(p.X, 5), Math.Round(p.Y, 5))).ToList()), null);
    }

    /// <summary>The corners in pixels of an image of the given size.</summary>
    public IReadOnlyList<(double X, double Y)> ToPixels(int width, int height) =>
        Points.Select(p => (p.X * width, p.Y * height)).ToList();

    /// <summary>
    /// The rectified texture size: the wall's real proportions (<paramref name="wallAspect"/> = length / height), about
    /// as many pixels as the marked area has in the photo, capped at <see cref="WallTextureRules.MaxLongEdge"/>.
    /// </summary>
    public (int Width, int Height) OutputSize(int imageWidth, int imageHeight, double wallAspect)
    {
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(imageWidth);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(imageHeight);
        if (!double.IsFinite(wallAspect) || wallAspect <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(wallAspect));
        }

        var px = ToPixels(imageWidth, imageHeight);
        double Edge(int i, int j) => Math.Sqrt(Math.Pow(px[j].X - px[i].X, 2) + Math.Pow(px[j].Y - px[i].Y, 2));
        var sourceHeight = Math.Max(Edge(0, 3), Edge(1, 2));
        var sourceWidth = Math.Max(Edge(0, 1), Edge(3, 2));

        // Keep the larger of the two source extents, then derive the other side from the wall's real aspect.
        double width;
        double height;
        if (sourceWidth / wallAspect >= sourceHeight)
        {
            width = sourceWidth;
            height = sourceWidth / wallAspect;
        }
        else
        {
            height = sourceHeight;
            width = sourceHeight * wallAspect;
        }

        var scale = Math.Min(1, WallTextureRules.MaxLongEdge / Math.Max(width, height));
        return (
            Math.Clamp((int)Math.Round(width * scale), WallTextureRules.MinShortEdge, WallTextureRules.MaxLongEdge),
            Math.Clamp((int)Math.Round(height * scale), WallTextureRules.MinShortEdge, WallTextureRules.MaxLongEdge));
    }

    /// <summary>Shoelace area of a quadrilateral in unit coordinates.</summary>
    private static double Area(IReadOnlyList<PhotoPoint> p)
    {
        double sum = 0;
        for (var i = 0; i < p.Count; i++)
        {
            var a = p[i];
            var b = p[(i + 1) % p.Count];
            sum += (a.X * b.Y) - (b.X * a.Y);
        }

        return Math.Abs(sum) / 2;
    }
}

/// <summary>
/// A wall's surface rectified from a room photo (ADR-034): personal information like the photo it comes from, stored
/// under the photo's prefix and served only through signed URLs. A room has at most one texture per wall.
/// </summary>
public sealed class WallTexture : IOwned
{
    private WallTexture() { }

    public Guid Id { get; private set; }

    public Guid RoomId { get; private set; }

    public Guid PhotoId { get; private set; }

    public Guid OwnerId { get; private set; }

    /// <summary>The geometry wall id this texture covers.</summary>
    public string WallId { get; private set; } = string.Empty;

    public string StorageKey { get; private set; } = string.Empty;

    /// <summary>The marked corners as JSON (four {x, y} fractions), kept so the user can adjust them later.</summary>
    public string CornersJson { get; private set; } = string.Empty;

    public int Width { get; private set; }

    public int Height { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public static Guid NewId(DateTimeOffset now) => Ids.New(now);

    public static WallTexture Create(Guid id, Photo photo, string wallId, WallTextureCorners corners, int width, int height, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(photo);
        ArgumentNullException.ThrowIfNull(corners);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(width);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(height);
        if (wallId is not { Length: > 0 and <= PhotoRules.WallTagMaxLength } || !wallId.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c)))
        {
            throw new ArgumentException("A wall id is 1 to 16 lowercase letters or digits.", nameof(wallId));
        }

        return new WallTexture
        {
            Id = id,
            RoomId = photo.RoomId,
            PhotoId = photo.Id,
            OwnerId = photo.OwnerId,
            WallId = wallId,
            // Beside its photo's files, which stay under the room the photo was uploaded to (ADR-165).
            StorageKey = StorageKeys.WallTexture(photo.StoragePrefix, id),
            CornersJson = System.Text.Json.JsonSerializer.Serialize(corners.Points.Select(p => new { x = p.X, y = p.Y })),
            Width = width,
            Height = height,
            CreatedAt = now,
        };
    }

    /// <summary>Covers a wall of the room its own was merged into (ADR-165); its file stays with its photo's.</summary>
    public void MoveTo(Room room, string wallId)
    {
        ArgumentNullException.ThrowIfNull(room);
        ArgumentException.ThrowIfNullOrEmpty(wallId);
        if (room.OwnerId != OwnerId)
        {
            throw new ArgumentException("A wall photo stays with its owner.", nameof(room));
        }

        RoomId = room.Id;
        WallId = wallId;
    }

    public IReadOnlyList<PhotoPoint> Corners() =>
        System.Text.Json.JsonSerializer.Deserialize<List<StoredPoint>>(CornersJson)!.Select(p => new PhotoPoint(p.X, p.Y)).ToList();

    private sealed record StoredPoint(
        [property: System.Text.Json.Serialization.JsonPropertyName("x")] double X,
        [property: System.Text.Json.Serialization.JsonPropertyName("y")] double Y);
}
