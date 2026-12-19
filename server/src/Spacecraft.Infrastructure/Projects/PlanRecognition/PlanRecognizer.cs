using OpenCvSharp;

namespace Spacecraft.Infrastructure.Projects.PlanRecognition;

/// <summary>An enclosed space found on a plan: its outline in working-image pixels, and its area in pixels.</summary>
internal sealed record RecognizedRoom(IReadOnlyList<Point2d> Outline, double AreaPx);

/// <summary>
/// A gap bridged in a wall: its ends (working-image pixels, along the wall's middle), what it is (<c>door</c>,
/// <c>window</c> or <c>opening</c>) and the rooms beside it (indexes into <see cref="PlanReading.Rooms"/>).
/// </summary>
internal sealed record RecognizedOpening(Point2d A, Point2d B, string Kind, IReadOnlyList<int> Rooms);

/// <summary>What was found. <see cref="Problem"/> says why nothing was (a code, not shown to users).</summary>
internal sealed record PlanReading(IReadOnlyList<RecognizedRoom> Rooms, IReadOnlyList<RecognizedOpening> Openings, double WallPx, string? Problem)
{
    public static PlanReading Nothing(string problem) => new([], [], 0, problem);
}

/// <summary>
/// Finds rooms, doors and windows on a floor-plan drawing (PLAN 22.3, ADR-154; the method and its measurements are in
/// docs/PHASE16-SPIKE.md). Classical image processing, no trained model:
/// <list type="number">
/// <item>ink by Otsu's threshold (walls) and a lighter one half way to white (thin lines a blur turns grey), after
/// turning the drawing square to the image;</item>
/// <item>the wall thickness from ink runs that keep their width from line to line, searched between 60 and 400 mm
/// at the user's scale;</item>
/// <item>two readings, walls drawn solid or hatched and walls drawn as two lines; the one whose rooms cover more of
/// the plan wins;</item>
/// <item>gaps walked along each wall's line and bridged: up to 1.1 m (doors), longer ones crossed by thin frame lines
/// (windows), and up to 3 m where the far side is the same wall carrying on (openings);</item>
/// <item>rooms are the enclosed free spaces of at least 1 m² and 0.6 m across, squared up when every side is nearly
/// level or upright;</item>
/// <item>each gap is a door when a swing arc of its width is drawn from either end, a window when thin lines cross
/// most of it, and an opening otherwise.</item>
/// </list>
/// Input is our own stored image already decoded by the hardened Magick.NET reader (no OpenCV decoder sees file bytes)
/// and cut to <see cref="WorkingEdge"/>. Every loop is bounded by the image's pixel count.
/// </summary>
internal static class PlanRecognizer
{
    /// <summary>The long edge the plan is read at: enough for 100 mm walls on a 20 m plan to be 10 px thick.</summary>
    public const int WorkingEdge = 2400;

    public const double MinWallMm = 60;
    public const double MaxWallMm = 400;
    public const double DoorMm = 1100;
    public const double LongGapMm = 3000;
    public const double MinRoomAreaMm2 = 1_000_000;
    public const double MinRoomSideMm = 600;

    /// <summary>How much wall of one thickness makes it the inside walls' thickness, however long the outside walls are.</summary>
    public const double InsideWallsMm = 2000;

    /// <summary>The widest run the thickness histogram counts, in pixels.</summary>
    private const int MaxRunPx = 199;

    /// <summary>
    /// The thinnest wall that can be told from text and lines, in pixels: lines drawn 1 or 2 px wide come out 3 or 4 px
    /// after the blur. A 100 mm wall is thinner than this only on a plan over about 50 m across.
    /// </summary>
    private const int MinWallPx = 5;

    public static PlanReading Read(byte[] grey, int width, int height, double mmPerPx, CancellationToken cancellationToken)
    {
        var (solid, hollow) = ReadBoth(grey, width, height, mmPerPx, cancellationToken);
        return Choose(solid, hollow);
    }

