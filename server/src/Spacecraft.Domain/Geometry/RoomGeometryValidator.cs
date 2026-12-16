using System.Text.RegularExpressions;

namespace Spacecraft.Domain.Geometry;

/// <summary>
/// The server half of RoomGeometry v1 validation (PLAN section 5.2); the planner engine implements the same rules
/// against the shared fixtures (ADR-018). Messages name the offending element so an editor can point at it.
/// </summary>
public static partial class RoomGeometryValidator
{
    [GeneratedRegex("^[a-z0-9]{1,16}$", RegexOptions.CultureInvariant)]
    private static partial Regex IdPattern();

    public static IReadOnlyList<string> Validate(RoomGeometry geometry)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        var errors = new List<string>();

        if (geometry.SchemaVersion != RoomGeometryLimits.SchemaVersion)
        {
            errors.Add($"schemaVersion must be {RoomGeometryLimits.SchemaVersion}.");
            return errors;
        }

        if (geometry.Source is null || !RoomGeometryLimits.Providers.Contains(geometry.Source.Provider ?? string.Empty) || geometry.Source.ProviderVersion < 1)
        {
            errors.Add("source.provider must be a known provider with providerVersion 1 or later.");
        }

        if (geometry.CeilingHeightMm is < RoomGeometryLimits.MinCeilingHeightMm or > RoomGeometryLimits.MaxCeilingHeightMm)
        {
            errors.Add($"ceilingHeightMm must be between {RoomGeometryLimits.MinCeilingHeightMm} and {RoomGeometryLimits.MaxCeilingHeightMm}.");
        }

        var corners = geometry.Corners ?? [];
        var walls = geometry.Walls ?? [];
        var openings = geometry.Openings ?? [];
        var interiorWalls = geometry.InteriorWalls ?? [];

        if (corners.Count is < RoomGeometryLimits.MinCorners or > RoomGeometryLimits.MaxCorners)
        {
            errors.Add($"A room needs between {RoomGeometryLimits.MinCorners} and {RoomGeometryLimits.MaxCorners} corners.");
            return errors;
        }

        if (openings.Count > RoomGeometryLimits.MaxOpenings)
        {
            errors.Add($"A room can have at most {RoomGeometryLimits.MaxOpenings} openings.");
            return errors;
        }

        if (interiorWalls.Count > RoomGeometryLimits.MaxInteriorWalls)
        {
            errors.Add($"A room can have at most {RoomGeometryLimits.MaxInteriorWalls} interior walls.");
            return errors;
        }

        if (!ValidateIds(
            corners.Select(c => c?.Id).Concat(walls.Select(w => w?.Id)),
            openings.Select(o => o?.Id),
            interiorWalls.Select(w => w?.Id),
            errors))
        {
            return errors;
        }

        foreach (var corner in corners)
        {
            if (Math.Abs(corner.X) > RoomGeometryLimits.MaxCoordinateMm || Math.Abs(corner.Y) > RoomGeometryLimits.MaxCoordinateMm)
            {
                errors.Add($"Corner {corner.Id} is more than {RoomGeometryLimits.MaxCoordinateMm / 1000} m from the origin.");
            }
        }

        if (errors.Count > 0)
        {
            return errors;
        }

        if (!ValidateWalls(corners, walls, errors))
        {
            return errors;
        }

