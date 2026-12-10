using System.Diagnostics;
using Microsoft.ML.OnnxRuntime;
using Microsoft.ML.OnnxRuntime.Tensors;
using OpenCvSharp;

// Spike only. Args: models folder, photo path.
var models = args[0];
using var img = Cv2.ImRead(args[1], ImreadModes.Color);
Console.WriteLine($"OpenCV {Cv2.GetVersionString()} image {img.Width}x{img.Height}");
using var gray = img.CvtColor(ColorConversionCodes.BGR2GRAY);
using var lsd = LineSegmentDetector.Create();
lsd.Detect(gray, out Vec4f[] lines, out _, out _, out _);
Console.WriteLine($"LSD segments: {lines.Length}");
using var lap = gray.Laplacian(MatType.CV_64F);
Cv2.MeanStdDev(lap, out _, out var sd);
Console.WriteLine($"Laplacian variance: {sd.Val0 * sd.Val0:F1}");

using var opts = new SessionOptions { IntraOpNumThreads = 8 };
using var depth = new InferenceSession(Path.Combine(models, "depth-portrait.onnx"), opts);
using var resized = img.Resize(new Size(518, 686), 0, 0, InterpolationFlags.Cubic);
var t = new DenseTensor<float>([1, 3, 686, 518]);
float[] mean = [0.485f, 0.456f, 0.406f], std = [0.229f, 0.224f, 0.225f];
for (var y = 0; y < 686; y++)
    for (var x = 0; x < 518; x++)
    {
        var p = resized.At<Vec3b>(y, x);
        for (var c = 0; c < 3; c++) t[0, c, y, x] = (p[2 - c] / 255f - mean[c]) / std[c];
    }
var sw = Stopwatch.StartNew();
using var r1 = depth.Run([NamedOnnxValue.CreateFromTensor("pixel_values", t)]);
var warm = sw.ElapsedMilliseconds; sw.Restart();
using var r2 = depth.Run([NamedOnnxValue.CreateFromTensor("pixel_values", t)]);
var d = r2.First().AsTensor<float>();
Console.WriteLine($"Depth {string.Join('x', d.Dimensions.ToArray())} first {warm} ms, then {sw.ElapsedMilliseconds} ms; range {d.Min():F2}..{d.Max():F2}");
Console.WriteLine($"Process memory: {Process.GetCurrentProcess().WorkingSet64 / 1048576} MB");
