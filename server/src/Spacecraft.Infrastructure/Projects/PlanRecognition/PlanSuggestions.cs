using System.Globalization;
using OpenCvSharp;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Infrastructure.Projects.PlanRecognition;

/// <summary>Rooms found on a plan, as draft rooms marked suggested, with how many of each kind of opening they carry.</summary>
internal sealed record PlanSuggestionSet(IReadOnlyList<TracedRoomDraft> Rooms, int Doors, int Windows, int Passages);

/// <summary>
/// Turns a <see cref="PlanReading"/> into draft rooms the tracer can show (PLAN 22.2): corners in the stored image's
/// pixels, walls no shorter than <see cref="MinWallMm"/>, no crossing outlines, openings on the nearest parallel wall
/// of one room beside them, none overlapping, and every limit of <see cref="FloorPlanDraft"/> kept. Rooms it can't
/// make valid are left out rather than offered broken.
/// </summary>
internal static class PlanSuggestions
{
    /// <summary>Shorter walls are folded into their neighbours (the room rules allow 100 mm; this leaves a margin).</summary>
    public const double MinWallMm = 150;

    /// <summary>Narrower openings are noise (the room rules allow 100 mm).</summary>
    public const double MinOpeningMm = 250;

    /// <summary>How far an opening's middle line may be from the inside face of the wall it goes in, past the wall's own thickness.</summary>
    public const double OpeningReachMm = 300;

    public static PlanSuggestionSet Build(PlanReading reading, double toImage, int widthPx, int heightPx, double mmPerPx)
    {
        ArgumentNullException.ThrowIfNull(reading);
        var minWallPx = MinWallMm / mmPerPx;

        // The largest rooms first when there are too many, then in reading order (top to bottom, left to right).
        var kept = new List<(int Index, Point2d[] Points, double Area)>();
        foreach (var (room, index) in reading.Rooms.Select((r, i) => (r, i)).OrderByDescending(x => x.r.AreaPx))
        {
            if (kept.Count == FloorPlanDraft.MaxRooms)
            {
                break;
            }

            var points = Clean([.. room.Outline.Select(p => Clamp(p.X * toImage, p.Y * toImage, widthPx, heightPx))], minWallPx, widthPx, heightPx);
            if (points is not null && Math.Abs(SignedArea(points)) * mmPerPx * mmPerPx >= PlanRecognizer.MinRoomAreaMm2 / 2)
            {
                kept.Add((index, points, room.AreaPx));
            }
        }

        var ordered = kept.OrderBy(k => Math.Round(k.Points.Min(p => p.Y) * mmPerPx / 500)).ThenBy(k => k.Points.Min(p => p.X)).ToList();
        var position = ordered.Select((k, i) => (k.Index, i)).ToDictionary(x => x.Index, x => x.i);
        var openings = ordered.Select(_ => new List<DraftOpening>()).ToList();

        var wallPx = reading.WallPx * toImage;
        var reachPx = wallPx + (OpeningReachMm / mmPerPx);
        foreach (var opening in reading.Openings)
        {
            var a = new Point2d(opening.A.X * toImage, opening.A.Y * toImage);
            var b = new Point2d(opening.B.X * toImage, opening.B.Y * toImage);
            var type = opening.Kind switch { "door" => "door", "window" => "window", _ => "passage" };

            // One room carries it, as a user tracing it would add it once; the house joins it to the room next door.
            foreach (var roomIndex in opening.Rooms)
            {
                if (!position.TryGetValue(roomIndex, out var at))
                {
                    continue;
                }

                var placed = OnWall(ordered[at].Points, a, b, reachPx, MinOpeningMm / mmPerPx);
                if (placed is { } p)
                {
                    openings[at].Add(new DraftOpening(p.Wall, type, p.From, p.To));
                    break;
                }
            }
        }

        var rooms = new List<TracedRoomDraft>();
        for (var i = 0; i < ordered.Count; i++)
        {
            var points = ordered[i].Points.Select(p => new DraftPoint(Math.Round(p.X, 1), Math.Round(p.Y, 1))).ToList();
            rooms.Add(new TracedRoomDraft(
                "s" + (i + 1).ToString(CultureInfo.InvariantCulture),
                "Room " + (i + 1).ToString(CultureInfo.InvariantCulture),
                points,
                WithoutOverlaps(openings[i]),
                Suggested: true));
        }

        var all = rooms.SelectMany(r => r.Openings).ToList();
        return new PlanSuggestionSet(rooms, all.Count(o => o.Type == "door"), all.Count(o => o.Type == "window"), all.Count(o => o.Type == "passage"));
    }