    /// <summary>The reading with walls drawn solid or hatched, and the one with walls drawn as two lines.</summary>
    internal static (PlanReading Solid, PlanReading Hollow) ReadBoth(byte[] grey, int width, int height, double mmPerPx, CancellationToken cancellationToken, Action<string, Mat>? look = null)
    {
        ArgumentNullException.ThrowIfNull(grey);
        if (width <= 0 || height <= 0 || (long)width * height != grey.Length)
        {
            throw new ArgumentException("The pixels don't match the image's size.", nameof(grey));
        }

        if (!double.IsFinite(mmPerPx) || mmPerPx <= 0)
        {
            throw new ArgumentOutOfRangeException(nameof(mmPerPx), "The scale must be a positive number.");
        }

        // At this scale walls would be thinner than a few pixels (a huge plan shrunk to the working size) or thicker
        // than the histogram counts (a small part of a plan blown up): nothing sensible can be read.
        var thinnestWall = (int)Math.Floor(MinWallMm / mmPerPx);
        var thickestWall = (int)Math.Ceiling(MaxWallMm / mmPerPx);
        if (thickestWall < MinWallPx)
        {
            return (PlanReading.Nothing("walls_too_thin_at_scale"), PlanReading.Nothing("walls_too_thin_at_scale"));
        }

        if (thinnestWall > MaxRunPx - 2)
        {
            return (PlanReading.Nothing("walls_too_thick_at_scale"), PlanReading.Nothing("walls_too_thick_at_scale"));
        }

        using var source = Mat.FromPixelData(height, width, MatType.CV_8UC1, grey);
        using var blurred = source.GaussianBlur(new Size(3, 3), 0);
        using var ink = new Mat();
        var otsu = Cv2.Threshold(blurred, ink, 0, 255, ThresholdTypes.BinaryInv | ThresholdTypes.Otsu);
        var angle = DominantAngle(ink);
        var turned = Math.Abs(angle) > 0.1;
        using var rotation = Cv2.GetRotationMatrix2D(new Point2f(width / 2f, height / 2f), angle, 1);
        if (turned)
        {
            Cv2.WarpAffine(blurred, blurred, rotation, blurred.Size(), InterpolationFlags.Linear, BorderTypes.Constant, Scalar.All(255));
            Cv2.Threshold(blurred, ink, otsu, 255, ThresholdTypes.BinaryInv);
        }

        cancellationToken.ThrowIfCancellationRequested();
        using var lightInk = new Mat();
        Cv2.Threshold(blurred, lightInk, (otsu + 255) / 2, 255, ThresholdTypes.BinaryInv);

        // Hatching: fill the narrow cells between the lines (in the light ink too, as a downscale can fade hatch
        // lines below Otsu's threshold and merge the cells into one strip per wall).
        using var rawInk = ink.Clone();
        FillNarrowHoles(ink, 4);
        using var hatchInk = lightInk.Clone();
        FillNarrowHoles(hatchInk, 4);
        Cv2.BitwiseOr(hatchInk, ink, hatchInk);

        using var inverse = new Mat();
        Cv2.InvertAffineTransform(rotation, inverse);
        var m = new double[6];
        for (var i = 0; i < 6; i++)
        {
            m[i] = inverse.At<double>(i / 3, i % 3);
        }

        Point2d Back(double x, double y) =>
            turned ? new Point2d((m[0] * x) + (m[1] * y) + m[2], (m[3] * x) + (m[4] * y) + m[5]) : new Point2d(x, y);

        cancellationToken.ThrowIfCancellationRequested();

        // Walls drawn as two lines: their insides are filled like hatch cells, up to the thickest wall.
        using var hollowInk = lightInk.Clone();
        FillNarrowSpace(hollowInk, Math.Min(thickestWall, MaxRunPx) | 1);
        var scale = new Scale(mmPerPx, thinnestWall, Math.Min(thickestWall, MaxRunPx - 1));
        var solid = Detect(new Layers(ink, ink, rawInk, hatchInk, lightInk), hollow: false, scale, Back, cancellationToken, look);
        var hollow = Detect(new Layers(hollowInk, hollowInk, hollowInk, hollowInk, lightInk), hollow: true, scale, Back, cancellationToken, look);
        return (solid, hollow);
    }

