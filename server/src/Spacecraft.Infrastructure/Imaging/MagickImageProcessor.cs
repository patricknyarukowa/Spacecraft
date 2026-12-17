using System.Security.Cryptography;
using ImageMagick;
using ImageMagick.Configuration;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Projects;
using Spacecraft.Infrastructure.Storage;
using ImageProfile = Spacecraft.Application.Common.ImageProfile;

namespace Spacecraft.Infrastructure.Imaging;

/// <summary>Formats the pipeline accepts, identified by magic bytes only (PLAN section 4.5).</summary>
public enum SniffedImageType
{
    Unknown = 0,
    Jpeg = 1,
    Png = 2,
    WebP = 3,
    Heic = 4,
}

public static class ImageSniffer
{
    private static readonly string[] HeicBrands = ["heic", "heix", "heim", "heis", "mif1", "msf1"];

    /// <summary>Looks only at the first bytes; extension and Content-Type are never trusted.</summary>
    public static SniffedImageType Sniff(ReadOnlySpan<byte> data)
    {
        if (data.Length >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF)
        {
            return SniffedImageType.Jpeg;
        }

        if (data.Length >= 8 && data[..8].SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }))
        {
            return SniffedImageType.Png;
        }

        if (data.Length >= 12 && data[..4].SequenceEqual("RIFF"u8) && data.Slice(8, 4).SequenceEqual("WEBP"u8))
        {
            return SniffedImageType.WebP;
        }

        if (data.Length >= 12 && data.Slice(4, 4).SequenceEqual("ftyp"u8))
        {
            var brand = System.Text.Encoding.ASCII.GetString(data.Slice(8, 4));
            if (HeicBrands.Contains(brand, StringComparer.Ordinal))
            {
                return SniffedImageType.Heic;
            }
        }

        return SniffedImageType.Unknown;
    }

    /// <summary>Reads width and height from a PNG's IHDR chunk, which the format requires to come first.</summary>
    public static bool TryReadPngSize(ReadOnlySpan<byte> data, out uint width, out uint height)
    {
        width = height = 0;
        if (data.Length < 24 || !data.Slice(12, 4).SequenceEqual("IHDR"u8))
        {
            return false;
        }

        width = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(data.Slice(16, 4));
        height = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(data.Slice(20, 4));
        return true;
    }
}

/// <summary>
/// The hardened Magick.NET pipeline (ADR-010): explicit coder from our own sniff, a deny-by-default policy file,
/// ping-before-decode dimension limits, resource limits with no disk cache, metadata stripped, WebP output.
/// Concurrency is capped at the CPU count (ADR-020).
/// </summary>
public sealed partial class MagickImageProcessor : IImageProcessor, IDisposable
{
    public const int MaxInputBytes = 15 * 1024 * 1024;
    public const int MaxSide = 12_000;
    public const long MaxPixels = 50_000_000;
    public const int ThumbnailLongEdge = 512;
    public const int PhotoLongEdge = 4096;
    public const int PhotoThumbnailLongEdge = 480;
    public const int PlanLongEdge = FloorPlanRules.MaxLongEdge;

    private static readonly string DimensionsMessage = $"Images can be at most {MaxSide} pixels on a side and {MaxPixels / 1_000_000} megapixels.";

    private static readonly Lazy<string> Initialised = new(InitialiseMagick, LazyThreadSafetyMode.ExecutionAndPublication);

    private readonly SemaphoreSlim _concurrency = new(Environment.ProcessorCount, Environment.ProcessorCount);
    private readonly ILogger<MagickImageProcessor> _logger;

    public MagickImageProcessor(ILogger<MagickImageProcessor> logger)
    {
        _logger = logger;
        _ = Initialised.Value;
    }