    private static Point2d Clamp(double x, double y, int widthPx, int heightPx) => new(Math.Clamp(x, 0, widthPx), Math.Clamp(y, 0, heightPx));

    /// <summary>An outline with no wall shorter than <paramref name="minWallPx"/>, no straight-through corners and no crossings; null when that leaves no room.</summary>
    internal static Point2d[]? Clean(Point2d[] outline, double minWallPx, int widthPx, int heightPx)
    {
        var points = outline.ToList();
        for (var guard = 0; guard < 4 * outline.Length && points.Count > 4; guard++)
        {
            var n = points.Count;
            var shortest = Enumerable.Range(0, n).MinBy(i => Distance(points[i], points[(i + 1) % n]));
            if (Distance(points[shortest], points[(shortest + 1) % n]) >= minWallPx)
            {
                break;
            }

            // Wall s runs from corner s to s + 1. When the walls either side of it are parallel (a jog in a squared
            // outline), both corners go and the two walls become one at their length-weighted line; otherwise the
            // short wall's far corner goes.
            var s = shortest;
            var before = points[(s - 1 + n) % n];
            var p0 = points[s];
            var p1 = points[(s + 1) % n];
            var after = points[(s + 2) % n];
            var d0 = p0 - before;
            var d1 = after - p1;
            var l0 = Length(d0);
            var l1 = Length(d1);
            if (l0 > 0 && l1 > 0 && Math.Abs(Cross(d0, d1)) / (l0 * l1) < 0.17 && Dot(d0, d1) > 0)
            {
                var normal = new Point2d(-d0.Y / l0, d0.X / l0);
                var level = ((Dot(p0, normal) * l0) + (Dot(p1, normal) * l1)) / (l0 + l1);
                var moveBefore = normal * (level - Dot(before, normal));
                var moveAfter = normal * (level - Dot(after, normal));
                points[(s - 1 + n) % n] = Clamp(before.X + moveBefore.X, before.Y + moveBefore.Y, widthPx, heightPx);
                points[(s + 2) % n] = Clamp(after.X + moveAfter.X, after.Y + moveAfter.Y, widthPx, heightPx);
                foreach (var i in new[] { s, (s + 1) % n }.OrderDescending())
                {
                    points.RemoveAt(i);
                }
            }
            else
            {
                points.RemoveAt((s + 1) % n);
            }
        }

        // Corners where the outline carries straight on, and repeated corners.
        for (var i = 0; points.Count > 3 && i < points.Count;)
        {
            var n = points.Count;
            var prev = points[(i - 1 + n) % n];
            var next = points[(i + 1) % n];
            var din = points[i] - prev;
            var dout = next - points[i];
            var straight = Length(din) < 0.5 || Length(dout) < 0.5
                || (Math.Abs(Cross(din, dout)) / (Length(din) * Length(dout)) < 0.05 && Dot(din, dout) > 0);
            if (straight)
            {
                points.RemoveAt(i);
                i = 0;
            }
            else
            {
                i++;
            }
        }

        var count = points.Count;
        if (count < 3 || count > Domain.Geometry.RoomGeometryLimits.MaxCorners)
        {
            return null;
        }

        for (var i = 0; i < count; i++)
        {
            if (Distance(points[i], points[(i + 1) % count]) < minWallPx * 2 / 3)
            {
                return null;
            }

            for (var j = i + 2; j < count; j++)
            {
                if ((i == 0 && j == count - 1) || !Crosses(points[i], points[(i + 1) % count], points[j], points[(j + 1) % count]))
                {
                    continue;
                }

                return null;
            }
        }

        return [.. points];
    }