    /// <summary>The reading whose rooms cover more of the plan, with the two-line reading needing a clear lead.</summary>
    internal static PlanReading Choose(PlanReading solid, PlanReading hollow)
    {
        return Cover(hollow) > 1.15 * Cover(solid) ? hollow : solid;

        static double Cover(PlanReading r) => r.Rooms.Sum(x => x.AreaPx);
    }

    /// <summary>The ink each step reads: thickness, (filled) ink, ink as drawn, hatch-filled light ink, and thin lines.</summary>
    private sealed record Layers(Mat ThicknessInk, Mat Ink, Mat RawInk, Mat HatchInk, Mat LightInk);

    private sealed record Scale(double MmPerPx, int ThinnestWallPx, int ThickestWallPx);

    /// <summary>One reading. <paramref name="look"/> (tests only) is shown the walls and the closed plan.</summary>
    private static PlanReading Detect(Layers layers, bool hollow, Scale scale, Func<double, double, Point2d> back, CancellationToken cancellationToken, Action<string, Mat>? look = null)
    {
        var mm = scale.MmPerPx;

        // In the two-line reading, filled strips (furniture against a wall, cupboards) also make thinner peaks, so
        // only a share of the heaviest counts there.
        var (thinPx, wallPx) = Thickness(layers.ThicknessInk, scale.ThinnestWallPx, scale.ThickestWallPx, thinnerShare: 0.2,
            thinnerLengthPx: hollow ? double.PositiveInfinity : InsideWallsMm / mm);
        if (wallPx < MinWallPx)
        {
            return PlanReading.Nothing("no_walls");
        }

        // Walls: thick ink as drawn, plus long pieces that are only thick once hatching is filled (filled letters
        // are thick too, but short).
        var keep = Math.Clamp((int)Math.Round(0.7 * wallPx), thinPx + 1, wallPx);
        using var square = Cv2.GetStructuringElement(MorphShapes.Rect, new Size(keep, keep));
        using var walls = layers.RawInk.MorphologyEx(MorphTypes.Open, square);
        using (var filledWalls = layers.HatchInk.MorphologyEx(MorphTypes.Open, square))
        {
            // Only a hatched plan gains much wall from filling; elsewhere filling only thickens text.
            if (Cv2.CountNonZero(filledWalls) > 1.5 * Cv2.CountNonZero(walls))
            {
                DropSmall(filledWalls, 6 * wallPx);
                Cv2.BitwiseOr(walls, filledWalls, walls);
            }
        }

        DropSmall(walls, 2 * wallPx);

        cancellationToken.ThrowIfCancellationRequested();
        using var five = Cv2.GetStructuringElement(MorphShapes.Rect, new Size(5, 5));
        using var wallsWide = walls.Dilate(five);
        using var thin = new Mat();
        Cv2.Subtract(layers.LightInk, wallsWide, thin);
        var reach = Math.Max(3, (wallPx / 2) | 1);
        using var round = Cv2.GetStructuringElement(MorphShapes.Ellipse, new Size(reach, reach));
        using var thinWide = thin.Dilate(round);

        walls.GetArray(out byte[] wallData);
        thin.GetArray(out byte[] thinData);
        thinWide.GetArray(out byte[] thinWideData);
        var width = walls.Width;
        var height = walls.Height;
        var gaps = Gaps(wallData, thinWideData, width, height, wallPx, (int)(DoorMm / mm), (int)(LongGapMm / mm), cancellationToken);

        // Rooms: free space enclosed by walls and bridged gaps.
        cancellationToken.ThrowIfCancellationRequested();
        using var closed = walls.Clone();
        foreach (var gap in gaps)
        {
            closed.Rectangle(gap.Closing, Scalar.All(255), -1);
        }

        if (hollow)
        {
            // Filling narrow space turns words into blocks; walls drawn as lines form one network once their doorways
            // are bridged (before that, a wall between two doors stands on its own, as small as a word).
            KeepNetwork(closed, 0.05);
        }

        look?.Invoke(hollow ? "hollow-ink" : "solid-ink", layers.Ink);
        look?.Invoke(hollow ? "hollow-closed" : "solid-closed", closed);
        using var free = new Mat();
        Cv2.BitwiseNot(closed, free);
        using var roomLabels = new Mat();
        using var roomStats = new Mat();
        using var roomCentroids = new Mat();
        var count = Cv2.ConnectedComponentsWithStats(free, roomLabels, roomStats, roomCentroids, PixelConnectivity.Connectivity4);
        var minArea = MinRoomAreaMm2 / (mm * mm);
        var minSide = MinRoomSideMm / mm;
        var rooms = new List<RecognizedRoom>();
        var roomOf = new Dictionary<int, int>();
        using var mask = new Mat();
        for (var i = 1; i < count; i++)
        {
            var x = roomStats.At<int>(i, 0);
            var y = roomStats.At<int>(i, 1);
            var w = roomStats.At<int>(i, 2);
            var h = roomStats.At<int>(i, 3);
            var area = roomStats.At<int>(i, 4);
            if (x == 0 || y == 0 || x + w >= width || y + h >= height || area < minArea || Math.Min(w, h) < minSide)
            {
                continue;
            }

            cancellationToken.ThrowIfCancellationRequested();
            Cv2.InRange(roomLabels, Scalar.All(i), Scalar.All(i), mask);
            Cv2.FindContours(mask, out var contours, out _, RetrievalModes.External, ContourApproximationModes.ApproxSimple);
            if (contours.Length == 0)
            {
                continue;
            }

            var outline = Outline(contours.MaxBy(c => Cv2.ContourArea(c))!, wallPx);
            if (outline is null)
            {
                continue;
            }

            roomOf[i] = rooms.Count;
            rooms.Add(new RecognizedRoom([.. outline.Select(p => back(p.X, p.Y))], area));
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

            return roomOf.TryGetValue(labelData[(yi * width) + xi], out var r) ? r : -1;
        }

        var openings = new List<RecognizedOpening>();
        foreach (var gap in gaps)
        {
            var rect = gap.Walked;
            var isH = gap.Horizontal;
            var away = ((isH ? rect.Height : rect.Width) / 2.0) + wallPx;
            var cx = rect.X + (rect.Width / 2.0);
            var cy = rect.Y + (rect.Height / 2.0);
            int[] sides = isH ? [Side(cx, cy - away), Side(cx, cy + away)] : [Side(cx - away, cy), Side(cx + away, cy)];
            var joined = sides.Where(s => s >= 0).Distinct().ToArray();
            if (joined.Length == 0)
            {
                continue;
            }

            var (ax, ay, bx, by) = isH ? ((double)rect.X, cy, (double)rect.Right, cy) : (cx, (double)rect.Y, cx, (double)rect.Bottom);
            var kind = Arc(thinWideData, width, height, ax, ay, bx, by, isH) ? "door"
                : ThinCoverage(thinData, width, rect, isH) >= 0.7 ? "window"
                : "opening";
            openings.Add(new RecognizedOpening(back(ax, ay), back(bx, by), kind, joined));
        }

        return new PlanReading(rooms, openings, wallPx, rooms.Count == 0 ? "no_enclosed_rooms" : null);
    }

