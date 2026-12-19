using System.Diagnostics;
using OpenCvSharp;

namespace PlanSpike;

public sealed record FoundRoom(Point2f[] Outline, double AreaPx);

public sealed record FoundOpening(Point2f A, Point2f B, string Kind, int[] Rooms);

public sealed record Recognition(
    IReadOnlyList<FoundRoom> Rooms,
    IReadOnlyList<FoundOpening> Openings,
    double WallPx,
    double AngleDeg,
    string? Problem,
    double Ms,
    Mat? Debug);

/// <summary>
/// Classical recognition: walls are the thickest ink (found from how ink survives growing openings), door and window
/// gaps are bridged along each wall's line, rooms are the enclosed free spaces, squared up. Openings are told apart by
/// a swing arc (door), frame lines inside the gap (window), or neither (opening).
/// </summary>
public static class Recognizer
{
    public const int WorkingEdge = 2400;

    public static Recognition Run(Mat input, bool debug = false, double? mmPerPx = null)
    {
        var clock = Stopwatch.StartNew();
        using var grey = input.Channels() == 1 ? input.Clone() : input.CvtColor(ColorConversionCodes.BGR2GRAY);
        var scale = Math.Min(1.0, WorkingEdge / (double)Math.Max(grey.Width, grey.Height));
        using var small = scale < 1 ? grey.Resize(new Size(), scale, scale, InterpolationFlags.Area) : grey.Clone();

        // Ink by Otsu for walls, and a lighter threshold (half way to white) for thin lines, which a blur or a
        // downscale turns grey. Both after turning the plan square to the image.
        using var blurred = small.GaussianBlur(new Size(3, 3), 0);
        var ink = new Mat();
        var otsu = Cv2.Threshold(blurred, ink, 0, 255, ThresholdTypes.BinaryInv | ThresholdTypes.Otsu);
        var angle = DominantAngle(ink);
        using var rotation = Cv2.GetRotationMatrix2D(new Point2f(ink.Width / 2f, ink.Height / 2f), angle, 1);
        if (Math.Abs(angle) > 0.1)
        {
            Cv2.WarpAffine(blurred, blurred, rotation, blurred.Size(), InterpolationFlags.Linear, BorderTypes.Constant, Scalar.All(255));
            Cv2.Threshold(blurred, ink, otsu, 255, ThresholdTypes.BinaryInv);
        }

        using var lightInk = new Mat();
        Cv2.Threshold(blurred, lightInk, (otsu + 255) / 2, 255, ThresholdTypes.BinaryInv);
        // Hatching: fill the narrow cells between the light ink's lines (a downscale can fade hatch lines below
        // Otsu's threshold, which would merge the cells into one strip per wall).
        using var rawInk = ink.Clone();
        FillNarrowHoles(ink, 4);
        using var hatchInk = lightInk.Clone();
        FillNarrowHoles(hatchInk, 4);
        Cv2.BitwiseOr(hatchInk, ink, hatchInk);

        using var inverse = new Mat();
        Cv2.InvertAffineTransform(rotation, inverse);
        Point2f Back(double x, double y)
        {
            var px = Math.Abs(angle) > 0.1 ? (inverse.At<double>(0, 0) * x) + (inverse.At<double>(0, 1) * y) + inverse.At<double>(0, 2) : x;
            var py = Math.Abs(angle) > 0.1 ? (inverse.At<double>(1, 0) * x) + (inverse.At<double>(1, 1) * y) + inverse.At<double>(1, 2) : y;
            return new Point2f((float)(px / scale), (float)(py / scale));
        }

        // Two readings: walls drawn solid or hatched, and walls drawn as two lines (hollow), whose insides are
        // filled like hatch cells but up to a wall's half thickness. The reading whose rooms cover more wins.
        double? mm = mmPerPx is null ? null : mmPerPx / scale;
        using var hollowInk = lightInk.Clone();
        var widest = mm is null ? Math.Max(9, (int)(0.024 * Math.Max(small.Width, small.Height))) : (int)(400 / mm.Value);
        FillNarrowSpace(hollowInk, widest | 1);
        var solid = Detect(ink, rawInk, hatchInk, hollow: false);
        var hollow = Detect(hollowInk, hollowInk, hollowInk, hollow: true);
        ink.Dispose();
        double Cover(Recognition r) => r.Rooms.Sum(x => x.AreaPx);
        var best = Cover(hollow) > 1.15 * Cover(solid) ? hollow : solid;
        return best with { Ms = clock.Elapsed.TotalMilliseconds };

        Recognition Detect(Mat ink, Mat rawInk, Mat hatchInk, bool hollow)
        {
        // Wall thickness from runs of ink that keep their width; with the scale, only 60-400 mm is searched.
        var (thinPx, wallPx) = mm is null ? Thickness(ink) : Thickness(ink, (int)Math.Floor(60 / mm.Value), (int)Math.Ceiling(400 / mm.Value), thinnerShare: 0.2);
        if (wallPx < 3)
        {
            return new Recognition([], [], wallPx, angle, "The walls are too thin to tell from the text and lines.", clock.Elapsed.TotalMilliseconds, null);
        }

        var keep = Math.Clamp((int)Math.Round(0.7 * wallPx), thinPx + 1, wallPx);
        // Walls: thick ink as drawn, plus long pieces that are only thick once hatching is filled (filled letters
        // are thick too, but short).
        var walls = rawInk.MorphologyEx(MorphTypes.Open, Cv2.GetStructuringElement(MorphShapes.Rect, new Size(keep, keep)));
        using (var filledWalls = hatchInk.MorphologyEx(MorphTypes.Open, Cv2.GetStructuringElement(MorphShapes.Rect, new Size(keep, keep))))
        {
            // Only a hatched plan gains much wall from filling; elsewhere filling only thickens text.
            if (Cv2.CountNonZero(filledWalls) > 1.5 * Cv2.CountNonZero(walls))
            {
                DropSmall(filledWalls, 6 * wallPx);
                Cv2.BitwiseOr(walls, filledWalls, walls);
            }
        }
        DropSmall(walls, 2 * wallPx);
        if (hollow)
        {
            // Filling narrow space turns words into blocks; walls drawn as lines form one network.
            KeepNetwork(walls, 0.05);
        }

        using var wallsWide = walls.Dilate(Cv2.GetStructuringElement(MorphShapes.Rect, new Size(5, 5)));
        using var thin = new Mat();
        Cv2.Subtract(lightInk, wallsWide, thin);
        using var thinWide = thin.Dilate(Cv2.GetStructuringElement(MorphShapes.Ellipse, new Size(Math.Max(3, wallPx / 2 | 1), Math.Max(3, wallPx / 2 | 1))));

        // Each wall pixel is level or upright by its own run lengths along its row and column, so a thick outside
        // wall never joins the level walls into one shape. Gaps are walked row by row (and column by column) from
        // the end of a level (upright) wall to the next wall, and the walked pixels gathered into gap shapes.
        var doorPx = mm is null ? 11 * wallPx : (int)(1100 / mm.Value);
        var windowPx = mm is null ? 28 * wallPx : (int)(3000 / mm.Value);
        walls.GetArray(out byte[] wallData);
        thin.GetArray(out byte[] thinData);
        thinWide.GetArray(out byte[] thinWideData);
        var width = walls.Width;
        var height = walls.Height;
        var rowRun = new int[wallData.Length];
        var colRun = new int[wallData.Length];
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width;)
            {
                if (wallData[(y * width) + x] == 0) { x++; continue; }
                var e = x;
                while (e < width && wallData[(y * width) + e] != 0) e++;
                for (var k = x; k < e; k++) rowRun[(y * width) + k] = e - x;
                x = e;
            }
        }