    public async Task<Result<ProcessedImage>> ProcessAsync(Stream content, ImageProfile profile, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(content);
        var bytes = await BoundedReader.ReadAsync(content, MaxInputBytes, cancellationToken);
        if (bytes is null)
        {
            return Reject(UploadErrors.TooLarge, $"Images are limited to {MaxInputBytes / (1024 * 1024)} MB.");
        }

        if (bytes.Length == 0)
        {
            return Reject(UploadErrors.Empty, "The file is empty.");
        }

        var type = ImageSniffer.Sniff(bytes);
        if (type == SniffedImageType.Unknown)
        {
            return Reject(UploadErrors.UnsupportedType, "Upload a JPEG, PNG, WebP or HEIC image.");
        }

        // libpng enforces our size limits itself while reading IHDR and reports a generic "Invalid IHDR data", which
        // would read as "corrupt". The PNG header is trivial to read, so check its dimensions first and say "too large".
        if (type == SniffedImageType.Png && ImageSniffer.TryReadPngSize(bytes, out var pngWidth, out var pngHeight)
            && (pngWidth > MaxSide || pngHeight > MaxSide || (long)pngWidth * pngHeight > MaxPixels))
        {
            return Reject(UploadErrors.DimensionsTooLarge, DimensionsMessage);
        }

        var settings = new MagickReadSettings { Format = ToMagickFormat(type) };

        // Ping reads only the header, so a decompression bomb is rejected before any pixels are allocated.
        uint width;
        uint height;
        try
        {
            var info = new MagickImageInfo(bytes, settings);
            width = info.Width;
            height = info.Height;
        }
        catch (MagickResourceLimitErrorException)
        {
            // ImageMagick's own width/height/area limits (policy.xml) fired while reading the header.
            return Reject(UploadErrors.DimensionsTooLarge, DimensionsMessage);
        }
        catch (MagickException ex)
        {
            LogDecodeFailed(_logger, type, ex.GetType().Name);
            return Reject(UploadErrors.Corrupt, "The image could not be read.");
        }

        if (width == 0 || height == 0 || width > MaxSide || height > MaxSide || (long)width * height > MaxPixels)
        {
            return Reject(UploadErrors.DimensionsTooLarge, DimensionsMessage);
        }

        await _concurrency.WaitAsync(cancellationToken);
        try
        {
            using var image = new MagickImage(bytes, settings);
            image.AutoOrient();
            image.ColorSpace = ColorSpace.sRGB;
            image.Strip();

            // Plans are mostly thin lines and small print, so they keep more pixels and a higher quality than photos.
            var (mainEdge, quality) = profile switch
            {
                ImageProfile.Photo => (PhotoLongEdge, 82u),
                ImageProfile.Plan => (PlanLongEdge, 90u),
                _ => (ThumbnailLongEdge, 80u),
            };
            var main = Encode(image, mainEdge, quality);
            byte[]? thumbnail = profile is ImageProfile.Photo or ImageProfile.Plan ? Encode(image, PhotoThumbnailLongEdge, 75u).Bytes : null;

            return Result.Success(new ProcessedImage(
                main.Bytes,
                Convert.ToHexStringLower(SHA256.HashData(main.Bytes)),
                (int)main.Width,
                (int)main.Height,
                type.ToString().ToLowerInvariant(),
                thumbnail));
        }
        catch (MagickException ex)
        {
            LogDecodeFailed(_logger, type, ex.GetType().Name);
            return Reject(UploadErrors.Corrupt, "The image could not be read.");
        }
        finally
        {
            _concurrency.Release();
        }
    }

    public async Task<Result<ProcessedImage>> RectifyAsync(Stream storedWebp, WallTextureCorners corners, double wallAspect, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(storedWebp);
        ArgumentNullException.ThrowIfNull(corners);
        var bytes = await BoundedReader.ReadAsync(storedWebp, MaxInputBytes, cancellationToken);

        // Only our own stored output comes here, so anything else means storage was tampered with or corrupted.
        if (bytes is not { Length: > 0 } || ImageSniffer.Sniff(bytes) != SniffedImageType.WebP)
        {
            return Reject(UploadErrors.Corrupt, "The photo could not be read.");
        }

        await _concurrency.WaitAsync(cancellationToken);
        try
        {
            using var image = new MagickImage(bytes, new MagickReadSettings { Format = MagickFormat.WebP });
            var (width, height) = corners.OutputSize((int)image.Width, (int)image.Height, wallAspect);
            var source = corners.ToPixels((int)image.Width, (int)image.Height);
            (double X, double Y)[] target = [(0, 0), (width, 0), (width, height), (0, height)];

            // Perspective control points are pairs of source (u, v) and destination (x, y) coordinates.
            var arguments = new double[16];
            for (var i = 0; i < 4; i++)
            {
                arguments[i * 4] = source[i].X;
                arguments[(i * 4) + 1] = source[i].Y;
                arguments[(i * 4) + 2] = target[i].X;
                arguments[(i * 4) + 3] = target[i].Y;
            }

            image.VirtualPixelMethod = VirtualPixelMethod.Edge;
            image.Distort(new DistortSettings(DistortMethod.Perspective) { Viewport = new MagickGeometry(0, 0, (uint)width, (uint)height) }, arguments);
            image.ResetPage();
            image.Strip();
            image.Quality = 82;
            var main = image.ToByteArray(MagickFormat.WebP);
            return Result.Success(new ProcessedImage(main, Convert.ToHexStringLower(SHA256.HashData(main)), (int)image.Width, (int)image.Height, "webp", null));
        }
        catch (MagickException ex)
        {
            LogDecodeFailed(_logger, SniffedImageType.WebP, ex.GetType().Name);
            return Reject(UploadErrors.Corrupt, "The photo could not be read.");
        }
        finally
        {
            _concurrency.Release();
        }
    }

