using OpenCvSharp;

namespace PlanSpike;

/// <summary>An opening in the truth: its two ends in image pixels and its kind (door, window, opening).</summary>
public sealed record TruthOpening(Point2f A, Point2f B, string Kind);

/// <summary>A generated plan: the image, a label map (room i+1 at its free floor, 0 elsewhere) and the openings.</summary>
public sealed record SynthPlan(string Name, Mat Image, Mat Labels, int Rooms, IReadOnlyList<TruthOpening> Openings, double MmPerPx, string Style, double WallPx = 0, double OutsideWallPx = 0);

/// <summary>
/// Draws house plans on a grid of cells: rooms are groups of cells, walls run between cells of different rooms, with
/// doors (gap, leaf and swing arc), openings (gap), windows (gap with frame lines), labels, furniture outlines and
/// dimension lines. Styles: solid, grey (filled with an outline), hatched, scanned (solid, turned, blurred, noisy, JPEG).
/// </summary>
public static class Synth
{
    private static readonly string[] Names = ["LOUNGE", "KITCHEN", "BED 1", "BED 2", "BATH", "STUDY", "DINING", "HALL", "WC", "BED 3", "LAUNDRY", "STORE"];

    public static SynthPlan Make(int seed, string style)
    {
        var rng = new Random(seed);
        var cols = Enumerable.Range(0, rng.Next(3, 6)).Select(_ => rng.Next(25, 51) * 100).ToArray();
        var rows = Enumerable.Range(0, rng.Next(2, 5)).Select(_ => rng.Next(25, 46) * 100).ToArray();
        var nc = cols.Length;
        var nr = rows.Length;

        // Cells to rooms: start one room per cell, cut a corner for an L-shaped house, merge some neighbours.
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
                            if (room[y, x] == from)
                            {
                                room[y, x] = to;
                            }
                        }
                    }
                }
            }
        }

        // Renumber rooms 1..n.
        var ids = new Dictionary<int, int>();
        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                if (room[r, c] != 0)
                {
                    room[r, c] = ids.TryGetValue(room[r, c], out var n) ? n : ids[room[r, c]] = ids.Count + 1;
                }
            }
        }

        var mmPerPx = 6 + (rng.NextDouble() * 8);
        var tInt = new[] { 100, 115, 150 }[rng.Next(3)];
        var tExt = new[] { 200, 230, 300 }[rng.Next(3)];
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

        var image = new Mat(height, width, MatType.CV_8UC1, Scalar.All(255));
        var labels = new Mat(height, width, MatType.CV_16UC1, Scalar.All(0));
        var wallsTruth = new Mat(height, width, MatType.CV_8UC1, Scalar.All(0));
        var wallsDrawn = new Mat(height, width, MatType.CV_8UC1, Scalar.All(0));
        var thin = new List<Action<Mat>>();
        var openings = new List<TruthOpening>();

        for (var r = 0; r < nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                if (room[r, c] != 0)
                {
                    labels.Rectangle(new Point(Px(xs[c]), Px(ys[r])), new Point(Px(xs[c + 1]), Px(ys[r + 1])), Scalar.All(room[r, c]), -1);
                }
            }
        }

        int At(int r, int c) => r < 0 || c < 0 || r >= nr || c >= nc ? 0 : room[r, c];

        // Wall edges: (x1,y1,x2,y2 in mm, thickness, rooms either side).
        var edges = new List<(double X1, double Y1, double X2, double Y2, int T, int A, int B)>();
        for (var r = 0; r <= nr; r++)
        {
            for (var c = 0; c < nc; c++)
            {
                var a = At(r - 1, c);
                var b = At(r, c);
                if (a != b)
                {
                    edges.Add((xs[c], ys[r], xs[c + 1], ys[r], a == 0 || b == 0 ? tExt : tInt, a, b));
                }
            }
        }

        for (var c = 0; c <= nc; c++)
        {
            for (var r = 0; r < nr; r++)
            {
                var a = At(r, c - 1);
                var b = At(r, c);
                if (a != b)
                {
                    edges.Add((xs[c], ys[r], xs[c], ys[r + 1], a == 0 || b == 0 ? tExt : tInt, a, b));
                }
            }
        }

        foreach (var e in edges)
        {
            var h = e.Y1 == e.Y2;
            var half = e.T / 2.0;
            var p1 = new Point(Px(e.X1 - half), Px(e.Y1 - half));
            var p2 = new Point(Px(e.X2 + half), Px(e.Y2 + half));
            wallsTruth.Rectangle(p1, p2, Scalar.All(255), -1);
            wallsDrawn.Rectangle(p1, p2, Scalar.All(255), -1);
            _ = h;
        }

        // Doors and openings: one per pair of neighbouring rooms, on the longest shared edge; windows on outside edges.
        var pairs = edges.Where(e => e.A != 0 && e.B != 0).GroupBy(e => (Math.Min(e.A, e.B), Math.Max(e.A, e.B)));
        foreach (var pair in pairs)
        {
            var e = pair.OrderByDescending(x => Math.Abs(x.X2 - x.X1) + Math.Abs(x.Y2 - x.Y1)).First();
            var len = Math.Abs(e.X2 - e.X1) + Math.Abs(e.Y2 - e.Y1);
            var kind = rng.NextDouble() < 0.15 ? "opening" : "door";
            var w = kind == "door" ? rng.Next(7, 10) * 100 : rng.Next(12, 19) * 100;
            if (len < w + 600)
            {
                continue;
            }

            var at = 300 + (rng.NextDouble() * (len - w - 600));
            Gap(e, at, w, kind);
        }

        var outside = edges.Where(e => e.A == 0 || e.B == 0).ToList();
        var front = outside[rng.Next(outside.Count)];
        var frontLen = Math.Abs(front.X2 - front.X1) + Math.Abs(front.Y2 - front.Y1);
        var frontAt = 400 + (rng.NextDouble() * Math.Max(0, frontLen - 1700));
        if (frontLen >= 1700)
        {
            Gap(front, frontAt, 900, "door");
        }

        foreach (var e in outside)
        {
            var len = Math.Abs(e.X2 - e.X1) + Math.Abs(e.Y2 - e.Y1);
            var w = rng.Next(9, 25) * 100;
            if (rng.NextDouble() > 0.7 || len < w + 800 || (e == front && frontLen >= 1700))
            {
                continue;
            }

            Gap(e, 400 + (rng.NextDouble() * (len - w - 800)), w, "window");
        }

        void Gap((double X1, double Y1, double X2, double Y2, int T, int A, int B) e, double at, int w, string kind)
        {
            var h = e.Y1 == e.Y2;
            var half = e.T / 2.0;
            double ax, ay, bx, by;
            if (h)
            {
                (ax, ay, bx, by) = (e.X1 + at, e.Y1, e.X1 + at + w, e.Y1);
            }
            else
            {
                (ax, ay, bx, by) = (e.X1, e.Y1 + at, e.X1, e.Y1 + at + w);
            }

            var gap = h
                ? new Rect(Px(ax), Px(ay - half), Px(bx) - Px(ax), Px(ay + half) - Px(ay - half) + 1)
                : new Rect(Px(ax - half), Px(ay), Px(ax + half) - Px(ax - half) + 1, Px(by) - Px(ay));
            wallsDrawn.Rectangle(gap, Scalar.All(0), -1);
            openings.Add(new TruthOpening(new Point2f(Px(ax), Px(ay)), new Point2f(Px(bx), Px(by)), kind));
            if (kind == "door")
            {
                var hingeAtA = rng.Next(2) == 0;
                var side = rng.Next(2) == 0 ? -1 : 1;
                var (hx, hy) = hingeAtA ? (ax, ay) : (bx, by);
                var (ox, oy) = hingeAtA ? (bx, by) : (ax, ay);
                var (lx, ly) = h ? (hx, hy + (side * w)) : (hx + (side * w), hy);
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
                    m.Line(new Point(Px(hx), Px(hy)), new Point(Px(lx), Px(ly)), Scalar.All(0), 2);
                    m.Ellipse(new Point(Px(hx), Px(hy)), new Size(w / mmPerPx, w / mmPerPx), 0, Math.Min(start, end), Math.Max(start, end), Scalar.All(0), 1);
                });
            }
            else if (kind == "window")
            {
                thin.Add(m =>
                {
                    foreach (var f in new[] { -0.5, -0.15, 0.15, 0.5 })
                    {
                        var o = f * e.T;
                        if (h)
                        {
                            m.Line(new Point(Px(ax), Px(ay + o)), new Point(Px(bx), Px(by + o)), Scalar.All(0), 1);
                        }
                        else
                        {
                            m.Line(new Point(Px(ax + o), Px(ay)), new Point(Px(bx + o), Px(by)), Scalar.All(0), 1);
                        }
                    }

                    m.Rectangle(gap, Scalar.All(0), 1);
                });
            }
        }

        // Paint the walls in the style asked for.
        switch (style)
        {
            case "grey":
                image.SetTo(Scalar.All(150), wallsDrawn);
                Outline(image, wallsDrawn, 0, 2);
                break;
            case "hatched":
                using (var hatch = new Mat(height, width, MatType.CV_8UC1, Scalar.All(255)))
                {
                    for (var k = -height; k < width; k += 7)
                    {
                        hatch.Line(new Point(k, 0), new Point(k + height, height), Scalar.All(0), 1);
                    }

                    hatch.CopyTo(image, wallsDrawn);
                }

                Outline(image, wallsDrawn, 0, 2);
                break;
            default:
                image.SetTo(Scalar.All(0), wallsDrawn);
                break;
        }

        foreach (var draw in thin)
        {
            draw(image);
        }

        // Labels, furniture and dimensions: thin ink the recognizer has to ignore.
        var font = HersheyFonts.HersheySimplex;
        var fontScale = 2.2 * 10 / mmPerPx * 0.25;
        for (var n = 1; n <= ids.Count; n++)
        {
            using var mask = new Mat();
            Cv2.InRange(labels, Scalar.All(n), Scalar.All(n), mask);
            var rect = Cv2.BoundingRect(mask);
            var centre = new Point(rect.X + (rect.Width / 3), rect.Y + (rect.Height / 2));
            image.PutText(Names[(n - 1) % Names.Length], centre, font, fontScale, Scalar.All(0), 2);
            image.PutText($"{rect.Width * mmPerPx / 1000:0.0} x {rect.Height * mmPerPx / 1000:0.0}", centre + new Point(0, (int)(40 * fontScale)), font, fontScale * 0.7, Scalar.All(0), 1);
            if (rng.NextDouble() < 0.6)
            {
                var fw = (int)(rng.Next(9, 20) * 100 / mmPerPx);
                var fh = (int)(rng.Next(6, 21) * 100 / mmPerPx);
                var fx = rect.X + (int)(tInt / mmPerPx) + 2;
                var fy = rect.Y + (rect.Height / 6);
                if (fw < rect.Width / 2 && fh < rect.Height / 2)
                {
                    image.Rectangle(new Rect(fx, fy, fw, fh), Scalar.All(0), 1);
                    image.Line(new Point(fx, fy + (fh / 4)), new Point(fx + fw, fy + (fh / 4)), Scalar.All(0), 1);
                }
            }
        }

        var top = Px(-1200);
        image.Line(new Point(Px(0), top), new Point(Px(xs[nc]), top), Scalar.All(0), 1);
        for (var c = 0; c <= nc; c++)
        {
            image.Line(new Point(Px(xs[c]), top - 8), new Point(Px(xs[c]), top + 8), Scalar.All(0), 1);
            if (c < nc)
            {
                image.PutText($"{cols[c]}", new Point(Px(xs[c] + (cols[c] / 2.0)) - 20, top - 10), font, fontScale * 0.7, Scalar.All(0), 1);
            }
        }

        var left = Px(-1200);
        image.Line(new Point(left, Px(0)), new Point(left, Px(ys[nr])), Scalar.All(0), 1);
        for (var r = 0; r <= nr; r++)
        {
            image.Line(new Point(left - 8, Px(ys[r])), new Point(left + 8, Px(ys[r])), Scalar.All(0), 1);
        }

        // Truth floor: each room's cells less the walls (with no gaps).
        labels.SetTo(Scalar.All(0), wallsTruth);

        if (style == "scanned")
        {
            var angle = (rng.NextDouble() * 4) - 2;
            var m = Cv2.GetRotationMatrix2D(new Point2f(width / 2f, height / 2f), angle, 1);
            Cv2.WarpAffine(image, image, m, image.Size(), InterpolationFlags.Linear, BorderTypes.Constant, Scalar.All(255));
            Cv2.WarpAffine(labels, labels, m, labels.Size(), InterpolationFlags.Nearest, BorderTypes.Constant, Scalar.All(0));
            openings = [.. openings.Select(o => o with { A = Transform(m, o.A), B = Transform(m, o.B) })];
            Cv2.GaussianBlur(image, image, new Size(3, 3), 0.8);
            using var noise = new Mat(height, width, MatType.CV_16SC1);
            Cv2.Randn(noise, Scalar.All(0), Scalar.All(12));
            using var wide = new Mat();
            image.ConvertTo(wide, MatType.CV_16SC1);
            Cv2.Add(wide, noise, wide);
            wide.ConvertTo(image, MatType.CV_8UC1, 0.85, 25);
            Cv2.ImEncode(".jpg", image, out var jpeg, new ImageEncodingParam(ImwriteFlags.JpegQuality, 55));
            image = Cv2.ImDecode(jpeg, ImreadModes.Grayscale);
        }

        return new SynthPlan($"synth-{seed:000}-{style}", image, labels, ids.Count, openings, mmPerPx, style, tInt / mmPerPx, tExt / mmPerPx);
    }

    private static Point2f Transform(Mat m, Point2f p) => new(
        (float)((m.At<double>(0, 0) * p.X) + (m.At<double>(0, 1) * p.Y) + m.At<double>(0, 2)),
        (float)((m.At<double>(1, 0) * p.X) + (m.At<double>(1, 1) * p.Y) + m.At<double>(1, 2)));

    private static void Outline(Mat image, Mat mask, int value, int thickness)
    {
        Cv2.FindContours(mask, out var contours, out _, RetrievalModes.List, ContourApproximationModes.ApproxSimple);
        image.DrawContours(contours, -1, Scalar.All(value), thickness);
    }
}