    /// <summary>A gap: the walked pixels' bounds, the rectangle that closes it (two pixels into each wall end, as
    /// wall ends are ragged by a pixel or two), and which way its wall runs.</summary>
    private sealed record Gap(Rect Walked, Rect Closing, bool Horizontal);

    /// <summary>
    /// Gaps walked line by line from the end of a wall piece running that way to the next wall. Each wall pixel is
    /// level or upright by its own run lengths along its row and column, so a thick outside wall never joins the level
    /// walls into one shape. Both ends must be wall-thick, so text and furniture lines don't bridge rooms.
    /// </summary>
    private static List<Gap> Gaps(byte[] wallData, byte[] thinWideData, int width, int height, int wallPx, int doorPx, int longGapPx, CancellationToken cancellationToken)
    {
        var rowRun = new int[wallData.Length];
        var colRun = new int[wallData.Length];
        for (var y = 0; y < height; y++)
        {
            var x = 0;
            while (x < width)
            {
                if (wallData[(y * width) + x] == 0)
                {
                    x++;
                    continue;
                }

                var e = x;
                while (e < width && wallData[(y * width) + e] != 0)
                {
                    e++;
                }

                Array.Fill(rowRun, e - x, (y * width) + x, e - x);
                x = e;
            }
        }

        for (var x = 0; x < width; x++)
        {
            var y = 0;
            while (y < height)
            {
                if (wallData[(y * width) + x] == 0)
                {
                    y++;
                    continue;
                }

                var e = y;
                while (e < height && wallData[(e * width) + x] != 0)
                {
                    e++;
                }

                for (var k = y; k < e; k++)
                {
                    colRun[(k * width) + x] = e - y;
                }

                y = e;
            }
        }

        var gaps = new List<Gap>();
        var bridge = new byte[wallData.Length];
        foreach (var isH in new[] { true, false })
        {
            cancellationToken.ThrowIfCancellationRequested();
            Array.Clear(bridge);
            var lines = isH ? height : width;
            var along = isH ? width : height;
            int Idx(int line, int p) => isH ? (line * width) + p : (p * width) + line;
            bool RunsThisWay(int i) => isH ? rowRun[i] > colRun[i] : colRun[i] > rowRun[i];
            for (var line = 0; line < lines; line++)
            {
                var p = 0;
                while (p < along)
                {
                    if (wallData[Idx(line, p)] == 0)
                    {
                        p++;
                        continue;
                    }

                    var e = p;
                    while (e < along && wallData[Idx(line, e)] != 0)
                    {
                        e++;
                    }

                    var end = Idx(line, e - 1);
                    var thick = (isH ? colRun[end] : rowRun[end]) >= 0.6 * wallPx;
                    if (!RunsThisWay(end) || !thick || e >= along)
                    {
                        p = e;
                        continue;
                    }

                    var q = e;
                    while (q < along && q - e <= longGapPx && wallData[Idx(line, q)] == 0)
                    {
                        q++;
                    }

                    var d = q - e;
                    if (q < along && wallData[Idx(line, q)] != 0 && d >= 2)
                    {
                        var covered = 0;
                        for (var k = e; k < q; k++)
                        {
                            covered += thinWideData[Idx(line, k)] != 0 ? 1 : 0;
                        }

                        var far = Idx(line, q);
                        var farThick = Math.Min(rowRun[far], colRun[far]) >= 0.6 * wallPx;
                        if (farThick && (d <= doorPx || covered >= 0.7 * d || RunsThisWay(far)))
                        {
                            for (var k = e; k < q; k++)
                            {
                                bridge[Idx(line, k)] = 255;
                            }
                        }
                    }

                    p = q;
                }
            }

            // Gap shapes: walked pixels in bands at least half a wall across.
            using var bridgeMat = Mat.FromPixelData(height, width, MatType.CV_8UC1, bridge);
            using var labels = new Mat();
            using var stats = new Mat();
            using var centroids = new Mat();
            var n = Cv2.ConnectedComponentsWithStats(bridgeMat, labels, stats, centroids, PixelConnectivity.Connectivity8);
            for (var i = 1; i < n; i++)
            {
                var gap = new Rect(stats.At<int>(i, 0), stats.At<int>(i, 1), stats.At<int>(i, 2), stats.At<int>(i, 3));
                if ((isH ? gap.Height : gap.Width) < Math.Max(2, wallPx / 2))
                {
                    continue;
                }

                var closing = isH ? new Rect(gap.X - 2, gap.Y, gap.Width + 4, gap.Height) : new Rect(gap.X, gap.Y - 2, gap.Width, gap.Height + 4);
                gaps.Add(new Gap(gap, closing, isH));
            }
        }

        return gaps;
    }

