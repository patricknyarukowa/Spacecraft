namespace Spacecraft.Domain.Geometry;

/// <summary>
/// Parametric room shapes used by the built-in templates and the admin template editor (ADR-061). Corners run
/// c1..cN and walls w1..wN, wall i joining corner i to corner i+1; the result still goes through validation.
/// </summary>
public static class RoomShapes
{
    public const int DefaultCeilingMm = 2500;
    public const int DefaultWallThicknessMm = 100;

    private static readonly GeometrySource Manual = new("manual", 1);

    public static RoomGeometry Rectangle(int widthMm, int depthMm, int ceilingMm = DefaultCeilingMm, IReadOnlyList<GeometryOpening>? openings = null) =>
        FromPoints([(0, 0), (widthMm, 0), (widthMm, depthMm), (0, depthMm)], ceilingMm, openings);

    /// <summary>An L: the full rectangle minus a <paramref name="cutWidthMm"/> × <paramref name="cutDepthMm"/> notch at the far corner.</summary>
    public static RoomGeometry LShape(
        int widthMm,
        int depthMm,
        int cutWidthMm,
        int cutDepthMm,
        int ceilingMm = DefaultCeilingMm,
        IReadOnlyList<GeometryOpening>? openings = null)
    {
        if (cutWidthMm <= 0 || cutDepthMm <= 0 || cutWidthMm >= widthMm || cutDepthMm >= depthMm)
        {
            throw new ArgumentOutOfRangeException(nameof(cutWidthMm), "The notch must be smaller than the room on both axes.");
        }

        return FromPoints(
            [(0, 0), (widthMm, 0), (widthMm, depthMm - cutDepthMm), (widthMm - cutWidthMm, depthMm - cutDepthMm), (widthMm - cutWidthMm, depthMm), (0, depthMm)],
            ceilingMm,
            openings);
    }

    /// <summary>
    /// A room whose corners are all right angles, wall by wall counter-clockwise (ADR-120; the apps' <c>rightAngleGeometry</c>).
    /// Heading 0 runs along +x, 1 along +y, 2 along -x, 3 along -y. Returns null unless consecutive walls turn by a
    /// quarter, the turns add up to one counter-clockwise loop, and the walls end where they began. The plan is moved
    /// so its lowest corner is at 0, 0; the result still goes through validation (crossing walls, short walls).
    /// </summary>
    public static RoomGeometry? RightAngle(IReadOnlyList<(int Heading, int LengthMm)> walls, int ceilingMm = DefaultCeilingMm)
    {
        ArgumentNullException.ThrowIfNull(walls);
        if (walls.Count < 4 || walls.Any(w => w.Heading is < 0 or > 3 || w.LengthMm <= 0))
        {
            return null;
        }

        var turns = 0;
        for (var i = 0; i < walls.Count; i++)
        {
            var step = (((walls[(i + 1) % walls.Count].Heading - walls[i].Heading) % 4) + 4) % 4;
            if (step is not (1 or 3))
            {
                return null;
            }

            turns += step == 1 ? 1 : -1;
        }

        long x = 0, y = 0;
        var points = new List<(long X, long Y)>(walls.Count);
        foreach (var (heading, length) in walls)
        {
            points.Add((x, y));
            x += heading switch { 0 => length, 2 => -length, _ => 0 };
            y += heading switch { 1 => length, 3 => -length, _ => 0 };
        }

        if (turns != 4 || x != 0 || y != 0)
        {
            return null;
        }

        var minX = points.Min(p => p.X);
        var minY = points.Min(p => p.Y);
        if (points.Any(p => p.X - minX > RoomGeometryLimits.MaxCoordinateMm || p.Y - minY > RoomGeometryLimits.MaxCoordinateMm))
        {
            return null;
        }

        return FromPoints([.. points.Select(p => ((int)(p.X - minX), (int)(p.Y - minY)))], ceilingMm, null);
    }

    public static GeometryOpening Door(string id, string wallId, int offsetMm, int widthMm = 820, int heightMm = 2040, string hinge = "left", string swing = "in") =>
        new(id, wallId, "door", offsetMm, widthMm, heightMm, 0, new DoorProperties(hinge, swing));

    public static GeometryOpening Window(string id, string wallId, int offsetMm, int widthMm = 1200, int heightMm = 1200, int sillMm = 900) =>
        new(id, wallId, "window", offsetMm, widthMm, heightMm, sillMm);

    private static RoomGeometry FromPoints(IReadOnlyList<(int X, int Y)> points, int ceilingMm, IReadOnlyList<GeometryOpening>? openings)
    {
        var corners = points.Select((p, i) => new GeometryCorner($"c{i + 1}", p.X, p.Y)).ToList();
        var walls = corners.Select((c, i) => new GeometryWall($"w{i + 1}", c.Id, corners[(i + 1) % corners.Count].Id, DefaultWallThicknessMm)).ToList();
        return new RoomGeometry(RoomGeometryLimits.SchemaVersion, Manual, ceilingMm, corners, walls, openings ?? []);
    }
}
