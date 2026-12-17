using Spacecraft.Domain.Common;
using Spacecraft.Domain.Storage;

namespace Spacecraft.Domain.Projects;

public static class FloorPlanRules
{
    /// <summary>One or two per storey of a large house (PLAN 19.4).</summary>
    public const int MaxPlansPerProject = 10;

    /// <summary>Plans keep a long edge of up to this many pixels, so thin lines and printed sizes stay readable.</summary>
    public const int MaxLongEdge = 6000;

    /// <summary>The scale line must be at least this long on the image to be accurate enough.</summary>
    public const double MinScaleLinePixels = 20;

    public const int MinScaleLengthMm = 100;
    public const int MaxScaleLengthMm = 100_000;

    /// <summary>Where a traced room sits on its floor, in millimetres from the plan's top-left (1 km either way).</summary>
    public const int MaxPlanCoordinateMm = 1_000_000;

    public static readonly IReadOnlyList<int> Rotations = [0, 90, 180, 270];

    public static bool IsRotation(int rotation) => Rotations.Contains(rotation);
}

/// <summary>
/// The scale of a plan: a line drawn on the image (in image pixels, before any turn) and the real length it shows.
/// </summary>
public sealed record FloorPlanScale(double AX, double AY, double BX, double BY, int LengthMm)
{
    public double LinePixels => Math.Sqrt(((BX - AX) * (BX - AX)) + ((BY - AY) * (BY - AY)));

    public double MillimetresPerPixel => LengthMm / LinePixels;

    /// <summary>Why the scale can't be used on an image of this size, or null when it can.</summary>
    public string? Problem(int widthPx, int heightPx)
    {
        double[] values = [AX, AY, BX, BY];
        if (values.Any(v => !double.IsFinite(v)) || AX < 0 || AY < 0 || BX < 0 || BY < 0 || AX > widthPx || BX > widthPx || AY > heightPx || BY > heightPx)
        {
            return "Both ends of the scale line must be on the plan.";
        }

        if (LinePixels < FloorPlanRules.MinScaleLinePixels)
        {
            return "Draw the scale line along a longer length on the plan.";
        }

        return LengthMm is < FloorPlanRules.MinScaleLengthMm or > FloorPlanRules.MaxScaleLengthMm
            ? $"The length must be between {FloorPlanRules.MinScaleLengthMm / 1000.0:0.#} m and {FloorPlanRules.MaxScaleLengthMm / 1000} m."
            : null;
    }
}

/// <summary>
/// An uploaded floor-plan image of a project (PLAN 19.3, 19.4; ADR-138, ADR-139). A plan can show an address or names,
/// so it is handled like a room photo: uploading needs photo consent, files live under random keys in the owner's
/// prefix, are served only through short-lived signed URLs, and go with the project or the account. The scale, turn,
/// floor level and the outlines traced so far (the draft) are saved as the user works.
/// </summary>
public sealed class FloorPlan : IOwned
{
    private FloorPlan() { }

    public Guid Id { get; private set; }

    public Guid ProjectId { get; private set; }

    public Guid OwnerId { get; private set; }

    public string StorageKey { get; private set; } = string.Empty;

    public string ThumbnailKey { get; private set; } = string.Empty;

    public string OriginalFileName { get; private set; } = string.Empty;

    public long SizeBytes { get; private set; }

    public int Width { get; private set; }

    public int Height { get; private set; }

    public string Sha256 { get; private set; } = string.Empty;

    public double? ScaleAX { get; private set; }

    public double? ScaleAY { get; private set; }

    public double? ScaleBX { get; private set; }

    public double? ScaleBY { get; private set; }

    public int? ScaleLengthMm { get; private set; }

    /// <summary>Clockwise quarter turns: 0, 90, 180 or 270.</summary>
    public int Rotation { get; private set; }

    public int FloorLevel { get; private set; }

    /// <summary>Outlines not yet made into rooms (<see cref="FloorPlanDraft"/>), validated and at most 64 KB.</summary>
    public string DraftJson { get; private set; } = FloorPlanDraft.EmptyJson;

    public DateTimeOffset UploadedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public byte[] RowVersion { get; private set; } = [];

    public FloorPlanScale? Scale =>
        ScaleAX is { } ax && ScaleAY is { } ay && ScaleBX is { } bx && ScaleBY is { } by && ScaleLengthMm is { } length
            ? new FloorPlanScale(ax, ay, bx, by, length)
            : null;

    /// <summary>Everything stored for this plan lives under this prefix.</summary>
    public string StoragePrefix => StorageKey[..(StorageKey.LastIndexOf('/') + 1)];

    public static Guid NewId(DateTimeOffset now) => Ids.New(now);

    public static FloorPlan Create(
        Guid id,
        Project project,
        string? originalFileName,
        long sizeBytes,
        int width,
        int height,
        string sha256Hex,
        DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(project);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(sizeBytes);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(width);
        ArgumentOutOfRangeException.ThrowIfNegativeOrZero(height);
        if (sha256Hex is not { Length: 64 } || !sha256Hex.All(Uri.IsHexDigit))
        {
            throw new ArgumentException("Expected a SHA-256 hex digest.", nameof(sha256Hex));
        }

        if (project.IsDeleted)
        {
            throw new InvalidOperationException("Plans cannot be added to a deleted project.");
        }

        return new FloorPlan
        {
            Id = id,
            ProjectId = project.Id,
            OwnerId = project.OwnerId,
            StorageKey = StorageKeys.FloorPlanMain(project.OwnerId, project.Id, id),
            ThumbnailKey = StorageKeys.FloorPlanThumbnail(project.OwnerId, project.Id, id),
            OriginalFileName = FileNames.Sanitise(originalFileName),
            SizeBytes = sizeBytes,
            Width = width,
            Height = height,
            Sha256 = sha256Hex.ToLowerInvariant(),
            UploadedAt = now,
            UpdatedAt = now,
        };
    }

    /// <summary>
    /// Saves the scale (or clears it with null), the turn, the floor level and the draft. The caller has checked them
    /// with <see cref="FloorPlanScale.Problem"/> and <see cref="FloorPlanDraft.Parse"/>.
    /// </summary>
    public void Update(FloorPlanScale? scale, int rotation, int floorLevel, string canonicalDraftJson, DateTimeOffset now)
    {
        if (scale?.Problem(Width, Height) is { } problem)
        {
            throw new ArgumentException(problem, nameof(scale));
        }

        if (!FloorPlanRules.IsRotation(rotation))
        {
            throw new ArgumentOutOfRangeException(nameof(rotation), "A plan turns in quarter turns.");
        }

        ArgumentOutOfRangeException.ThrowIfLessThan(floorLevel, RoomRules.MinFloorLevel);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(floorLevel, RoomRules.MaxFloorLevel);
        ArgumentNullException.ThrowIfNull(canonicalDraftJson);
        if (System.Text.Encoding.UTF8.GetByteCount(canonicalDraftJson) > FloorPlanDraft.MaxJsonBytes)
        {
            throw new ArgumentException("The draft is too large.", nameof(canonicalDraftJson));
        }

        ScaleAX = scale?.AX;
        ScaleAY = scale?.AY;
        ScaleBX = scale?.BX;
        ScaleBY = scale?.BY;
        ScaleLengthMm = scale?.LengthMm;
        Rotation = rotation;
        FloorLevel = floorLevel;
        DraftJson = canonicalDraftJson;
        UpdatedAt = now;
    }
}