    /// <summary>A room's outline from its contour: simplified, squared, and within the corner limit; null when it can't be.</summary>
    private static Point2d[]? Outline(Point[] contour, int wallPx)
    {
        var tolerance = Math.Max(2, 0.4 * wallPx);
        for (var attempt = 0; attempt < 4; attempt++, tolerance *= 2)
        {
            var poly = Square(Cv2.ApproxPolyDP(contour, tolerance, true));
            if (poly.Length >= 3 && poly.Length <= Domain.Geometry.RoomGeometryLimits.MaxCorners)
            {
                return poly;
            }
        }

        return null;
    }

    /// <summary>Removes pieces with less than <paramref name="share"/> of the largest piece's area.</summary>
    internal static void KeepNetwork(Mat mask, double share)
    {
        using var labels = new Mat();
        using var stats = new Mat();
        using var centroids = new Mat();
        var n = Cv2.ConnectedComponentsWithStats(mask, labels, stats, centroids, PixelConnectivity.Connectivity8);
        var largest = 0;
        for (var i = 1; i < n; i++)
        {
            largest = Math.Max(largest, stats.At<int>(i, 4));
        }

        var drop = new bool[n];
        for (var i = 1; i < n; i++)
        {
            drop[i] = stats.At<int>(i, 4) < share * largest;
        }

        Clear(mask, labels, drop);
    }