        ValidatePolygon(corners, errors);
        ValidateOpenings(geometry, walls, corners, openings, errors);
        ValidateInteriorWalls(interiorWalls, errors);
        return errors;
    }

    /// <summary>
    /// Returns the same room with corners in counter-clockwise order (positive signed area). The first corner stays
    /// first and the rest are reversed, so wall i still runs from corner i to corner i+1. Reversing the walk swaps each
    /// wall's ends, so opening offsets are re-measured from the new start and door hinges flip side. The result passes
    /// <see cref="Validate"/> again. Call only on a valid geometry.
    /// </summary>
    public static RoomGeometry NormaliseCounterClockwise(RoomGeometry geometry)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        if (SignedArea2(geometry.Corners) > 0)
        {
            return geometry;
        }

        var corners = geometry.Corners.Take(1).Concat(geometry.Corners.Skip(1).Reverse()).ToList();
        var wallsById = geometry.Walls.ToDictionary(w => w.Id, StringComparer.Ordinal);
        var walls = geometry.Walls.Reverse().Select(w => w with { From = w.To, To = w.From }).ToList();
        var cornersById = geometry.Corners.ToDictionary(c => c.Id, StringComparer.Ordinal);

        var openings = geometry.Openings.Select(o =>
        {
            var wall = wallsById[o.WallId];
            var length = (int)Math.Round(Length(cornersById[wall.From], cornersById[wall.To]));
            var door = o.Door is null ? null : o.Door with { Hinge = o.Door.Hinge == "left" ? "right" : "left" };
            return o with { OffsetMm = Math.Max(0, length - o.OffsetMm - o.WidthMm), Door = door };
        }).ToList();

        return geometry with { Corners = corners, Walls = walls, Openings = openings };
    }

    private static bool ValidateIds(
        IEnumerable<string?> cornerAndWallIds,
        IEnumerable<string?> openingIds,
        IEnumerable<string?> interiorWallIds,
        List<string> errors)
    {
        var seen = new HashSet<string>(StringComparer.Ordinal);
        foreach (var id in cornerAndWallIds.Concat(openingIds).Concat(interiorWallIds))
        {
            if (id is null || !IdPattern().IsMatch(id))
            {
                errors.Add($"Ids must be 1 to {RoomGeometryLimits.MaxIdLength} lowercase letters or digits.");
                return false;
            }

            if (!seen.Add(id))
            {
                errors.Add($"The id '{id}' is used more than once.");
                return false;
            }
        }

        return true;
    }

    private static bool ValidateWalls(IReadOnlyList<GeometryCorner> corners, IReadOnlyList<GeometryWall> walls, List<string> errors)
    {
        // Walls close the polygon in order: wall i runs from corner i to corner i+1 (wrapping).
        if (walls.Count != corners.Count)
        {
            errors.Add("There must be exactly one wall per corner, closing the room in order.");
            return false;
        }

        for (var i = 0; i < walls.Count; i++)
        {
            var wall = walls[i];
            var from = corners[i];
            var to = corners[(i + 1) % corners.Count];
            if (wall.From != from.Id || wall.To != to.Id)
            {
                errors.Add($"Wall {wall.Id} must run from corner {from.Id} to corner {to.Id}.");
                return false;
            }

            if (wall.ThicknessMm is < RoomGeometryLimits.MinWallThicknessMm or > RoomGeometryLimits.MaxWallThicknessMm)
            {
                errors.Add($"Wall {wall.Id} must be between {RoomGeometryLimits.MinWallThicknessMm} and {RoomGeometryLimits.MaxWallThicknessMm} mm thick.");
            }

            if (Length(from, to) < RoomGeometryLimits.MinWallLengthMm)
            {
                errors.Add($"Wall {wall.Id} is shorter than {RoomGeometryLimits.MinWallLengthMm} mm.");
            }
        }

        return errors.Count == 0;
    }

    private static void ValidatePolygon(IReadOnlyList<GeometryCorner> corners, List<string> errors)
    {
        var n = corners.Count;
        for (var i = 0; i < n; i++)
        {
            var a1 = corners[i];
            var a2 = corners[(i + 1) % n];
            for (var j = i + 1; j < n; j++)
            {
                // Adjacent edges share a corner; only non-adjacent edges may not touch at all.
                if (j == i + 1 || (i == 0 && j == n - 1))
                {
                    continue;
                }

                if (SegmentsIntersect(a1, a2, corners[j], corners[(j + 1) % n]))
                {
                    errors.Add("The walls cross or touch each other; the floor plan must be a simple closed shape.");
                    return;
                }
            }
        }

        // Adjacent edges folding back onto each other (a zero-angle spike) are also not a simple polygon.
        for (var i = 0; i < n; i++)
        {
            var prev = corners[(i + n - 1) % n];
            var current = corners[i];
            var next = corners[(i + 1) % n];
            if (Cross(prev, current, next) == 0 && Dot(prev, current, next) > 0)
            {
                errors.Add($"The walls at corner {current.Id} fold back on themselves.");
                return;
            }
        }

        if (SignedArea2(corners) == 0)
        {
            errors.Add("The floor plan has no area.");
        }
    }

    private static void ValidateOpenings(
        RoomGeometry geometry,
        IReadOnlyList<GeometryWall> walls,
        IReadOnlyList<GeometryCorner> corners,
        IReadOnlyList<GeometryOpening> openings,
        List<string> errors)
    {
        var cornersById = corners.ToDictionary(c => c.Id, StringComparer.Ordinal);
        var wallsById = walls.ToDictionary(w => w.Id, StringComparer.Ordinal);

        foreach (var opening in openings)
        {
            if (!RoomGeometryLimits.OpeningTypes.Contains(opening.Type ?? string.Empty))
            {
                errors.Add($"Opening {opening.Id} must be a door, a window or a passage.");
                continue;
            }

            if (opening.WallId is null || !wallsById.TryGetValue(opening.WallId, out var wall))
            {
                errors.Add($"Opening {opening.Id} is on a wall that does not exist.");
                continue;
            }

            if (opening.Type == "door")
            {
                if (opening.Door is null || !RoomGeometryLimits.Hinges.Contains(opening.Door.Hinge ?? string.Empty)
                    || !RoomGeometryLimits.Swings.Contains(opening.Door.Swing ?? string.Empty))
                {
                    errors.Add($"Door {opening.Id} needs a hinge (left or right) and a swing (in or out).");
                }
            }
            else if (opening.Door is not null)
            {
                errors.Add($"{Capitalised(opening.Type)} {opening.Id} cannot have door properties.");
            }

            if (opening.Style is not null)
            {
                var styles = opening.Type switch
                {
                    "door" => OpeningStyles.Door,
                    "window" => OpeningStyles.Window,
                    _ => OpeningStyles.Passage,
                };
                if (!styles.Contains(opening.Style, StringComparer.Ordinal))
                {
                    var choices = styles.Count == 1 ? styles[0] : $"{string.Join(", ", styles.Take(styles.Count - 1))} or {styles[^1]}";
                    errors.Add($"{Capitalised(opening.Type)} {opening.Id} style must be {choices}.");
                }
            }

            // Doors and passages start at the floor; only windows have a sill.
            if (opening.Type != "window" && opening.SillMm != 0)
            {
                errors.Add($"{Capitalised(opening.Type)} {opening.Id} must start at floor level (sillMm 0).");
            }

            var wallLength = Length(cornersById[wall.From], cornersById[wall.To]);
            if (opening.WidthMm < RoomGeometryLimits.MinOpeningSizeMm || opening.HeightMm < RoomGeometryLimits.MinOpeningSizeMm)
            {
                errors.Add($"Opening {opening.Id} must be at least {RoomGeometryLimits.MinOpeningSizeMm} mm wide and high.");
            }

            if (opening.OffsetMm < 0 || opening.SillMm < 0 || (long)opening.OffsetMm + opening.WidthMm > wallLength)
            {
                errors.Add($"Opening {opening.Id} does not fit within wall {wall.Id}.");
            }

            if ((long)opening.SillMm + opening.HeightMm > geometry.CeilingHeightMm)
            {
                errors.Add($"Opening {opening.Id} reaches above the ceiling.");
            }
        }

        if (errors.Count > 0)
        {
            return;
        }

        foreach (var group in openings.GroupBy(o => o.WallId, StringComparer.Ordinal))
        {
            var sorted = group.OrderBy(o => o.OffsetMm).ToList();
            for (var i = 1; i < sorted.Count; i++)
            {
                if (sorted[i].OffsetMm < sorted[i - 1].OffsetMm + sorted[i - 1].WidthMm)
                {
                    errors.Add($"Openings {sorted[i - 1].Id} and {sorted[i].Id} overlap on wall {group.Key}.");
                }
            }
        }
    }

    private static void ValidateInteriorWalls(IReadOnlyList<GeometryInteriorWall> interiorWalls, List<string> errors)
    {
        foreach (var wall in interiorWalls)
        {
            if (wall.From is null || wall.To is null)
            {
                errors.Add($"Interior wall {wall.Id} needs two ends.");
                continue;
            }

            if (new[] { wall.From.X, wall.From.Y, wall.To.X, wall.To.Y }.Any(v => Math.Abs(v) > RoomGeometryLimits.MaxCoordinateMm))
            {
                errors.Add($"Interior wall {wall.Id} is more than {RoomGeometryLimits.MaxCoordinateMm / 1000} m from the origin.");
                continue;
            }

            if (wall.ThicknessMm is < RoomGeometryLimits.MinWallThicknessMm or > RoomGeometryLimits.MaxWallThicknessMm)
            {
                errors.Add($"Interior wall {wall.Id} must be between {RoomGeometryLimits.MinWallThicknessMm} and {RoomGeometryLimits.MaxWallThicknessMm} mm thick.");
            }

            double dx = wall.To.X - wall.From.X;
            double dy = wall.To.Y - wall.From.Y;
            if (Math.Sqrt((dx * dx) + (dy * dy)) < RoomGeometryLimits.MinWallLengthMm)
            {
                errors.Add($"Interior wall {wall.Id} is shorter than {RoomGeometryLimits.MinWallLengthMm} mm.");
            }
        }
    }

    /// <summary>"window" becomes "Window". Only called for known opening types, which are never empty.</summary>
    private static string Capitalised(string? type) =>
        string.IsNullOrEmpty(type) ? string.Empty : string.Concat(type[..1].ToUpperInvariant(), type[1..]);

    private static double Length(GeometryCorner a, GeometryCorner b)
    {
        double dx = b.X - a.X;
        double dy = b.Y - a.Y;
        return Math.Sqrt((dx * dx) + (dy * dy));
    }

    /// <summary>Twice the signed area (shoelace); positive for counter-clockwise. Coordinates are bounded, so long never overflows.</summary>
    private static long SignedArea2(IReadOnlyList<GeometryCorner> corners)
    {
        long sum = 0;
        for (var i = 0; i < corners.Count; i++)
        {
            var a = corners[i];
            var b = corners[(i + 1) % corners.Count];
            sum += ((long)a.X * b.Y) - ((long)b.X * a.Y);
        }

        return sum;
    }

    private static long Cross(GeometryCorner o, GeometryCorner a, GeometryCorner b) =>
        ((long)(a.X - o.X) * (b.Y - o.Y)) - ((long)(a.Y - o.Y) * (b.X - o.X));

    /// <summary>Dot product of (prev - current) and (next - current): positive when the two edges point the same way.</summary>
    private static long Dot(GeometryCorner prev, GeometryCorner current, GeometryCorner next) =>
        ((long)(prev.X - current.X) * (next.X - current.X)) + ((long)(prev.Y - current.Y) * (next.Y - current.Y));

    private static bool SegmentsIntersect(GeometryCorner p1, GeometryCorner p2, GeometryCorner q1, GeometryCorner q2)
    {
        var d1 = Math.Sign(Cross(q1, q2, p1));
        var d2 = Math.Sign(Cross(q1, q2, p2));
        var d3 = Math.Sign(Cross(p1, p2, q1));
        var d4 = Math.Sign(Cross(p1, p2, q2));

        if (d1 != d2 && d3 != d4 && d1 != 0 && d2 != 0 && d3 != 0 && d4 != 0)
        {
            return true;
        }

        // Touching or collinear overlap counts as an intersection for non-adjacent walls.
        return (d1 == 0 && OnSegment(q1, q2, p1)) || (d2 == 0 && OnSegment(q1, q2, p2))
            || (d3 == 0 && OnSegment(p1, p2, q1)) || (d4 == 0 && OnSegment(p1, p2, q2));
    }

    private static bool OnSegment(GeometryCorner a, GeometryCorner b, GeometryCorner p) =>
        p.X >= Math.Min(a.X, b.X) && p.X <= Math.Max(a.X, b.X) && p.Y >= Math.Min(a.Y, b.Y) && p.Y <= Math.Max(a.Y, b.Y);
}
