namespace Spacecraft.Application.Reconstructions;

/// <summary>
/// The vision models behind rooms from photos (PLAN section 15.2, ADR-109). Implementations read only photos we stored
/// ourselves (re-encoded WebP). Infrastructure provides the ONNX implementation and, in Development and Testing only, a
/// deterministic fake.
/// </summary>
public interface IRoomVision
{
    /// <summary>False when the models are missing or failed verification: the feature is then hidden.</summary>
    bool IsAvailable { get; }

    /// <summary>Image statistics for the photo check (fast).</summary>
    Task<PhotoQuality> MeasureAsync(Stream storedPhoto, CancellationToken cancellationToken);

    /// <summary>Furniture, doors and windows found in the photo (slow: seconds per photo on CPU).</summary>
    Task<IReadOnlyList<Detection>> DetectAsync(Stream storedPhoto, CancellationToken cancellationToken);
}

/// <summary>
/// Measured on a copy with a 1024 px long edge. <see cref="TiltDeg"/> is null when the photo has too few
/// near-vertical lines to tell.
/// </summary>
public sealed record PhotoQuality(
    int Width,
    int Height,
    double Sharpness,
    int Lines,
    double MeanBrightness,
    double ClippedDark,
    double ClippedBright,
    double? TiltDeg);

/// <summary>A box in fractions of the photo's width and height (0..1), origin at the top left.</summary>
public sealed record PhotoBox(double X, double Y, double W, double H)
{
    public double Right => X + W;

    public double Bottom => Y + H;

    public double CentreX => X + (W / 2);

    public double CentreY => Y + (H / 2);

    public double Area => W * H;

    public double IntersectionArea(PhotoBox other)
    {
        ArgumentNullException.ThrowIfNull(other);
        var w = Math.Min(Right, other.Right) - Math.Max(X, other.X);
        var h = Math.Min(Bottom, other.Bottom) - Math.Max(Y, other.Y);
        return w > 0 && h > 0 ? w * h : 0;
    }

    public bool Contains(double x, double y) => x >= X && x <= Right && y >= Y && y <= Bottom;

    /// <summary>Clamped to the photo and rounded to 4 decimals for storage.</summary>
    public PhotoBox Normalised()
    {
        var x = Math.Clamp(X, 0, 1);
        var y = Math.Clamp(Y, 0, 1);
        return new PhotoBox(
            Math.Round(x, 4),
            Math.Round(y, 4),
            Math.Round(Math.Clamp(Right, x, 1) - x, 4),
            Math.Round(Math.Clamp(Bottom, y, 1) - y, 4));
    }
}

/// <summary>One object found in a photo. <see cref="Label"/> is one of <see cref="DetectionLabels.All"/>.</summary>
public sealed record Detection(string Label, double Score, PhotoBox Box);
