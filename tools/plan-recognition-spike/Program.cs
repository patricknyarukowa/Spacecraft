using System.Globalization;
using System.Text;
using System.Text.Json;
using OpenCvSharp;
using PlanSpike;

// Phase 16 spike (PLAN 22): floor-plan recognition on generated plans with exact rooms, and on real plan images.
//   dotnet run -c Release -- synth COUNT OUT_DIR      generated plans in four styles, scored
//   dotnet run -c Release -- image FILE... OUT_DIR    real plans: overlays and JSON to look at
CultureInfo.DefaultThreadCurrentCulture = CultureInfo.InvariantCulture;
CultureInfo.CurrentCulture = CultureInfo.InvariantCulture;
var mode = args[0];
var outDir = args[^1];
Directory.CreateDirectory(outDir);

if (mode == "synth")
{
    var count = int.Parse(args[1], CultureInfo.InvariantCulture);
    var report = new StringBuilder();
    var rows = new List<Score>();
    foreach (var style in new[] { "solid", "grey", "hatched", "scanned" })
    {
        for (var seed = 1; seed <= count; seed++)
        {
            var plan = Synth.Make(seed, style);
            // With the scale the user sets in the tracer first (SCALED=0 to run blind).
            var found = Recognizer.Run(plan.Image, mmPerPx: Environment.GetEnvironmentVariable("SCALED") == "0" ? null : plan.MmPerPx);
            var score = Scorer.Score(plan, found);
            rows.Add(score);
            report.AppendLine($"{score.Line()} | wall {found.WallPx:0.0}px (true {plan.WallPx:0.0}, outside {plan.OutsideWallPx:0.0})");
            if (seed <= 3 || score.Good < plan.Rooms)
            {
                Cv2.ImWrite(Path.Combine(outDir, $"{plan.Name}-input.png"), plan.Image);
                Overlay.Write(plan.Image, found, Path.Combine(outDir, $"{plan.Name}.png"));
            }
        }
    }

    report.AppendLine();
    var held = rows.Where(r => int.Parse(r.Name.Split('-')[1], CultureInfo.InvariantCulture) > 5).ToList();
    if (held.Count > 0)
    {
        report.AppendLine(Score.Summary("held-out", held));
    }

    foreach (var group in rows.GroupBy(r => r.Style))
    {
        report.AppendLine(Score.Summary(group.Key, [.. group]));
    }

    report.AppendLine(Score.Summary("all", rows));
    report.AppendLine(string.Join(", ", Scorer.Confusion.OrderBy(k => k.Key).Select(k => $"{k.Key} {k.Value}")));
    File.WriteAllText(Path.Combine(outDir, "report.txt"), report.ToString());
    Console.WriteLine(report.ToString());
}
else
{
    foreach (var spec in args[1..^1])
    {
        // FILE or FILE@MM_PER_PX (the scale the user sets in the tracer).
        var at = spec.LastIndexOf('@');
        var file = at > 0 ? spec[..at] : spec;
        double? mmPerPx = at > 0 ? double.Parse(spec[(at + 1)..], CultureInfo.InvariantCulture) : null;
        using var image = Cv2.ImDecode(File.ReadAllBytes(file), ImreadModes.Grayscale);
        var found = Recognizer.Run(image, debug: true, mmPerPx: mmPerPx);
        var name = Path.GetFileName(Path.GetDirectoryName(file)) + "-" + Path.GetFileNameWithoutExtension(file);
        if (found.Debug is not null)
        {
            Cv2.ImWrite(Path.Combine(outDir, $"{name}-debug.png"), found.Debug);
        }

        Overlay.Write(image, found, Path.Combine(outDir, $"{name}-found.png"));
        Console.WriteLine($"{name}: {image.Width}x{image.Height}, wall {found.WallPx:0.0}px, turn {found.AngleDeg:0.00}°, {found.Rooms.Count} rooms, " +
            $"{found.Openings.Count(o => o.Kind == "door")} doors, {found.Openings.Count(o => o.Kind == "window")} windows, " +
            $"{found.Openings.Count(o => o.Kind == "opening")} openings, {found.Ms:0} ms{(found.Problem is null ? "" : " - " + found.Problem)}");
        File.WriteAllText(Path.Combine(outDir, $"{name}-found.json"), JsonSerializer.Serialize(new
        {
            found.WallPx,
            found.AngleDeg,
            Rooms = found.Rooms.Select(r => r.Outline.Select(p => new[] { Math.Round(p.X), Math.Round(p.Y) })),
            Openings = found.Openings.Select(o => new { o.Kind, o.Rooms, A = new[] { Math.Round(o.A.X), Math.Round(o.A.Y) }, B = new[] { Math.Round(o.B.X), Math.Round(o.B.Y) } }),
        }));
    }
}

