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
