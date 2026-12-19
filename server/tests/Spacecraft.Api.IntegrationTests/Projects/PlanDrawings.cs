using OpenCvSharp;
using CvScalar = OpenCvSharp.Scalar;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>An opening in the truth: its two ends in image pixels (along the wall's middle) and its kind.</summary>
public sealed record DrawnOpening(Point2d A, Point2d B, string Kind);

/// <summary>A drawn plan: the grey image, a label map (room i at its free floor, 0 elsewhere), and the openings.</summary>
public sealed record DrawnPlan(Mat Image, Mat Labels, int Rooms, IReadOnlyList<DrawnOpening> Openings, double MmPerPx, int InsideWallMm, int OutsideWallMm) : IDisposable
{
    public void Dispose()
    {
        Image.Dispose();
        Labels.Dispose();
    }
}

/// <summary>
/// House plans drawn for the recognizer's tests (as in docs/PHASE16-SPIKE.md): rooms are groups of cells on a grid,
/// walls run between cells of different rooms, with doors (gap, leaf and swing arc), openings (gap) and windows (gap
/// with frame lines), plus room names, sizes, furniture and dimension lines the recognizer must ignore. Styles:
/// <c>solid</c>, <c>grey</c> (filled, outlined), <c>hatched</c>, <c>outline</c> (walls as two lines) and
/// <c>scanned</c> (solid, turned up to 2°, blurred, noisy, saved as a poor JPEG).
/// </summary>
public static class PlanDrawings
{
    public static readonly string[] Styles = ["solid", "grey", "hatched", "outline", "scanned"];

    private static readonly string[] Names = ["LOUNGE", "KITCHEN", "BED 1", "BED 2", "BATH", "STUDY", "DINING", "HALL", "WC", "BED 3", "LAUNDRY", "STORE"];

    private sealed record Edge(double X1, double Y1, double X2, double Y2, int Thickness, int A, int B)
    {
        public bool Level => Y1 == Y2;

        public double Length => Math.Abs(X2 - X1) + Math.Abs(Y2 - Y1);
    }

    /// <summary>The drawing as a PNG file, to upload.</summary>
    public static byte[] Png(this DrawnPlan plan)
    {
        ArgumentNullException.ThrowIfNull(plan);
        Cv2.ImEncode(".png", plan.Image, out var png);
        return png;
    }

    /// <summary>A white page with nothing drawn on it, as a PNG file.</summary>
    public static byte[] BlankPng(int width = 800, int height = 600)
    {
        using var blank = new Mat(height, width, MatType.CV_8UC1, CvScalar.All(255));
        Cv2.ImEncode(".png", blank, out var png);
        return png;
    }

    public static DrawnPlan House(int seed, string style)
    {
        var rng = new Random(seed);
        var cols = Enumerable.Range(0, rng.Next(3, 6)).Select(_ => rng.Next(25, 51) * 100).ToArray();
        var rows = Enumerable.Range(0, rng.Next(2, 5)).Select(_ => rng.Next(25, 46) * 100).ToArray();
        var room = Rooms(rng, rows.Length, cols.Length, out var count);
        var mmPerPx = 6 + (rng.NextDouble() * 8);
        var inside = new[] { 100, 115, 150 }[rng.Next(3)];
        var outsideWall = new[] { 200, 230, 300 }[rng.Next(3)];
        return Draw(rng, style, cols, rows, room, count, mmPerPx, inside, outsideWall);
    }

    /// <summary>Two rooms side by side (4 × 3.5 m and 3 × 3.5 m) with a door between them, solid walls, at 10 mm a pixel.</summary>
    public static DrawnPlan TwoRooms(int seed = 1) =>
        Draw(new Random(seed), "solid", [4000, 3000], [3500], new[,] { { 1, 2 } }, 2, 10, 110, 230, doorsOnly: true);

    private static int[,] Rooms(Random rng, int nr, int nc, out int count)
    {
        // One room per cell, a corner cut for an L-shaped house, then some neighbours merged.
        var room = new int[nr, nc];
        var id = 1;
        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                room[r, c] = id++;
            }
        }

        if (rng.NextDouble() < 0.4)
        {
            room[rng.Next(2) == 0 ? 0 : nr - 1, rng.Next(2) == 0 ? 0 : nc - 1] = 0;
        }

        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                if (room[r, c] == 0 || rng.NextDouble() > 0.22)
                {
                    continue;
                }

                var (rr, cc) = rng.Next(2) == 0 ? (r, c + 1) : (r + 1, c);
                if (rr < nr && cc < nc && room[rr, cc] != 0)
                {
                    var from = room[rr, cc];
                    var to = room[r, c];
                    for (var y = 0; y < nr; y++)
                    {
                        for (var x = 0; x < nc; x++)
                        {
                            room[y, x] = room[y, x] == from ? to : room[y, x];
                        }
                    }
                }
            }
        }

        var ids = new Dictionary<int, int>();
        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                if (room[r, c] != 0)
                {
                    if (!ids.TryGetValue(room[r, c], out var n))
                    {
                        n = ids[room[r, c]] = ids.Count + 1;
                    }

                    room[r, c] = n;
                }
            }
        }

        count = ids.Count;
        return room;
    }

    private static DrawnPlan Draw(Random rng, string style, int[] cols, int[] rows, int[,] room, int count, double mmPerPx, int inside, int outsideWall, bool doorsOnly = false)
    {
        var nc = cols.Length;
        var nr = rows.Length;
        const int marginMm = 2500;
        var xs = new double[nc + 1];
        var ys = new double[nr + 1];
        for (var c = 0; c < nc; c++)
        {
            xs[c + 1] = xs[c] + cols[c];
        }

        for (var r = 0; r < nr; r++)
        {
            ys[r + 1] = ys[r] + rows[r];
        }

        int Px(double mm) => (int)Math.Round((mm + marginMm) / mmPerPx);
        var width = Px(xs[nc] + marginMm);
        var height = Px(ys[nr] + marginMm);
        var image = new Mat(height, width, MatType.CV_8UC1, CvScalar.All(255));
        var labels = new Mat(height, width, MatType.CV_16UC1, CvScalar.All(0));
        using var wallsTruth = new Mat(height, width, MatType.CV_8UC1, CvScalar.All(0));
        using var wallsDrawn = new Mat(height, width, MatType.CV_8UC1, CvScalar.All(0));
        var thin = new List<Action<Mat>>();
        var openings = new List<DrawnOpening>();
        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                if (room[r, c] != 0)
                {
                    labels.Rectangle(new Point(Px(xs[c]), Px(ys[r])), new Point(Px(xs[c + 1]), Px(ys[r + 1])), CvScalar.All(room[r, c]), -1);
                }
            }
        }

        int At(int r, int c) => r < 0 || c < 0 || r >= nr || c >= nc ? 0 : room[r, c];
        var edges = new List<Edge>();
        for (var r = 0; r <= nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                var (a, b) = (At(r - 1, c), At(r, c));
                if (a != b)
                {
                    edges.Add(new Edge(xs[c], ys[r], xs[c + 1], ys[r], a == 0 || b == 0 ? outsideWall : inside, a, b));
                }
            }
        }

        for (var c = 0; c <= nc; c++)
        {
            for (var r = 0; r < nr; r++)
            {
                var (a, b) = (At(r, c - 1), At(r, c));
                if (a != b)
                {
                    edges.Add(new Edge(xs[c], ys[r], xs[c], ys[r + 1], a == 0 || b == 0 ? outsideWall : inside, a, b));
                }
            }
        }

        foreach (var e in edges)
        {
            var half = e.Thickness / 2.0;
            var p1 = new Point(Px(e.X1 - half), Px(e.Y1 - half));
            var p2 = new Point(Px(e.X2 + half), Px(e.Y2 + half));
            wallsTruth.Rectangle(p1, p2, CvScalar.All(255), -1);
            wallsDrawn.Rectangle(p1, p2, CvScalar.All(255), -1);
        }

        void Gap(Edge e, double at, int w, string kind)
        {
            var half = e.Thickness / 2.0;
            var (ax, ay, bx, by) = e.Level ? (e.X1 + at, e.Y1, e.X1 + at + w, e.Y1) : (e.X1, e.Y1 + at, e.X1, e.Y1 + at + w);
            var gap = e.Level
                ? new Rect(Px(ax), Px(ay - half), Px(bx) - Px(ax), Px(ay + half) - Px(ay - half) + 1)
                : new Rect(Px(ax - half), Px(ay), Px(ax + half) - Px(ax - half) + 1, Px(by) - Px(ay));
            wallsDrawn.Rectangle(gap, CvScalar.All(0), -1);
            openings.Add(new DrawnOpening(new Point2d(Px(ax), Px(ay)), new Point2d(Px(bx), Px(by)), kind));
            if (kind == "door")
            {
                var hingeAtA = rng.Next(2) == 0;
                var side = rng.Next(2) == 0 ? -1 : 1;
                var (hx, hy) = hingeAtA ? (ax, ay) : (bx, by);
                var (ox, oy) = hingeAtA ? (bx, by) : (ax, ay);
                var (lx, ly) = e.Level ? (hx, hy + (side * w)) : (hx + (side * w), hy);
                var start = Math.Atan2(oy - hy, ox - hx) * 180 / Math.PI;
                var end = Math.Atan2(ly - hy, lx - hx) * 180 / Math.PI;
                if (end - start > 180)
                {
                    end -= 360;
                }
                else if (start - end > 180)
                {
                    start -= 360;
                }

                thin.Add(m =>
                {
                    m.Line(new Point(Px(hx), Px(hy)), new Point(Px(lx), Px(ly)), CvScalar.All(0), 2);
                    m.Ellipse(new Point(Px(hx), Px(hy)), new Size(w / mmPerPx, w / mmPerPx), 0, Math.Min(start, end), Math.Max(start, end), CvScalar.All(0), 1);
                });
            }
            else if (kind == "window")
            {
                thin.Add(m =>
                {
                    foreach (var f in new[] { -0.5, -0.15, 0.15, 0.5 })
                    {
                        var o = f * e.Thickness;
                        if (e.Level)
                        {
                            m.Line(new Point(Px(ax), Px(ay + o)), new Point(Px(bx), Px(by + o)), CvScalar.All(0), 1);
                        }
                        else
                        {
                            m.Line(new Point(Px(ax + o), Px(ay)), new Point(Px(bx + o), Px(by)), CvScalar.All(0), 1);
                        }
                    }

                    m.Rectangle(gap, CvScalar.All(0), 1);
                });
            }
        }

        // A door or opening on the longest wall between each pair of neighbours; a front door and windows outside.
        foreach (var pair in edges.Where(e => e.A != 0 && e.B != 0).GroupBy(e => (Math.Min(e.A, e.B), Math.Max(e.A, e.B))))
        {
            var e = pair.MaxBy(x => x.Length)!;
            var kind = !doorsOnly && rng.NextDouble() < 0.15 ? "opening" : "door";
            var w = kind == "door" ? rng.Next(7, 10) * 100 : rng.Next(12, 19) * 100;
            if (e.Length >= w + 600)
            {
                Gap(e, 300 + (rng.NextDouble() * (e.Length - w - 600)), w, kind);
            }
        }

        if (!doorsOnly)
        {
            var outside = edges.Where(e => e.A == 0 || e.B == 0).ToList();
            var front = outside[rng.Next(outside.Count)];
            var hasFront = front.Length >= 1700;
            if (hasFront)
            {
                Gap(front, 400 + (rng.NextDouble() * Math.Max(0, front.Length - 1700)), 900, "door");
            }

            foreach (var e in outside)
            {
                var w = rng.Next(9, 25) * 100;
                if (rng.NextDouble() <= 0.7 && e.Length >= w + 800 && !(e == front && hasFront))
                {
                    Gap(e, 400 + (rng.NextDouble() * (e.Length - w - 800)), w, "window");
                }
            }
        }

        switch (style)
        {
            case "grey":
                image.SetTo(CvScalar.All(150), wallsDrawn);
                Outline(image, wallsDrawn, 2);
                break;
            case "hatched":
                using (var hatch = new Mat(height, width, MatType.CV_8UC1, CvScalar.All(255)))
                {
                    for (var k = -height; k < width; k += 7)
                    {
                        hatch.Line(new Point(k, 0), new Point(k + height, height), CvScalar.All(0), 1);
                    }

                    hatch.CopyTo(image, wallsDrawn);
                }

                Outline(image, wallsDrawn, 2);
                break;
            case "outline":
                Outline(image, wallsDrawn, 2);
                break;
            default:
                image.SetTo(CvScalar.All(0), wallsDrawn);
                break;
        }

        foreach (var draw in thin)
        {
            draw(image);
        }

        // Names, sizes, furniture and dimension lines: thin ink to ignore.
        var font = HersheyFonts.HersheySimplex;
        var fontScale = 2.2 * 10 / mmPerPx * 0.25;
        using var mask = new Mat();
        for (var n = 1; n <= count; n++)
        {
            Cv2.InRange(labels, CvScalar.All(n), CvScalar.All(n), mask);
            var rect = Cv2.BoundingRect(mask);
            var centre = new Point(rect.X + (rect.Width / 3), rect.Y + (rect.Height / 2));
            image.PutText(Names[(n - 1) % Names.Length], centre, font, fontScale, CvScalar.All(0), 2);
            image.PutText($"{rect.Width * mmPerPx / 1000:0.0} x {rect.Height * mmPerPx / 1000:0.0}", centre + new Point(0, (int)(40 * fontScale)), font, fontScale * 0.7, CvScalar.All(0), 1);
            if (rng.NextDouble() < 0.6)
            {
                var fw = (int)(rng.Next(9, 20) * 100 / mmPerPx);
                var fh = (int)(rng.Next(6, 21) * 100 / mmPerPx);
                var fx = rect.X + (int)(inside / mmPerPx) + 2;
                var fy = rect.Y + (rect.Height / 6);
                if (fw < rect.Width / 2 && fh < rect.Height / 2)
                {
                    image.Rectangle(new Rect(fx, fy, fw, fh), CvScalar.All(0), 1);
                    image.Line(new Point(fx, fy + (fh / 4)), new Point(fx + fw, fy + (fh / 4)), CvScalar.All(0), 1);
                }
            }
        }

        var top = Px(-1200);
        image.Line(new Point(Px(0), top), new Point(Px(xs[nc]), top), CvScalar.All(0), 1);
        for (var c = 0; c <= nc; c++)
        {
            image.Line(new Point(Px(xs[c]), top - 8), new Point(Px(xs[c]), top + 8), CvScalar.All(0), 1);
        }

        // The truth floor: each room's cells less the walls (with no gaps).
        labels.SetTo(CvScalar.All(0), wallsTruth);

        if (style == "scanned")
        {
            var angle = (rng.NextDouble() * 4) - 2;
            using var m = Cv2.GetRotationMatrix2D(new Point2f(width / 2f, height / 2f), angle, 1);
            Cv2.WarpAffine(image, image, m, image.Size(), InterpolationFlags.Linear, BorderTypes.Constant, CvScalar.All(255));
            Cv2.WarpAffine(labels, labels, m, labels.Size(), InterpolationFlags.Nearest, BorderTypes.Constant, CvScalar.All(0));
            var t = new double[6];
            for (var i = 0; i < 6; i++)
            {
                t[i] = m.At<double>(i / 3, i % 3);
            }

            Point2d Turn(Point2d p) => new((t[0] * p.X) + (t[1] * p.Y) + t[2], (t[3] * p.X) + (t[4] * p.Y) + t[5]);
            openings = [.. openings.Select(o => o with { A = Turn(o.A), B = Turn(o.B) })];
            Cv2.GaussianBlur(image, image, new Size(3, 3), 0.8);
            // Gaussian noise (sigma 12) from the seeded generator, so a seed always draws the same plan.
            var grain = new short[width * height];
            for (var i = 0; i < grain.Length; i++)
            {
                var u = 1 - rng.NextDouble();
                grain[i] = (short)Math.Round(12 * Math.Sqrt(-2 * Math.Log(u)) * Math.Cos(2 * Math.PI * rng.NextDouble()));
            }

            using var noise = Mat.FromPixelData(height, width, MatType.CV_16SC1, grain);
            using var wide = new Mat();
            image.ConvertTo(wide, MatType.CV_16SC1);
            Cv2.Add(wide, noise, wide);
            wide.ConvertTo(image, MatType.CV_8UC1, 0.85, 25);
            Cv2.ImEncode(".jpg", image, out var jpeg, new ImageEncodingParam(ImwriteFlags.JpegQuality, 55));
            image.Dispose();
            image = Cv2.ImDecode(jpeg, ImreadModes.Grayscale);
        }

        return new DrawnPlan(image, labels, count, openings, mmPerPx, inside, outsideWall);
    }

    private static void Outline(Mat image, Mat mask, int thickness)
    {
        Cv2.FindContours(mask, out var contours, out _, RetrievalModes.List, ContourApproximationModes.ApproxSimple);
        image.DrawContours(contours, -1, CvScalar.All(0), thickness);
    }
}