namespace PlanSpike
{
    public sealed record Score(
        string Name,
        string Style,
        int Rooms,
        int Good,
        int Rough,
        int Extra,
        double MeanIou,
        double CornerMm,
        int CornersRight,
        int Doors,
        int DoorsFound,
        int Windows,
        int WindowsFound,
        int OpeningsFound,
        int OpeningsTruth,
        int Typed,
        int Matched,
        int FalseOpenings,
        double Ms)
    {
        public string Line() =>
            $"{Name,-22} rooms {Good}/{Rooms} good ({Rough} rough, {Extra} extra), IoU {MeanIou:0.000}, corners {CornerMm,5:0} mm, " +
            $"doors {DoorsFound}/{Doors}, windows {WindowsFound}/{Windows}, openings {OpeningsFound}/{OpeningsTruth}, typed {Typed}/{Matched}, false {FalseOpenings}, {Ms:0} ms";

        public static string Summary(string label, IReadOnlyList<Score> rows)
        {
            double Sum(Func<Score, int> f) => rows.Sum(f);
            var matched = Sum(r => r.Matched);
            var corners = rows.Where(r => r.Good > 0).Select(r => r.CornerMm).OrderBy(x => x).ToList();
            return $"{label,-8} plans {rows.Count}: rooms good {Sum(r => r.Good) / Sum(r => r.Rooms):P0}, rough {Sum(r => r.Rough) / Sum(r => r.Rooms):P0}, " +
                $"extra {Sum(r => r.Extra)}, mean IoU {rows.Average(r => r.MeanIou):0.000}, corner error median {(corners.Count == 0 ? 0 : corners[corners.Count / 2]):0} mm (worst {(corners.Count == 0 ? 0 : corners[^1]):0}), " +
                $"plans fully right {rows.Count(r => r.Good == r.Rooms && r.Extra == 0)}/{rows.Count}; " +
                $"doors {Sum(r => r.DoorsFound) / Math.Max(1, Sum(r => r.Doors)):P0}, windows {Sum(r => r.WindowsFound) / Math.Max(1, Sum(r => r.Windows)):P0}, " +
                $"openings {Sum(r => r.OpeningsFound) / Math.Max(1, Sum(r => r.OpeningsTruth)):P0}, typed right {Sum(r => r.Typed) / Math.Max(1, matched):P0}, false openings {Sum(r => r.FalseOpenings)}, " +
                $"time median {rows.Select(r => r.Ms).OrderBy(x => x).ElementAt(rows.Count / 2):0} ms";
        }
    }

    public static class Scorer
    {
        public static readonly Dictionary<string, int> Confusion = [];