    /// <summary>Removes pieces whose longer side is under <paramref name="size"/> pixels (bold text, symbols).</summary>
    internal static void DropSmall(Mat mask, int size)
    {
        using var labels = new Mat();
        using var stats = new Mat();
        using var centroids = new Mat();
        var n = Cv2.ConnectedComponentsWithStats(mask, labels, stats, centroids, PixelConnectivity.Connectivity8);
        var drop = new bool[n];
        for (var i = 1; i < n; i++)
        {
            drop[i] = Math.Max(stats.At<int>(i, 2), stats.At<int>(i, 3)) < size;
        }

        Clear(mask, labels, drop);
    }

    private static void Clear(Mat mask, Mat labels, bool[] drop)
    {
        if (!drop.Contains(true))
        {
            return;
        }

        labels.GetArray(out int[] labelData);
        mask.GetArray(out byte[] data);
        for (var i = 0; i < data.Length; i++)
        {
            if (drop[labelData[i]])
            {
                data[i] = 0;
            }
        }

        mask.SetArray(data);
    }

    /// <summary>Fills free space narrower than <paramref name="size"/> pixels, enclosed or not: the inside of a wall drawn
    /// as two lines (often open at its doorways), window strips and letters.</summary>
    internal static void FillNarrowSpace(Mat ink, int size)
    {
        using var free = new Mat();
        Cv2.BitwiseNot(ink, free);
        using var element = Cv2.GetStructuringElement(MorphShapes.Rect, new Size(size, size));
        using var wide = free.MorphologyEx(MorphTypes.Open, element);
        using var narrow = new Mat();
        Cv2.Subtract(free, wide, narrow);
        Cv2.BitwiseOr(ink, narrow, ink);
    }

    /// <summary>
    /// Fills enclosed free regions with no point more than <paramref name="reach"/> pixels from ink: the cells of
    /// hatched walls and the insides of letters. Rooms, furniture and the outside are wider and stay free; so do long
    /// level or upright strips, which are a window's frame.
    /// </summary>
    internal static void FillNarrowHoles(Mat ink, double reach)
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
            var w = stats.At<int>(i, 2);
            var h = stats.At<int>(i, 3);
            wide[i] = Math.Max(w, h) > 4 * Math.Min(w, h);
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