        for (var x = 0; x < width; x++)
        {
            for (var y = 0; y < height;)
            {
                if (wallData[(y * width) + x] == 0) { y++; continue; }
                var e = y;
                while (e < height && wallData[(e * width) + x] != 0) e++;
                for (var k = y; k < e; k++) colRun[(k * width) + x] = e - y;
                y = e;
            }
        }

        var gaps = new List<(Rect Rect, Rect Gap, bool Horizontal)>();
        foreach (var isH in new[] { true, false })
        {
            using var bridge = new Mat(height, width, MatType.CV_8UC1, Scalar.All(0));
            var lines = isH ? height : width;
            var along = isH ? width : height;
            int Idx(int line, int p) => isH ? (line * width) + p : (p * width) + line;
            for (var line = 0; line < lines; line++)
            {
                var p = 0;
                while (p < along)
                {
                    // The end of a wall piece that runs this way.
                    if (wallData[Idx(line, p)] == 0) { p++; continue; }
                    var e = p;
                    while (e < along && wallData[Idx(line, e)] != 0) e++;
                    var endIdx = Idx(line, e - 1);
                    var runsThisWay = isH ? rowRun[endIdx] > colRun[endIdx] : colRun[endIdx] > rowRun[endIdx];
                    var thick = (isH ? colRun[endIdx] : rowRun[endIdx]) >= 0.6 * wallPx;
                    if (!runsThisWay || !thick || e >= along)
                    {
                        p = e;
                        continue;
                    }

                    var q = e;
                    while (q < along && q - e <= windowPx && wallData[Idx(line, q)] == 0) q++;
                    var d = q - e;
                    if (q < along && wallData[Idx(line, q)] != 0 && d >= 2)
                    {
                        var covered = 0;
                        for (var k = e; k < q; k++) covered += thinWideData[Idx(line, k)] != 0 ? 1 : 0;
                        var farIdx = Idx(line, q);
                        var inLine = isH ? rowRun[farIdx] > colRun[farIdx] : colRun[farIdx] > rowRun[farIdx];
                        var farThick = Math.Max(rowRun[farIdx], colRun[farIdx]) >= 0.6 * wallPx && Math.Min(rowRun[farIdx], colRun[farIdx]) >= 0.6 * wallPx;
                        if (farThick && (d <= doorPx || covered >= 0.7 * d || inLine))
                        {
                            for (var k = e; k < q; k++) bridge.Set(isH ? line : k, isH ? k : line, (byte)255);
                        }
                    }

                    p = q;
                }
            }

            // Gap shapes: walked pixels in bands at least half a wall thick.
            using var labels = new Mat();
            using var stats = new Mat();
            using var centroids = new Mat();
            var n = Cv2.ConnectedComponentsWithStats(bridge, labels, stats, centroids, PixelConnectivity.Connectivity8);
            for (var i = 1; i < n; i++)
            {
                var gap = new Rect(stats.At<int>(i, 0), stats.At<int>(i, 1), stats.At<int>(i, 2), stats.At<int>(i, 3));
                var across = isH ? gap.Height : gap.Width;
                if (across < Math.Max(2, wallPx / 2))
                {
                    continue;
                }

                // Two pixels into the walls at each end: wall ends are ragged by a pixel or two from row to row.
                var rect = isH ? new Rect(gap.X - 2, gap.Y, gap.Width + 4, gap.Height) : new Rect(gap.X, gap.Y - 2, gap.Width, gap.Height + 4);
                gaps.Add((rect, gap, isH));
            }
        }