        public static Score Score(SynthPlan plan, Recognition found)
        {
            var size = plan.Labels.Size();
            var truthMasks = Enumerable.Range(1, plan.Rooms).Select(i =>
            {
                var m = new Mat();
                Cv2.InRange(plan.Labels, Scalar.All(i), Scalar.All(i), m);
                return m;
            }).ToList();
            var used = new HashSet<int>();
            int good = 0, rough = 0, extra = 0, cornersRight = 0;
            var ious = new List<double>();
            var cornerMm = 0.0;
            foreach (var room in found.Rooms)
            {
                using var mask = new Mat(size, MatType.CV_8UC1, Scalar.All(0));
                mask.FillPoly([room.Outline.Select(p => new Point((int)Math.Round(p.X), (int)Math.Round(p.Y))).ToArray()], Scalar.All(255));
                var best = -1;
                var bestIou = 0.0;
                for (var i = 0; i < truthMasks.Count; i++)
                {
                    if (used.Contains(i))
                    {
                        continue;
                    }

                    using var and = new Mat();
                    using var or = new Mat();
                    Cv2.BitwiseAnd(mask, truthMasks[i], and);
                    Cv2.BitwiseOr(mask, truthMasks[i], or);
                    var iou = Cv2.CountNonZero(and) / (double)Math.Max(1, Cv2.CountNonZero(or));
                    if (iou > bestIou)
                    {
                        (best, bestIou) = (i, iou);
                    }
                }

                if (best < 0 || bestIou < 0.5)
                {
                    extra++;
                    continue;
                }

                used.Add(best);
                ious.Add(bestIou);
                if (bestIou >= 0.9)
                {
                    good++;
                    var err = CornerError(truthMasks[best], room.Outline) * plan.MmPerPx;
                    cornerMm = Math.Max(cornerMm, err);
                    Cv2.FindContours(truthMasks[best], out var tc, out _, RetrievalModes.External, ContourApproximationModes.ApproxSimple);
                    var truthCorners = Cv2.ApproxPolyDP(tc.OrderByDescending(c => Cv2.ContourArea(c)).First(), 3, true).Length;
                    cornersRight += truthCorners == room.Outline.Length ? 1 : 0;
                }
                else if (bestIou >= 0.75)
                {
                    rough++;
                }
            }

            // Openings: centres within 500 mm.
            var tolerance = 500 / plan.MmPerPx;
            var taken = new HashSet<int>();
            int doorsFound = 0, windowsFound = 0, openingsFound = 0, typed = 0, matched = 0;
            foreach (var o in found.Openings)
            {
                var c = Mid(o.A, o.B);
                var hit = Enumerable.Range(0, plan.Openings.Count)
                    .Where(i => !taken.Contains(i) && Dist(Mid(plan.Openings[i].A, plan.Openings[i].B), c) <= tolerance)
                    .OrderBy(i => Dist(Mid(plan.Openings[i].A, plan.Openings[i].B), c))
                    .DefaultIfEmpty(-1).First();
                if (hit < 0)
                {
                    continue;
                }

                taken.Add(hit);
                matched++;
                var kind = plan.Openings[hit].Kind;
                typed += kind == o.Kind ? 1 : 0;
                Confusion[$"{kind}->{o.Kind}"] = Confusion.GetValueOrDefault($"{kind}->{o.Kind}") + 1;
                _ = kind switch { "door" => doorsFound++, "window" => windowsFound++, _ => openingsFound++ };
            }

            foreach (var m in truthMasks)
            {
                m.Dispose();
            }

            return new Score(plan.Name, plan.Style, plan.Rooms, good, rough, extra, ious.Count == 0 ? 0 : ious.Average(), cornerMm, cornersRight,
                plan.Openings.Count(o => o.Kind == "door"), doorsFound, plan.Openings.Count(o => o.Kind == "window"), windowsFound,
                openingsFound, plan.Openings.Count(o => o.Kind == "opening"), typed, matched, found.Openings.Count - matched, found.Ms);
        }

        /// <summary>The largest distance from a found corner to the true room's edge, in pixels.</summary>
        private static double CornerError(Mat truth, Point2f[] outline)
        {
            using var eroded = truth.Erode(Cv2.GetStructuringElement(MorphShapes.Rect, new Size(3, 3)));
            using var edge = new Mat();
            Cv2.Subtract(truth, eroded, edge);
            using var notEdge = new Mat();
            Cv2.BitwiseNot(edge, notEdge);
            using var dist = notEdge.DistanceTransform(DistanceTypes.L2, DistanceTransformMasks.Mask5);
            return outline.Max(p =>
            {
                var x = Math.Clamp((int)Math.Round(p.X), 0, truth.Width - 1);
                var y = Math.Clamp((int)Math.Round(p.Y), 0, truth.Height - 1);
                return (double)dist.At<float>(y, x);
            });
        }

        private static Point2f Mid(Point2f a, Point2f b) => new((a.X + b.X) / 2, (a.Y + b.Y) / 2);

        private static double Dist(Point2f a, Point2f b) => Math.Sqrt(((a.X - b.X) * (a.X - b.X)) + ((a.Y - b.Y) * (a.Y - b.Y)));
    }

    public static class Overlay
    {
        public static void Write(Mat grey, Recognition found, string path)
        {
            using var colour = grey.Channels() == 1 ? grey.CvtColor(ColorConversionCodes.GRAY2BGR) : grey.Clone();
            using var fill = colour.Clone();
            var rng = new Random(3);
            foreach (var room in found.Rooms)
            {
                var pts = room.Outline.Select(p => new Point((int)p.X, (int)p.Y)).ToArray();
                fill.FillPoly([pts], new Scalar(rng.Next(80, 255), rng.Next(80, 255), rng.Next(80, 255)));
            }

            Cv2.AddWeighted(colour, 0.6, fill, 0.4, 0, colour);
            foreach (var room in found.Rooms)
            {
                colour.Polylines([room.Outline.Select(p => new Point((int)p.X, (int)p.Y)).ToArray()], true, new Scalar(255, 0, 255), 2);
            }

            foreach (var o in found.Openings)
            {
                var c = o.Kind switch { "door" => new Scalar(0, 0, 255), "window" => new Scalar(255, 120, 0), _ => new Scalar(0, 180, 0) };
                colour.Line(new Point((int)o.A.X, (int)o.A.Y), new Point((int)o.B.X, (int)o.B.Y), c, 5);
            }

            Cv2.ImWrite(path, colour);
        }
    }
}