    /// <summary>The drawing's turn in degrees (folded to ±45), the length-weighted median of its longest straight lines.</summary>
    private static double DominantAngle(Mat ink)
    {
        using var element = Cv2.GetStructuringElement(MorphShapes.Rect, new Size(3, 3));
        using var opened = ink.MorphologyEx(MorphTypes.Open, element);
        var lines = Cv2.HoughLinesP(opened, 1, Math.PI / 720, 80, Math.Min(ink.Width, ink.Height) / 12.0, 3);
        if (lines.Length == 0)
        {
            return 0;
        }

        var weighted = lines
            .Select(l =>
            {
                var a = Math.Atan2(l.P2.Y - l.P1.Y, l.P2.X - l.P1.X) * 180 / Math.PI;
                return (Angle: (((a % 90) + 135) % 90) - 45, Length: l.Length());
            })
            .OrderBy(l => l.Angle)
            .ToList();
        var half = weighted.Sum(l => l.Length) / 2;
        var sum = 0.0;
        foreach (var (lineAngle, length) in weighted)
        {
            sum += length;
            if (sum >= half)
            {
                return lineAngle;
            }
        }

        return 0;
    }

    /// <summary>
    /// (thin ink, wall) thickness in pixels. Widths of ink runs that keep the same width in the next row (or column),
    /// weighted by width: walls are long, so their width repeats many times; text strokes and crossings a few times.
    /// The heaviest width between <paramref name="min"/> and <paramref name="max"/> wins, unless a thinner peak comes
    /// first (inside walls are thinner than outside ones) with at least <paramref name="thinnerShare"/> of its weight
    /// or standing for at least <paramref name="thinnerLengthPx"/> of wall: a run of width t repeated along L pixels
    /// weighs t × L, so a plan with few inside walls (a flat, two rooms) still has them found.
    /// </summary>
    internal static (int Thin, int Wall) Thickness(Mat ink, int min, int max, double thinnerShare, double thinnerLengthPx) =>
        PickThickness(RunHistogram(ink), min, max, thinnerShare, thinnerLengthPx);

    /// <summary>Ink-run widths that repeat in the next row (column), weighted by width; index is the width in pixels.</summary>
    internal static double[] RunHistogram(Mat ink)
    {
        ink.GetArray(out byte[] data);
        var width = ink.Width;
        var height = ink.Height;
        var hist = new double[MaxRunPx + 1];
        var runs = new List<(int A, int B)>();
        var previous = new List<(int A, int B)>();
        foreach (var isH in new[] { true, false })
        {
            var lines = isH ? height : width;
            var along = isH ? width : height;
            previous.Clear();
            for (var line = 0; line < lines; line++)
            {
                runs.Clear();
                var p = 0;
                while (p < along)
                {
                    if (data[isH ? (line * width) + p : (p * width) + line] == 0)
                    {
                        p++;
                        continue;
                    }

                    var e = p;
                    while (e < along && data[isH ? (line * width) + e : (e * width) + line] != 0)
                    {
                        e++;
                    }

                    runs.Add((p, e));
                    p = e;
                }

                var j = 0;
                foreach (var (a, b) in runs)
                {
                    while (j < previous.Count && previous[j].B < a - 1)
                    {
                        j++;
                    }

                    if (j < previous.Count && Math.Abs(previous[j].A - a) <= 1 && Math.Abs(previous[j].B - b) <= 1 && b - a < hist.Length)
                    {
                        hist[b - a] += b - a;
                    }
                }

                (previous, runs) = (runs, previous);
            }
        }

        return hist;
    }