        // Rooms: free space enclosed by walls and bridged gaps.
        using var closed = walls.Clone();
        foreach (var (rect, _, _) in gaps)
        {
            closed.Rectangle(rect, Scalar.All(255), -1);
        }

        using var free = new Mat();
        Cv2.BitwiseNot(closed, free);
        using var roomLabels = new Mat();
        using var roomStats = new Mat();
        using var roomCentroids = new Mat();
        var count = Cv2.ConnectedComponentsWithStats(free, roomLabels, roomStats, roomCentroids, PixelConnectivity.Connectivity4);
        var minArea = mm is null ? 49 * wallPx * wallPx : 1_000_000 / (mm.Value * mm.Value);
        var rooms = new List<FoundRoom>();
        var roomOf = new Dictionary<int, int>();
        for (var i = 1; i < count; i++)
        {
            var x = roomStats.At<int>(i, 0);
            var y = roomStats.At<int>(i, 1);
            var w = roomStats.At<int>(i, 2);
            var h = roomStats.At<int>(i, 3);
            var area = roomStats.At<int>(i, 4);
            if (x == 0 || y == 0 || x + w >= width || y + h >= height || area < minArea || Math.Min(w, h) < (mm is null ? 4 * wallPx : 600 / mm.Value))
            {
                continue;
            }

            using var mask = new Mat();
            Cv2.InRange(roomLabels, Scalar.All(i), Scalar.All(i), mask);
            Cv2.FindContours(mask, out var contours, out _, RetrievalModes.External, ContourApproximationModes.ApproxSimple);
            var contour = contours.OrderByDescending(c => Cv2.ContourArea(c)).First();
            var poly = Square(Cv2.ApproxPolyDP(contour, Math.Max(2, 0.4 * wallPx), true));
            roomOf[i] = rooms.Count;
            rooms.Add(new FoundRoom([.. poly.Select(p => Back(p.X, p.Y))], area / (scale * scale)));
        }