    /// <summary>The wall of <paramref name="outline"/> an opening from a to b sits in, as fractions along it; null when none is close and parallel.</summary>
    internal static (int Wall, double From, double To)? OnWall(Point2d[] outline, Point2d a, Point2d b, double reachPx, double minWidthPx)
    {
        var direction = b - a;
        var length = Length(direction);
        if (length < minWidthPx)
        {
            return null;
        }

        var middle = (a + b) * 0.5;
        (int Wall, double From, double To, double Distance)? best = null;
        for (var i = 0; i < outline.Length; i++)
        {
            var p = outline[i];
            var q = outline[(i + 1) % outline.Length];
            var wall = q - p;
            var wallLength = Length(wall);
            if (wallLength <= 0 || Math.Abs(Cross(wall, direction)) / (wallLength * length) > 0.17)
            {
                continue;
            }

            var distance = Math.Abs(Cross(wall, middle - p)) / wallLength;
            if (distance > reachPx)
            {
                continue;
            }

            var ta = Dot(a - p, wall) / (wallLength * wallLength);
            var tb = Dot(b - p, wall) / (wallLength * wallLength);
            var from = Math.Round(Math.Clamp(Math.Min(ta, tb), 0, 1), 4);
            var to = Math.Round(Math.Clamp(Math.Max(ta, tb), 0, 1), 4);
            if ((to - from) * wallLength < minWidthPx || (best is { } b0 && b0.Distance <= distance))
            {
                continue;
            }

            best = (i, from, to, distance);
        }

        return best is { } found ? (found.Wall, found.From, found.To) : null;
    }

    /// <summary>At most the draft's limit of openings, none overlapping another on its wall (the first found stays).</summary>
    private static List<DraftOpening> WithoutOverlaps(List<DraftOpening> openings)
    {
        var kept = new List<DraftOpening>();
        foreach (var opening in openings)
        {
            if (kept.Count == FloorPlanDraft.MaxOpeningsPerRoom)
            {
                break;
            }

            if (!kept.Any(k => k.WallIndex == opening.WallIndex && k.From < opening.To && opening.From < k.To))
            {
                kept.Add(opening);
            }
        }

        return [.. kept.OrderBy(o => o.WallIndex).ThenBy(o => o.From)];
    }

    internal static double SignedArea(IReadOnlyList<Point2d> points)
    {
        var sum = 0.0;
        for (var i = 0; i < points.Count; i++)
        {
            sum += Cross(points[i], points[(i + 1) % points.Count]);
        }

        return sum / 2;
    }

    private static bool Crosses(Point2d a, Point2d b, Point2d c, Point2d d)
    {
        static int Side(Point2d p, Point2d q, Point2d r)
        {
            var v = Cross(q - p, r - p);
            return Math.Abs(v) < 1e-9 ? 0 : Math.Sign(v);
        }

        static bool Within(Point2d p, Point2d q, Point2d r) =>
            Math.Min(p.X, q.X) <= r.X && r.X <= Math.Max(p.X, q.X) && Math.Min(p.Y, q.Y) <= r.Y && r.Y <= Math.Max(p.Y, q.Y);

        var d1 = Side(c, d, a);
        var d2 = Side(c, d, b);
        var d3 = Side(a, b, c);
        var d4 = Side(a, b, d);
        if (d1 != d2 && d3 != d4 && d1 != 0 && d2 != 0 && d3 != 0 && d4 != 0)
        {
            return true;
        }

        return (d1 == 0 && Within(c, d, a)) || (d2 == 0 && Within(c, d, b)) || (d3 == 0 && Within(a, b, c)) || (d4 == 0 && Within(a, b, d));
    }

    private static double Cross(Point2d a, Point2d b) => (a.X * b.Y) - (a.Y * b.X);

    private static double Dot(Point2d a, Point2d b) => (a.X * b.X) + (a.Y * b.Y);

    private static double Length(Point2d v) => Math.Sqrt(Dot(v, v));

    private static double Distance(Point2d a, Point2d b) => Length(b - a);
}
