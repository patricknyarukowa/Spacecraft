using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Application.Reconstructions;

namespace Spacecraft.Infrastructure.Reconstructions.Vision;

/// <summary>
/// A deterministic stand-in for CI and end-to-end tests, refused outside Development and Testing (start-up validation).
/// Brightness and sharpness are measured for real on a small copy, so a blurred or dark test photo gets the same advice
/// as with the real models. What is "found" depends on the photo's dominant colour, so tests choose it by drawing:
/// reddish: a bed and a wardrobe; greenish: a sofa and a door, with a plant seen through the doorway; bluish: a desk and
/// a window; yellowish: a fan (not in the catalogue); anything else: nothing.
/// </summary>
public sealed class FakeRoomVision(IOptions<ReconstructionSettings> settings, IImageProcessor images) : IRoomVision, IRoomVisionStartup
{
    public bool IsAvailable => settings.Value.Enabled;

    public string? Initialise() => settings.Value.Enabled ? null : "disabled";

    public async Task<PhotoQuality> MeasureAsync(Stream storedPhoto, CancellationToken cancellationToken)
    {
        var image = await DecodeAsync(storedPhoto, grey: true, cancellationToken);
        var sharpness = LaplacianVariance(image);
        return new PhotoQuality(
            image.SourceWidth,
            image.SourceHeight,
            Math.Round(sharpness, 1),
            sharpness < 15 ? 20 : 150,
            Math.Round(image.Pixels.Average(p => (double)p), 1),
            Math.Round(image.Pixels.Count(p => p < 20) / (double)image.Pixels.Length, 3),
            Math.Round(image.Pixels.Count(p => p > 245) / (double)image.Pixels.Length, 3),
            0);
    }

    public async Task<IReadOnlyList<Detection>> DetectAsync(Stream storedPhoto, CancellationToken cancellationToken)
    {
        var image = await DecodeAsync(storedPhoto, grey: false, cancellationToken);
        double r = 0, g = 0, b = 0;
        for (var i = 0; i < image.Pixels.Length; i += 3)
        {
            r += image.Pixels[i];
            g += image.Pixels[i + 1];
            b += image.Pixels[i + 2];
        }

        var max = Math.Max(r, Math.Max(g, b));
        var dominant = max - Math.Min(r, Math.Min(g, b)) < max * 0.2 ? '-' : r >= max && g >= max * 0.8 ? 'y' : r >= max ? 'r' : g >= max ? 'g' : 'b';
        return dominant switch
        {
            'r' => [new("bed", 0.82, new PhotoBox(0.30, 0.50, 0.45, 0.35)), new("wardrobe", 0.71, new PhotoBox(0.02, 0.15, 0.20, 0.70))],
            'g' => [new("sofa", 0.77, new PhotoBox(0.10, 0.55, 0.45, 0.30)), new("door", 0.64, new PhotoBox(0.70, 0.10, 0.20, 0.75)), new("plant", 0.41, new PhotoBox(0.75, 0.50, 0.08, 0.20))],
            'b' => [new("desk", 0.69, new PhotoBox(0.40, 0.50, 0.35, 0.25)), new("window", 0.58, new PhotoBox(0.10, 0.20, 0.25, 0.35))],
            'y' => [new("suitcase", 0.55, new PhotoBox(0.45, 0.40, 0.10, 0.30))],
            _ => [],
        };
    }

    private async Task<AnalysisImage> DecodeAsync(Stream storedPhoto, bool grey, CancellationToken cancellationToken)
    {
        var decoded = await images.DecodeForAnalysisAsync(storedPhoto, 256, grey, cancellationToken);
        return decoded.IsSuccess ? decoded.Value : throw new InvalidDataException("The stored photo could not be decoded.");
    }

    private static double LaplacianVariance(AnalysisImage image)
    {
        var values = new List<double>(image.Width * image.Height);
        for (var y = 1; y < image.Height - 1; y++)
        {
            for (var x = 1; x < image.Width - 1; x++)
            {
                var i = (y * image.Width) + x;
                values.Add(image.Pixels[i - 1] + image.Pixels[i + 1] + image.Pixels[i - image.Width] + image.Pixels[i + image.Width] - (4.0 * image.Pixels[i]));
            }
        }

        if (values.Count == 0)
        {
            return 0;
        }

        var mean = values.Average();
        return values.Average(v => (v - mean) * (v - mean));
    }
}
