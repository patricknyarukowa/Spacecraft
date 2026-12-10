using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using OpenCvSharp;
using Spacecraft.Application.Common;
using Spacecraft.Application.Reconstructions;
using LogLevel = Microsoft.Extensions.Logging.LogLevel;

namespace Spacecraft.Infrastructure.Reconstructions.Vision;

/// <summary>Where the vision models stand after start-up.</summary>
public interface IRoomVisionStartup
{
    /// <summary>Loads and verifies the models; returns null when ready, otherwise why not.</summary>
    string? Initialise();
}

/// <summary>
/// OWLv2 on ONNX Runtime (CPU) plus OpenCvSharp statistics (PLAN section 15.2). Models load only after every file's
/// SHA-256 matches the embedded manifest (ADR-113). Photos are decoded by the hardened Magick.NET pipeline, never by
/// OpenCV's own decoders. Runs are limited to <see cref="ReconstructionSettings.MaxConcurrentJobs"/> at a time and can be
/// cancelled mid-run.
/// </summary>
public sealed partial class OnnxRoomVision(
    IOptions<ReconstructionSettings> settings,
    IImageProcessor images,
    IHostEnvironment environment,
    ILogger<OnnxRoomVision> logger)
    : IRoomVision, IRoomVisionStartup, IDisposable
{
    /// <summary>Long edge of the copy the photo check measures (as in the spike).</summary>
    public const int QualityLongEdge = 1024;

    // CLIP normalisation used by OWLv2's processor.
    private static readonly float[] Mean = [0.48145466f, 0.4578275f, 0.40821073f];
    private static readonly float[] Std = [0.26862954f, 0.26130258f, 0.27577711f];

    private readonly ReconstructionSettings _settings = settings.Value;
    private readonly SemaphoreSlim _runs = new(settings.Value.MaxConcurrentJobs, settings.Value.MaxConcurrentJobs);
    private readonly Lock _gate = new();
    private InferenceSession? _session;
    private DenseTensor<float>? _queries;
    private IReadOnlyList<string> _labels = [];
    private int _inputSize;

    public bool IsAvailable => _session is not null;

    public string? Initialise()
    {
        lock (_gate)
        {
            if (_session is not null)
            {
                return null;
            }

            if (!_settings.Enabled)
            {
                return "disabled";
            }

            var manifest = ModelManifest.LoadEmbedded();
            if (!manifest.Labels.SequenceEqual(DetectionLabels.All.Select(l => l.Name), StringComparer.Ordinal))
            {
                return "the manifest's labels don't match the server's";
            }

            // A relative folder is relative to the API's content root, like Storage:LocalRoot.
            var folder = Path.GetFullPath(Path.Combine(environment.ContentRootPath, _settings.ModelsPath!));
            var queriesBytes = manifest.ReadVerified(folder, ModelManifest.QueriesFileName, out var problem);
            if (queriesBytes is null)
            {
                return problem;
            }

            var (queries, shape) = NpyReader.ReadFloat32(queriesBytes);
            if (shape is not [1, var count, _] || count != manifest.Labels.Count)
            {
                return "the query embeddings don't match the labels";
            }

            var model = manifest.ReadVerified(folder, ModelManifest.ModelFileName, out problem);
            if (model is null)
            {
                return problem;
            }

            using var options = new SessionOptions
            {
                GraphOptimizationLevel = GraphOptimizationLevel.ORT_ENABLE_ALL,
                ExecutionMode = ExecutionMode.ORT_SEQUENTIAL,
                IntraOpNumThreads = _settings.IntraOpThreads,
            };
            _session = new InferenceSession(model, options);
            _queries = new DenseTensor<float>(queries, shape);
            _labels = manifest.Labels;
            _inputSize = manifest.Model.InputSize;
            LogModelsLoaded(logger, manifest.Model.Repo, manifest.Model.Revision, _labels.Count);
            return null;
        }
    }

    public async Task<PhotoQuality> MeasureAsync(Stream storedPhoto, CancellationToken cancellationToken)
    {
        var decoded = await images.DecodeForAnalysisAsync(storedPhoto, QualityLongEdge, grey: true, cancellationToken);
        if (!decoded.IsSuccess)
        {
            throw new InvalidDataException("The stored photo could not be decoded.");
        }

        var image = decoded.Value;
        return await Task.Run(() => Measure(image), cancellationToken);
    }

    public async Task<IReadOnlyList<Detection>> DetectAsync(Stream storedPhoto, CancellationToken cancellationToken)
    {
        var session = _session ?? throw new InvalidOperationException("The detection model is not loaded.");
        var decoded = await images.DecodeForAnalysisAsync(storedPhoto, _inputSize, grey: false, cancellationToken);
        if (!decoded.IsSuccess)
        {
            throw new InvalidDataException("The stored photo could not be decoded.");
        }

        var image = decoded.Value;
        await _runs.WaitAsync(cancellationToken);
        try
        {
            return await Task.Run(() => Detect(session, image, cancellationToken), cancellationToken);
        }
        finally
        {
            _runs.Release();
        }
    }

    public void Dispose()
    {
        _session?.Dispose();
        _runs.Dispose();
    }

    /// <summary>Statistics for the photo check, as measured in the spike (tools/reconstruction-spike/detect.py).</summary>
    internal static PhotoQuality Measure(AnalysisImage image)
    {
        using var grey = Mat.FromPixelData(image.Height, image.Width, MatType.CV_8UC1, image.Pixels);
        using var laplacian = grey.Laplacian(MatType.CV_64F);
        Cv2.MeanStdDev(laplacian, out _, out var deviation);
        var sharpness = deviation.Val0 * deviation.Val0;

        long dark = 0;
        long bright = 0;
        double sum = 0;
        foreach (var p in image.Pixels)
        {
            sum += p;
            dark += p < 20 ? 1 : 0;
            bright += p > 245 ? 1 : 0;
        }

        var pixels = (double)image.Pixels.Length;
        using var detector = LineSegmentDetector.Create();
        detector.Detect(grey, out Vec4f[] segments, out _, out _, out _);
        var minLength = 0.03 * Math.Max(image.Width, image.Height);
        var lines = segments.Where(s => Length(s) > minLength).ToList();

        // Lean of near-vertical lines (within 20 degrees of vertical); the median ignores the converging verticals of a
        // camera pointed up or down, which lean both ways.
        var leans = lines
            .Select(s => Math.Atan2(s.Item2 - s.Item0, s.Item3 - s.Item1) * 180 / Math.PI)
            .Select(a => a > 90 ? a - 180 : a < -90 ? a + 180 : a)
            .Where(a => Math.Abs(a) < 20)
            .OrderBy(a => a)
            .ToList();
        double? tilt = leans.Count >= 8 ? Math.Round(leans[leans.Count / 2], 1) : null;

        return new PhotoQuality(
            image.SourceWidth,
            image.SourceHeight,
            Math.Round(sharpness, 1),
            lines.Count,
            Math.Round(sum / pixels, 1),
            Math.Round(dark / pixels, 3),
            Math.Round(bright / pixels, 3),
            tilt);
    }

    private static double Length(Vec4f s) => Math.Sqrt(Math.Pow(s.Item2 - s.Item0, 2) + Math.Pow(s.Item3 - s.Item1, 2));

    private List<Detection> Detect(InferenceSession session, AnalysisImage image, CancellationToken cancellationToken)
    {
        var size = _inputSize;

        // The photo goes at the top left of a grey square, as OWLv2's processor pads it.
        var input = new DenseTensor<float>([1, 3, size, size]);
        var buffer = input.Buffer.Span;
        var plane = size * size;
        for (var c = 0; c < 3; c++)
        {
            buffer.Slice(c * plane, plane).Fill(((128 / 255f) - Mean[c]) / Std[c]);
        }

        for (var y = 0; y < image.Height; y++)
        {
            for (var x = 0; x < image.Width; x++)
            {
                var source = ((y * image.Width) + x) * 3;
                for (var c = 0; c < 3; c++)
                {
                    buffer[(c * plane) + (y * size) + x] = ((image.Pixels[source + c] / 255f) - Mean[c]) / Std[c];
                }
            }
        }

        using var run = new RunOptions();
        using var cancel = cancellationToken.Register(() => run.Terminate = true);
        IDisposableReadOnlyCollection<DisposableNamedOnnxValue> outputs;
        try
        {
            outputs = session.Run(
                [NamedOnnxValue.CreateFromTensor("pixel_values", input), NamedOnnxValue.CreateFromTensor("query_embeds", _queries!)],
                ["logits", "boxes"],
                run);
        }
        catch (OnnxRuntimeException) when (cancellationToken.IsCancellationRequested)
        {
            throw new OperationCanceledException(cancellationToken);
        }

        using (outputs)
        {
            var logits = outputs.First(o => o.Name == "logits").AsTensor<float>();
            var boxes = outputs.First(o => o.Name == "boxes").AsTensor<float>();
            var patches = logits.Dimensions[1];
            var found = new List<Detection>();
            for (var q = 0; q < _labels.Count; q++)
            {
                var candidates = new List<(double Score, PhotoBox Box)>();
                for (var i = 0; i < patches; i++)
                {
                    var score = 1 / (1 + Math.Exp(-logits[0, i, q]));
                    if (score <= _settings.DetectionThreshold)
                    {
                        continue;
                    }

                    // Boxes are centre and size as fractions of the padded square; convert to fractions of the photo.
                    double cx = boxes[0, i, 0] * size;
                    double cy = boxes[0, i, 1] * size;
                    double w = boxes[0, i, 2] * size;
                    double h = boxes[0, i, 3] * size;
                    var box = new PhotoBox((cx - (w / 2)) / image.Width, (cy - (h / 2)) / image.Height, w / image.Width, h / image.Height).Normalised();
                    if (box.W > 0 && box.H > 0)
                    {
                        candidates.Add((score, box));
                    }
                }

                found.AddRange(NonMaximumSuppression(candidates, 0.4).Select(c => new Detection(_labels[q], Math.Round(c.Score, 3), c.Box)));
            }

            return found;
        }
    }

    /// <summary>Keeps the strongest box among those overlapping by more than <paramref name="iou"/>.</summary>
    internal static List<(double Score, PhotoBox Box)> NonMaximumSuppression(List<(double Score, PhotoBox Box)> candidates, double iou)
    {
        var kept = new List<(double Score, PhotoBox Box)>();
        foreach (var candidate in candidates.OrderByDescending(c => c.Score))
        {
            if (kept.All(k =>
                {
                    var overlap = k.Box.IntersectionArea(candidate.Box);
                    return overlap / (k.Box.Area + candidate.Box.Area - overlap) <= iou;
                }))
            {
                kept.Add(candidate);
            }
        }

        return kept;
    }

    [LoggerMessage(EventId = 9001, EventName = "VisionModelsLoaded", Level = LogLevel.Information,
        Message = "Vision model loaded and verified: {Repo}@{Revision}, {Labels} labels.")]
    private static partial void LogModelsLoaded(ILogger logger, string repo, string revision, int labels);
}
