using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Reconstructions;

namespace Spacecraft.Application.Reconstructions;

/// <summary>
/// The photo check (PLAN section 15.3, ADR-112). Thresholds come from the 9a spike photos (PHASE9-SPIKE.md): sharpness
/// alone misfires on plain walls, so a photo is blurry only when it is soft <b>and</b> has few long straight lines.
/// </summary>
public static class PhotoCheckRules
{
    public const double BlurSharpness = 40;
    public const int BlurLines = 60;
    public const double DarkMean = 60;
    public const double BrightMean = 200;
    public const double ClippedFraction = 0.2;
    public const int MinLongEdge = 1600;
    public const double MaxTiltDeg = 8;

    /// <summary>Walls shorter than this (the sides of a recess or box-out) show in their neighbours' photos, so no photo is asked for (ADR-120).</summary>
    public const int MinPhotographedWallMm = 600;

    public static class Codes
    {
        public const string Blurry = "photo_blurry";
        public const string TooDark = "photo_too_dark";
        public const string TooBright = "photo_too_bright";
        public const string TooSmall = "photo_too_small";
        public const string Tilted = "photo_tilted";
        public const string Unreadable = "photo_unreadable";
        public const string WallWithoutPhoto = "wall_without_photo";
        public const string NoUsablePhotos = "no_usable_photos";
    }

    /// <summary>The per-photo codes; a photo is unusable when it is blurry, too dark, too bright or unreadable.</summary>
    public static (IReadOnlyList<string> Codes, bool Usable) Evaluate(PhotoQuality? quality)
    {
        if (quality is null)
        {
            return ([Codes.Unreadable], false);
        }

        var codes = new List<string>();
        var usable = true;
        if (quality.Sharpness < BlurSharpness && quality.Lines < BlurLines)
        {
            codes.Add(Codes.Blurry);
            usable = false;
        }

        if (quality.MeanBrightness < DarkMean || quality.ClippedDark > ClippedFraction)
        {
            codes.Add(Codes.TooDark);
            usable = false;
        }
        else if (quality.MeanBrightness > BrightMean || quality.ClippedBright > ClippedFraction)
        {
            codes.Add(Codes.TooBright);
            usable = false;
        }

        if (Math.Max(quality.Width, quality.Height) < MinLongEdge)
        {
            codes.Add(Codes.TooSmall);
        }

        if (quality.TiltDeg is { } tilt && Math.Abs(tilt) > MaxTiltDeg)
        {
            codes.Add(Codes.Tilted);
        }

        return (codes, usable);
    }

    /// <summary>Checks the whole set against the target floor plan.</summary>
    public static CheckResult Check(RoomGeometry geometry, IReadOnlyList<(PhotoAssignment Photo, PhotoQuality? Quality)> photos)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        ArgumentNullException.ThrowIfNull(photos);
        var results = new List<PhotoCheck>(photos.Count);
        var advice = new List<CheckAdvice>();
        foreach (var (photo, quality) in photos)
        {
            var (codes, usable) = Evaluate(quality);
            results.Add(new PhotoCheck(photo.PhotoId, photo.WallId, usable, quality, codes));
            advice.AddRange(codes.Select(c => new CheckAdvice(c, false, photo.PhotoId, photo.WallId)));
        }

        var covered = results.Where(r => r.Usable).Select(r => r.WallId).ToHashSet(StringComparer.Ordinal);
        if (covered.Count == 0)
        {
            advice.Add(new CheckAdvice(Codes.NoUsablePhotos, true, null, null));
        }
        else
        {
            var frames = WallFrame.All(geometry);
            advice.AddRange(geometry.Walls
                .Where(w => !covered.Contains(w.Id) && frames[w.Id].LengthMm >= MinPhotographedWallMm)
                .Select(w => new CheckAdvice(Codes.WallWithoutPhoto, false, null, w.Id)));
        }

        var verdict = advice.Any(a => a.Blocking) ? CheckVerdict.NotEnough : advice.Count > 0 ? CheckVerdict.Warnings : CheckVerdict.Ready;
        return new CheckResult(ReconstructionDocuments.SchemaVersion, verdict, results, advice);
    }
}