    internal static (int Thin, int Wall) PickThickness(double[] hist, int min, int max, double thinnerShare, double thinnerLengthPx)
    {
        min = Math.Max(MinWallPx, min);
        max = Math.Min(hist.Length - 2, max);
        if (max < min)
        {
            return (2, 0);
        }

        // Neighbours summed, as a wall's width wobbles by a pixel.
        var smooth = new double[hist.Length];
        for (var i = 0; i < hist.Length; i++)
        {
            smooth[i] = hist[i] + (i > 0 ? hist[i - 1] : 0) + (i + 1 < hist.Length ? hist[i + 1] : 0);
        }

        var heaviest = min;
        for (var i = min; i <= max; i++)
        {
            if (smooth[i] > smooth[heaviest])
            {
                heaviest = i;
            }
        }

        var top = smooth[heaviest];
        if (top <= 0)
        {
            return (2, 0);
        }

        for (var k = Math.Max(min, (int)Math.Ceiling(0.25 * heaviest)); k < heaviest; k++)
        {
            if (smooth[k] >= smooth[k - 1] && smooth[k] >= smooth[k + 1] && (smooth[k] >= thinnerShare * top || smooth[k] / k >= thinnerLengthPx))
            {
                return (2, k);
            }
        }

        return (2, heaviest);
    }

    /// <summary>The share of the gap's length crossed by thin lines (a window's frame).</summary>
    private static double ThinCoverage(byte[] thin, int width, Rect rect, bool horizontal)
    {
        var along = horizontal ? rect.Width : rect.Height;
        var across = horizontal ? rect.Height : rect.Width;
        var hits = 0;
        for (var i = 0; i < along; i++)
        {
            for (var j = 0; j < across; j++)
            {
                var x = horizontal ? rect.X + i : rect.X + j;
                var y = horizontal ? rect.Y + j : rect.Y + i;
                if (thin[(y * width) + x] != 0)
                {
                    hits++;
                    break;
                }
            }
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
                    var acrossBy = r * Math.Sin(t) * side;
                    var (hx, hy) = hingeAtA ? (ax, ay) : (bx, by);
                    var (x, y) = horizontal ? (hx + along, hy + acrossBy) : (hx + acrossBy, hy + along);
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

    /// <summary>
    /// Squares an outline: when every side is within 12° of level or upright, runs of level (upright) sides become one
    /// side at their length-weighted level, joined where they cross. Outlines with slanted sides are kept as they are.
    /// </summary>
    internal static Point2d[] Square(Point[] poly)
    {
        var n = poly.Length;
        var asIs = poly.Select(p => new Point2d(p.X, p.Y)).ToArray();
        if (n < 4)
        {
            return asIs;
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

        // A side whose kind differs from the one before it starts a run; none means every side is the same kind.
        var first = Enumerable.Range(0, n).FirstOrDefault(i => kinds[i] != kinds[(i + n - 1) % n], -1);
        if (kinds.Contains('D') || first < 0)
        {
            return asIs;
        }

        var edges = new List<(char Kind, double Level)>();
        var index = first;
        do
        {
            var kind = kinds[index];
            double sum = 0;
            double weight = 0;
            while (kinds[index] == kind)
            {
                var a = poly[index];
                var b = poly[(index + 1) % n];
                var length = Math.Max(1, Math.Abs(b.X - a.X) + Math.Abs(b.Y - a.Y));
                sum += (kind == 'H' ? (a.Y + b.Y) / 2.0 : (a.X + b.X) / 2.0) * length;
                weight += length;
                index = (index + 1) % n;
                if (index == first)
                {
                    break;
                }
            }

            edges.Add((kind, sum / weight));
        }
        while (index != first);

        var corners = new List<Point2d>();
        for (var i = 0; i < edges.Count; i++)
        {
            var e = edges[i];
            var next = edges[(i + 1) % edges.Count];
            if (e.Kind != next.Kind)
            {
                corners.Add(e.Kind == 'H' ? new Point2d(next.Level, e.Level) : new Point2d(e.Level, next.Level));
            }
        }

        return [.. corners];
    }
}