        // Openings: which rooms each gap joins, and what it is.
        roomLabels.GetArray(out int[] labelData);
        int Side(double x, double y)
        {
            var xi = (int)Math.Round(x);
            var yi = (int)Math.Round(y);
            if (xi < 0 || yi < 0 || xi >= width || yi >= height)
            {
                return -1;
            }

            var l = labelData[(yi * width) + xi];
            return l == 0 ? -2 : roomOf.TryGetValue(l, out var r) ? r : -1;
        }

        thinWide.GetArray(out byte[] arcData);
        var openings = new List<FoundOpening>();
        foreach (var (_, rect, isH) in gaps)
        {
            var reach = (isH ? rect.Height : rect.Width) / 2.0 + wallPx;
            var cx = rect.X + (rect.Width / 2.0);
            var cy = rect.Y + (rect.Height / 2.0);
            var sides = isH ? new[] { Side(cx, cy - reach), Side(cx, cy + reach) } : [Side(cx - reach, cy), Side(cx + reach, cy)];
            var joined = sides.Where(s => s >= 0).Distinct().ToArray();
            if (joined.Length == 0)
            {
                continue;
            }

            var (ax, ay, bx, by) = isH ? ((double)rect.X, cy, (double)rect.Right, cy) : (cx, (double)rect.Y, cx, (double)rect.Bottom);
            var kind = Arc(arcData, width, height, ax, ay, bx, by, isH) ? "door"
                : ThinCoverage(thinData, width, rect, isH) >= 0.7 ? "window"
                : "opening";
            openings.Add(new FoundOpening(Back(ax, ay), Back(bx, by), kind, joined));
        }

        Mat? debugImage = null;
        if (debug)
        {
            debugImage = new Mat();
            Cv2.Merge([walls, thin, closed], debugImage);
        }