    public async Task<Result<AnalysisImage>> DecodeForAnalysisAsync(Stream storedWebp, int longEdge, bool grey, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(storedWebp);
        ArgumentOutOfRangeException.ThrowIfLessThan(longEdge, 16);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(longEdge, PhotoLongEdge);
        var bytes = await BoundedReader.ReadAsync(storedWebp, MaxInputBytes, cancellationToken);

        // Only our own stored output comes here, so anything else means storage was tampered with or corrupted.
        if (bytes is not { Length: > 0 } || ImageSniffer.Sniff(bytes) != SniffedImageType.WebP)
        {
            return Reject(UploadErrors.Corrupt, "The photo could not be read.");
        }

        await _concurrency.WaitAsync(cancellationToken);
        try
        {
            using var image = new MagickImage(bytes, new MagickReadSettings { Format = MagickFormat.WebP });
            var sourceWidth = (int)image.Width;
            var sourceHeight = (int)image.Height;
            var scale = (double)longEdge / Math.Max(sourceWidth, sourceHeight);
            var width = Math.Max(1, (int)Math.Round(sourceWidth * scale));
            var height = Math.Max(1, (int)Math.Round(sourceHeight * scale));

            // Box filtering when shrinking matches the area averaging the spike measured with (OpenCV INTER_AREA).
            image.FilterType = scale < 1 ? FilterType.Box : FilterType.Catrom;
            image.Resize(new MagickGeometry((uint)width, (uint)height) { IgnoreAspectRatio = true });
            image.ColorSpace = ColorSpace.sRGB;
            if (grey)
            {
                image.Grayscale(PixelIntensityMethod.Rec601Luma);
            }

            using var pixels = image.GetPixels();
            var data = pixels.ToByteArray(grey ? "R" : "RGB")
                ?? throw new InvalidOperationException("The decoded photo has no pixels.");
            return Result.Success(new AnalysisImage(data, (int)image.Width, (int)image.Height, grey ? 1 : 3, sourceWidth, sourceHeight));
        }
        catch (MagickException ex)
        {
            LogDecodeFailed(_logger, SniffedImageType.WebP, ex.GetType().Name);
            return Reject(UploadErrors.Corrupt, "The photo could not be read.");
        }
        finally
        {
            _concurrency.Release();
        }
    }

    public void Dispose() => _concurrency.Dispose();

    private static (byte[] Bytes, uint Width, uint Height) Encode(MagickImage source, int longEdge, uint quality)
    {
        using var copy = (MagickImage)source.Clone();
        if (copy.Width > longEdge || copy.Height > longEdge)
        {
            copy.Resize(new MagickGeometry((uint)longEdge, (uint)longEdge) { Greater = true });
        }

        copy.Quality = quality;
        copy.Strip();
        var bytes = copy.ToByteArray(MagickFormat.WebP);
        return (bytes, copy.Width, copy.Height);
    }

    private static MagickFormat ToMagickFormat(SniffedImageType type) => type switch
    {
        SniffedImageType.Jpeg => MagickFormat.Jpeg,
        SniffedImageType.Png => MagickFormat.Png,
        SniffedImageType.WebP => MagickFormat.WebP,
        SniffedImageType.Heic => MagickFormat.Heic,
        _ => throw new ArgumentOutOfRangeException(nameof(type)),
    };

    private static string InitialiseMagick()
    {
        using var stream = typeof(MagickImageProcessor).Assembly.GetManifestResourceStream("Spacecraft.MagickPolicy")
            ?? throw new InvalidOperationException("The ImageMagick security policy resource is missing.");
        using var reader = new StreamReader(stream);
        var files = ConfigurationFiles.Default;
        files.Policy.Data = reader.ReadToEnd();
        var path = MagickNET.Initialize(files);

        // Belt and braces: the same limits in code, in case a policy entry is ignored by a future ImageMagick.
        ResourceLimits.Width = MaxSide;
        ResourceLimits.Height = MaxSide;
        ResourceLimits.Disk = 0;
        ResourceLimits.Time = 30;
        ResourceLimits.Memory = 256UL * 1024 * 1024;
        ResourceLimits.ListLength = 4;
        return path;
    }

    private static AppError Reject(string code, string message) =>
        new(ErrorKind.Validation, code, message) { FieldErrors = new Dictionary<string, string[]> { ["file"] = [message] } };

    [LoggerMessage(EventId = 3001, EventName = "ImageDecodeFailed", Level = LogLevel.Warning,
        Message = "Image decode failed (sniffed {Type}): {ExceptionType}.")]
    private static partial void LogDecodeFailed(ILogger logger, SniffedImageType type, string exceptionType);
}