        return new Recognition(rooms, openings, wallPx / scale, angle, rooms.Count == 0 ? "No enclosed rooms were found." : hollow ? "hollow" : null, clock.Elapsed.TotalMilliseconds, debugImage);
        }
    }

    /// <summary>Keeps ink pieces with at least <paramref name="share"/> of the largest piece's area.</summary>
    internal static void KeepNetwork(Mat mask, double share)
    {
        using var labels = new Mat();
        using var stats = new Mat();
        using var centroids = new Mat();
        var n = Cv2.ConnectedComponentsWithStats(mask, labels, stats, centroids, PixelConnectivity.Connectivity8);
        var largest = Enumerable.Range(1, Math.Max(0, n - 1)).Select(i => stats.At<int>(i, 4)).DefaultIfEmpty(0).Max();
        for (var i = 1; i < n; i++)
        {
            if (stats.At<int>(i, 4) < share * largest)
            {
                using var piece = new Mat();
                Cv2.InRange(labels, Scalar.All(i), Scalar.All(i), piece);
                mask.SetTo(Scalar.All(0), piece);
            }
        }
    }

    /// <summary>Fills free space narrower than <paramref name="size"/> pixels, enclosed or not: the inside of a wall drawn
    /// as two lines (often open at its doorways), window strips and letters.</summary>
    internal static void FillNarrowSpace(Mat ink, int size)
    {
        using var free = new Mat();
        Cv2.BitwiseNot(ink, free);
        using var wide = free.MorphologyEx(MorphTypes.Open, Cv2.GetStructuringElement(MorphShapes.Rect, new Size(size, size)));
        using var narrow = new Mat();
        Cv2.Subtract(free, wide, narrow);
        Cv2.BitwiseOr(ink, narrow, ink);
    }

    /// <summary>Removes ink pieces whose longer side is under <paramref name="size"/> pixels (bold text, symbols).</summary>
    internal static void DropSmall(Mat mask, int size)
    {
        using var labels = new Mat();
        using var stats = new Mat();
        using var centroids = new Mat();
        var n = Cv2.ConnectedComponentsWithStats(mask, labels, stats, centroids, PixelConnectivity.Connectivity8);
        for (var i = 1; i < n; i++)
        {
            if (Math.Max(stats.At<int>(i, 2), stats.At<int>(i, 3)) < size)
            {
                using var piece = new Mat();
                Cv2.InRange(labels, Scalar.All(i), Scalar.All(i), piece);
                mask.SetTo(Scalar.All(0), piece);
            }
        }
    }

    /// <summary>
    /// Fills enclosed free regions with no point more than <paramref name="reach"/> pixels from ink: the cells of
    /// hatched walls and the insides of letters. Rooms, furniture and the outside are wider and stay free.
    /// </summary>
    internal static void FillNarrowHoles(Mat ink, double reach, bool keepStrips = true)
    {
        using var free = new Mat();
        Cv2.BitwiseNot(ink, free);
        using var dist = free.DistanceTransform(DistanceTypes.L2, DistanceTransformMasks.Mask3);
        using var labels = new Mat();
        using var stats = new Mat();
        using var centroids = new Mat();
        var n = Cv2.ConnectedComponentsWithStats(free, labels, stats, centroids, PixelConnectivity.Connectivity4);
        labels.GetArray(out int[] labelData);
        dist.GetArray(out float[] distData);
        var wide = new bool[n];
        for (var i = 1; i < n; i++)
        {
            // A long level or upright strip is a window's frame, not a hatch cell or a letter.
            var w = stats.At<int>(i, 2);
            var h = stats.At<int>(i, 3);
            wide[i] = keepStrips && Math.Max(w, h) > 4 * Math.Min(w, h);
        }

        for (var i = 0; i < labelData.Length; i++)
        {
            if (distData[i] > reach)
            {
                wide[labelData[i]] = true;
            }
        }

        ink.GetArray(out byte[] inkData);
        for (var i = 0; i < labelData.Length; i++)
        {
            if (labelData[i] != 0 && !wide[labelData[i]])
            {
                inkData[i] = 255;
            }
        }

        ink.SetArray(inkData);
    }

    /// <summary>The plan's turn in degrees (folded to ±45), from the longest straight lines.</summary>
    private static double DominantAngle(Mat ink)
    {
        using var opened = ink.MorphologyEx(MorphTypes.Open, Cv2.GetStructuringElement(MorphShapes.Rect, new Size(3, 3)));
        var lines = Cv2.HoughLinesP(opened, 1, Math.PI / 720, 80, Math.Min(ink.Width, ink.Height) / 12.0, 3);
        if (lines.Length == 0)
        {
            return 0;
        }

        var weighted = lines
            .Select(l =>
            {
                var a = Math.Atan2(l.P2.Y - l.P1.Y, l.P2.X - l.P1.X) * 180 / Math.PI;
                a = ((a % 90) + 135) % 90 - 45;
                return (Angle: a, Length: l.Length());
            })
            .OrderBy(l => l.Angle)
            .ToList();
        var half = weighted.Sum(l => l.Length) / 2;
        var sum = 0.0;
        foreach (var l in weighted)
        {
            sum += l.Length;
            if (sum >= half)
            {
                return l.Angle;
            }
        }

        return 0;
    }

    /// <summary>(thin ink thickness, inside wall thickness) in pixels, from ink runs that keep their width (see the body).</summary>
    internal static (int Thin, int Wall) Thickness(Mat ink, int min = 3, int max = 199, double thinnerShare = 0.5)
    {
        // Widths of ink runs that keep the same width in the next row (or column): walls are long, so their width
        // repeats many times; text strokes and line crossings repeat a few times. Weighted by width (ink area).
        ink.GetArray(out byte[] data);
        var width = ink.Width;
        var height = ink.Height;
        var hist = new double[200];
        foreach (var isH in new[] { true, false })
        {
            var lines = isH ? height : width;
            var along = isH ? width : height;
            List<(int A, int B)>? previous = null;
            for (var line = 0; line < lines; line++)
            {
                var runs = new List<(int A, int B)>();
                for (var p = 0; p < along;)
                {
                    if (data[isH ? (line * width) + p : (p * width) + line] == 0) { p++; continue; }
                    var e = p;
                    while (e < along && data[isH ? (line * width) + e : (e * width) + line] != 0) e++;
                    runs.Add((p, e));
                    p = e;
                }

                if (previous is not null)
                {
                    var j = 0;
                    foreach (var (a, b) in runs)
                    {
                        while (j < previous.Count && previous[j].B < a - 1) j++;
                        if (j < previous.Count && Math.Abs(previous[j].A - a) <= 1 && Math.Abs(previous[j].B - b) <= 1 && b - a < hist.Length)
                        {
                            hist[b - a] += b - a;
                        }
                    }
                }

                previous = runs;
            }
        }

        min = Math.Max(3, min);
        max = Math.Min(hist.Length - 2, max);
        var biggest = hist.Skip(min).Take(max - min + 1).Max();
        if (biggest <= 0)
        {
            return (2, 0);
        }

        // Sum neighbours (a wall's width wobbles by a pixel) and take the thinnest strong peak: inside walls are
        // thinner than outside ones.
        var smooth = Enumerable.Range(0, hist.Length).Select(i => hist[i] + (i > 0 ? hist[i - 1] : 0) + (i + 1 < hist.Length ? hist[i + 1] : 0)).ToArray();
        var top = smooth.Skip(min).Take(max - min + 1).Max();
        var heaviest = Array.IndexOf(smooth, top, min);
        for (var k = Math.Max(min, (int)Math.Ceiling(0.25 * heaviest)); k < heaviest; k++)
        {
            if (smooth[k] >= smooth[k - 1] && smooth[k] >= smooth[k + 1] && smooth[k] >= thinnerShare * top)
            {
                return (2, k);
            }
        }

        return (2, heaviest);
    }

    private static double ThinCoverage(byte[] thin, int width, Rect rect, bool horizontal)
    {
        var along = horizontal ? rect.Width : rect.Height;
        var hits = 0;
        for (var i = 0; i < along; i++)
        {
            var found = false;
            var across = horizontal ? rect.Height : rect.Width;
            for (var j = 0; j < across && !found; j++)
            {
                var x = horizontal ? rect.X + i : rect.X + j;
                var y = horizontal ? rect.Y + j : rect.Y + i;
                found = thin[(y * width) + x] != 0;
            }

            hits += found ? 1 : 0;
        }

        return along == 0 ? 0 : hits / (double)along;
    }

    /// <summary>Whether a swing arc of the gap's width is drawn from either end, to either side.</summary>
    private static bool Arc(byte[] ink, int width, int height, double ax, double ay, double bx, double by, bool horizontal)
    {
        var r = horizontal ? bx - ax : by - ay;
        foreach (var hingeAtA in new[] { true, false })
        {
            foreach (var side in new[] { -1, 1 })
            {
                var hits = 0;
                var total = 0;
                for (var deg = 10; deg <= 80; deg += 5)
                {
                    var t = deg * Math.PI / 180;
                    var along = r * Math.Cos(t) * (hingeAtA ? 1 : -1);
                    var across = r * Math.Sin(t) * side;
                    var (hx, hy) = hingeAtA ? (ax, ay) : (bx, by);
                    var (x, y) = horizontal ? (hx + along, hy + across) : (hx + across, hy + along);
                    var xi = (int)Math.Round(x);
                    var yi = (int)Math.Round(y);
                    total++;
                    if (xi >= 0 && yi >= 0 && xi < width && yi < height && ink[(yi * width) + xi] != 0)
                    {
                        hits++;
                    }
                }

                if (hits >= 0.6 * total)
                {
                    return true;
                }
            }
        }

        return false;
    }

    private static double Overlap(Rect a, Rect b)
    {
        var i = a & b;
        return i.Width <= 0 || i.Height <= 0 ? 0 : i.Width * (double)i.Height / Math.Min(a.Width * (double)a.Height, b.Width * (double)b.Height);
    }

    /// <summary>Squares an outline: near-level and near-upright edges become level and upright, joined at their crossings.</summary>
    internal static Point2f[] Square(Point[] poly)
    {
        var n = poly.Length;
        if (n < 4)
        {
            return [.. poly.Select(p => new Point2f(p.X, p.Y))];
        }

        var tan = Math.Tan(12 * Math.PI / 180);
        var kinds = new char[n];
        for (var i = 0; i < n; i++)
        {
            var a = poly[i];
            var b = poly[(i + 1) % n];
            var dx = Math.Abs(b.X - a.X);
            var dy = Math.Abs(b.Y - a.Y);
            kinds[i] = dy <= tan * dx ? 'H' : dx <= tan * dy ? 'V' : 'D';
        }

        if (kinds.Contains('D'))
        {
            return [.. poly.Select(p => new Point2f(p.X, p.Y))];
        }

        // Runs of the same kind become one edge at its length-weighted level.
        var first = Enumerable.Range(0, n).First(i => kinds[i] != kinds[(i + n - 1) % n]);
        var edges = new List<(char Kind, double Level)>();
        var iEdge = first;
        do
        {
            var kind = kinds[iEdge];
            double sum = 0, weight = 0;
            while (kinds[iEdge] == kind)
            {
                var a = poly[iEdge];
                var b = poly[(iEdge + 1) % n];
                var len = Math.Max(1, Math.Abs(b.X - a.X) + Math.Abs(b.Y - a.Y));
                sum += (kind == 'H' ? (a.Y + b.Y) / 2.0 : (a.X + b.X) / 2.0) * len;
                weight += len;
                iEdge = (iEdge + 1) % n;
                if (iEdge == first)
                {
                    break;
                }
            }

            edges.Add((kind, sum / weight));
        }
        while (iEdge != first);

        var corners = new List<Point2f>();
        for (var i = 0; i < edges.Count; i++)
        {
            var e = edges[i];
            var next = edges[(i + 1) % edges.Count];
            if (e.Kind == next.Kind)
            {
                continue;
            }

            corners.Add(e.Kind == 'H' ? new Point2f((float)next.Level, (float)e.Level) : new Point2f((float)e.Level, (float)next.Level));
        }

        return [.. corners];
    }
}
