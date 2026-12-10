using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Scenes;

namespace Spacecraft.Application.Reconstructions;

/// <summary>What placement needs to know about an active catalogue item.</summary>
public sealed record CatalogueCandidate(Guid Id, string Name, int WidthMm, int DepthMm, int HeightMm, int ElevationMm);

/// <summary>A photo with its wall and what was found in it. Width and height are the stored photo's pixels.</summary>
public sealed record AnalysedPhoto(PhotoAssignment Assignment, int Width, int Height, IReadOnlyList<Detection> Detections);

/// <summary>
/// Turns detections into a proposal (PLAN section 15.2, ADR-111). Each photo shows one wall: seen from inside the room
/// the wall's end corner is at the photo's left and its start corner at the right, so a box's horizontal centre gives a
/// point along the wall. Items face into the room; free-standing ones move off the wall the lower they sit in the photo.
/// Positions are proposals for the user to adjust, not measurements.
/// </summary>
public static class FurniturePlacement
{
    /// <summary>Gap left between an item's back and the wall.</summary>
    public const int WallGapMm = 20;

    /// <summary>Share of a box inside a door's box above which the object is taken to be in the next room.</summary>
    public const double AnotherRoomOverlap = 0.6;

    /// <summary>Boxes whose bottom is above this (fraction of photo height) suggest a wall-mounted item.</summary>
    public const double HighBoxBottom = 0.55;

    /// <summary>Boxes narrower or shorter than this (fraction of the photo) are too small to place: mostly noise.</summary>
    public const double MinBoxSide = 0.03;

    /// <summary>Overlap (intersection over union) above which two labels on one box are one object: the best label wins.</summary>
    public const double SameBoxOverlap = 0.7;

    /// <summary>Items at or above this score (and not seen through a doorway) are ticked in the review to start with.</summary>
    public const double SuggestScore = 0.4;

    /// <summary>Share of the smaller box inside another box of the same label above which both are one object.</summary>
    public const double SameLabelContainment = 0.5;

    public const int MaxAlternatives = 2;
    public const int MaxWindowsPerWall = 3;
    public const int DefaultDoorWidthMm = 820;
    public const int DoorHeightMm = 2040;
    public const int WindowHeightMm = 1200;
    public const int WindowSillMm = 900;

    public static Proposal Propose(RoomGeometry geometry, IReadOnlyList<AnalysedPhoto> photos, IReadOnlyList<CatalogueCandidate> catalogue)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        ArgumentNullException.ThrowIfNull(photos);
        ArgumentNullException.ThrowIfNull(catalogue);
        var walls = WallFrame.All(geometry);
        var items = new List<(ProposedItem Item, HashSet<Guid> Photos)>();
        var notInCatalogue = new List<Sighting>();
        var openings = new List<(DetectionLabel Label, AnalysedPhoto Photo, Detection Detection)>();
        var doorFound = false;

        foreach (var photo in photos)
        {
            if (!walls.TryGetValue(photo.Assignment.WallId, out var wall))
            {
                continue;
            }

            var detections = Clean(photo.Detections);
            var doors = detections.Where(d => d.Label == "door").Select(d => d.Box).ToList();
            doorFound |= doors.Count > 0;
            foreach (var detection in detections)
            {
                var label = DetectionLabels.Find(detection.Label);
                if (label is null)
                {
                    continue;
                }

                if (label.IsOpening)
                {
                    openings.Add((label, photo, detection));
                    continue;
                }

                var box = detection.Box.Normalised();
                var candidates = Rank(label, box, wall, photo, catalogue);
                if (candidates.Count == 0)
                {
                    notInCatalogue.Add(new Sighting(label.Name, photo.Assignment.PhotoId, box, Round(detection.Score)));
                    continue;
                }

                var anotherRoom = doors.Any(door => box.Area > 0 && box.IntersectionArea(door) / box.Area >= AnotherRoomOverlap && door.Contains(box.CentreX, box.CentreY));
                var chosen = candidates[0];
                var along = (int)Math.Round((1 - box.CentreX) * wall.LengthMm);
                var extra = label.Kind == LabelKind.FreeStanding ? FreeStandingExtra(box, wall, chosen) : 0;
                var (position, rotation, dimensions) = Place(wall, along, extra, chosen);
                var item = new ProposedItem(
                    string.Empty,
                    label.Name,
                    photo.Assignment.PhotoId,
                    box,
                    Round(detection.Score),
                    wall.Id,
                    along,
                    extra,
                    chosen.Id,
                    [.. candidates.Skip(1).Take(MaxAlternatives).Select(c => c.Id)],
                    position,
                    rotation,
                    dimensions,
                    anotherRoom,
                    1,
                    false);
                Merge(items, item);
            }
        }

        var numbered = items
            .Select((entry, i) => entry.Item with { Id = $"f{i + 1}", Suggested = entry.Item.Score >= SuggestScore && !entry.Item.AnotherRoom })
            .ToList();
        // Things we have no model for are listed once per label (the strongest sighting), for the review to mention.
        var missing = notInCatalogue.GroupBy(m => m.Label, StringComparer.Ordinal).Select(g => g.MaxBy(m => m.Score)!).ToList();
        return new Proposal(ReconstructionDocuments.SchemaVersion, numbered, ProposeOpenings(geometry, walls, openings), missing, doorFound);
    }

    /// <summary>
    /// Where a catalogue item goes for a point <paramref name="alongMm"/> from the wall's start corner and
    /// <paramref name="extraMm"/> beyond standing against it: centred on the point (kept on the wall), facing into the room,
    /// at the item's usual height above the floor.
    /// </summary>
    public static (ScenePosition Position, int RotationDeg, SceneDimensions Dimensions) Place(WallFrame wall, int alongMm, int extraMm, CatalogueCandidate item)
    {
        ArgumentNullException.ThrowIfNull(wall);
        ArgumentNullException.ThrowIfNull(item);
        var half = item.WidthMm / 2.0;
        var along = item.WidthMm >= wall.LengthMm ? wall.LengthMm / 2.0 : Math.Clamp(alongMm, half, wall.LengthMm - half);
        var minDistance = (item.DepthMm / 2.0) + WallGapMm;
        var maxDistance = Math.Max(minDistance, wall.DepthAcrossMm - minDistance);
        var distance = Math.Clamp(minDistance + Math.Max(0, extraMm), minDistance, maxDistance);
        var x = wall.Ax + (wall.Ux * along) + (wall.Nx * distance);
        var y = wall.Ay + (wall.Uy * along) + (wall.Ny * distance);
        var rotation = (int)Math.Round(Math.Atan2(wall.Nx, -wall.Ny) * 180 / Math.PI);
        rotation = ((rotation % 360) + 360) % 360;
        return (
            new ScenePosition((int)Math.Round(x), (int)Math.Round(y), item.ElevationMm),
            rotation,
            new SceneDimensions(item.WidthMm, item.DepthMm, item.HeightMm));
    }

    /// <summary>Catalogue items for a label, best first: nearest in estimated width and in the box's proportions.</summary>
    internal static List<CatalogueCandidate> Rank(DetectionLabel label, PhotoBox box, WallFrame wall, AnalysedPhoto photo, IReadOnlyList<CatalogueCandidate> catalogue)
    {
        var matches = catalogue.Where(c => label.Matches(c.Name)).ToList();
        if (matches.Count <= 1)
        {
            return matches;
        }

        var estimatedWidth = Math.Max(1, box.W * wall.LengthMm);
        var boxAspect = Math.Max(1e-3, box.W * photo.Width) / Math.Max(1e-3, box.H * photo.Height);
        var high = box.Bottom < HighBoxBottom;
        return [.. matches
            .OrderBy(c =>
                Math.Abs(Math.Log(estimatedWidth / c.WidthMm))
                + (0.5 * Math.Abs(Math.Log(boxAspect / ((double)c.WidthMm / c.HeightMm))))
                + (high != (c.ElevationMm > 0) ? 0.7 : 0))
            .ThenBy(c => c.Name, StringComparer.Ordinal)];
    }

    private static int FreeStandingExtra(PhotoBox box, WallFrame wall, CatalogueCandidate item)
    {
        // Lower in the photo means nearer the camera, so further from the wall; capped at the middle of the room.
        var t = Math.Clamp((box.Bottom - 0.6) / 0.4, 0, 1);
        var room = Math.Max(0, (wall.DepthAcrossMm / 2) - (item.DepthMm / 2.0) - WallGapMm);
        return (int)Math.Round(t * room);
    }

    /// <summary>
    /// One photo's detections worth placing, best first: boxes too small to be furniture are dropped, and where several
    /// labels share one box (OWLv2 scores every label for every box) only the best label is kept, as is the best of two
    /// boxes of one label where one mostly covers the other (a bed and its mattress).
    /// </summary>
    internal static List<Detection> Clean(IReadOnlyList<Detection> detections)
    {
        var kept = new List<Detection>();
        foreach (var detection in detections.OrderByDescending(d => d.Score))
        {
            var box = detection.Box.Normalised();
            if (box.W < MinBoxSide || box.H < MinBoxSide)
            {
                continue;
            }

            if (kept.Any(k => Overlap(k.Box, box) >= SameBoxOverlap
                || (k.Label == detection.Label && k.Box.IntersectionArea(box) / Math.Max(1e-9, Math.Min(k.Box.Area, box.Area)) >= SameLabelContainment)))
            {
                continue;
            }

            kept.Add(detection with { Box = box });
        }

        return kept;
    }

    private static double Overlap(PhotoBox a, PhotoBox b)
    {
        var intersection = a.IntersectionArea(b);
        var union = a.Area + b.Area - intersection;
        return union <= 0 ? 0 : intersection / union;
    }

    /// <summary>
    /// Photos of a room overlap a lot (the owner's seven bedroom photos each showed most of the room), so the same label
    /// seen in another photo is taken to be the same item, matched to the nearest one not already seen in that photo.
    /// Items found in one photo are never merged with each other: the proposal has as many of each kind of item as the
    /// photo showing most of them (two chairs side by side stay two chairs). The review adds or removes the rest.
    /// </summary>
    private static void Merge(List<(ProposedItem Item, HashSet<Guid> Photos)> items, ProposedItem item)
    {
        var best = -1;
        var bestDistance = double.MaxValue;
        for (var i = 0; i < items.Count; i++)
        {
            var (existing, photos) = items[i];
            if (existing.Label != item.Label || photos.Contains(item.PhotoId))
            {
                continue;
            }

            var distance = Math.Sqrt(Math.Pow(existing.Position.X - item.Position.X, 2) + Math.Pow(existing.Position.Y - item.Position.Y, 2));
            if (distance < bestDistance)
            {
                best = i;
                bestDistance = distance;
            }
        }

        if (best < 0)
        {
            items.Add((item, [item.PhotoId]));
            return;
        }

        var (kept, seenIn) = items[best];
        var keep = (kept.AnotherRoom, item.AnotherRoom) switch
        {
            (true, false) => item,
            (false, true) => kept,
            _ => item.Score > kept.Score ? item : kept,
        };
        seenIn.Add(item.PhotoId);
        items[best] = (keep with { AnotherRoom = kept.AnotherRoom && item.AnotherRoom, Sightings = kept.Sightings + item.Sightings }, seenIn);
    }

    private static List<ProposedOpening> ProposeOpenings(
        RoomGeometry geometry,
        IReadOnlyDictionary<string, WallFrame> walls,
        List<(DetectionLabel Label, AnalysedPhoto Photo, Detection Detection)> found)
    {
        // At most one door and a few windows per wall, strongest first; each must still leave a valid floor plan.
        var candidates = found
            .GroupBy(f => (f.Photo.Assignment.WallId, f.Label.Kind))
            .SelectMany(g => g.OrderByDescending(f => f.Detection.Score).Take(g.Key.Kind == LabelKind.Door ? 1 : MaxWindowsPerWall))
            .OrderByDescending(f => f.Detection.Score)
            .ToList();
        var used = geometry.Walls.Select(w => w.Id).Concat(geometry.Openings.Select(o => o.Id)).Concat(geometry.Corners.Select(c => c.Id)).ToHashSet(StringComparer.Ordinal);
        var accepted = new List<GeometryOpening>(geometry.Openings);
        var proposals = new List<ProposedOpening>();
        foreach (var (label, photo, detection) in candidates)
        {
            var wall = walls[photo.Assignment.WallId];
            var box = detection.Box.Normalised();
            var opening = OpeningFor(label.Kind, wall, box, geometry.CeilingHeightMm, NextId(used, label.Kind == LabelKind.Door ? "pd" : "pw"));
            if (opening is null || !RoomGeometryJson.Validate(geometry with { Openings = [.. accepted, opening] }).IsValid)
            {
                continue;
            }

            used.Add(opening.Id);
            accepted.Add(opening);
            proposals.Add(new ProposedOpening(
                opening.Id, opening.Type, opening.WallId, opening.OffsetMm, opening.WidthMm, opening.HeightMm, opening.SillMm,
                photo.Assignment.PhotoId, box, Round(detection.Score)));
        }

        return proposals;
    }

    private static GeometryOpening? OpeningFor(LabelKind kind, WallFrame wall, PhotoBox box, int ceilingMm, string id)
    {
        var start = (1 - box.Right) * wall.LengthMm;
        var end = (1 - box.X) * wall.LengthMm;
        var measured = end - start;
        int width;
        int height;
        int sill;
        if (kind == LabelKind.Door)
        {
            width = measured is >= 500 and <= 1400 ? (int)Math.Clamp(measured, 700, 1000) : DefaultDoorWidthMm;
            height = Math.Min(DoorHeightMm, ceilingMm);
            sill = 0;
        }
        else
        {
            width = (int)Math.Min(Math.Max(measured, 400), wall.LengthMm - 100);
            sill = WindowSillMm;
            height = Math.Min(WindowHeightMm, ceilingMm - sill);
            if (height < RoomGeometryLimits.MinOpeningSizeMm * 3)
            {
                return null;
            }
        }

        width = width / 10 * 10;
        if (width < RoomGeometryLimits.MinOpeningSizeMm || width > wall.LengthMm)
        {
            return null;
        }

        var offset = (int)Math.Clamp(Math.Round((((start + end) / 2) - (width / 2.0)) / 10) * 10, 0, wall.LengthMm - width);
        return kind == LabelKind.Door
            ? RoomShapes.Door(id, wall.Id, offset, width, height)
            : RoomShapes.Window(id, wall.Id, offset, width, height, sill);
    }

    private static string NextId(HashSet<string> used, string prefix)
    {
        for (var n = 1; ; n++)
        {
            var id = prefix + n.ToString(System.Globalization.CultureInfo.InvariantCulture);
            if (!used.Contains(id))
            {
                return id;
            }
        }
    }

    private static double Round(double score) => Math.Round(score, 3);
}

/// <summary>
/// A wall's interior face in plan coordinates: start corner A, unit direction U (A to B) and inward normal N. Stored
/// floor plans are counter-clockwise, so the room is on the left of A to B. <see cref="DepthAcrossMm"/> is how far the
/// room reaches from this wall.
/// </summary>
public sealed record WallFrame(string Id, double Ax, double Ay, double Ux, double Uy, double LengthMm, double DepthAcrossMm)
{
    public double Nx => -Uy;

    public double Ny => Ux;

    public static IReadOnlyDictionary<string, WallFrame> All(RoomGeometry geometry)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        var corners = geometry.Corners.ToDictionary(c => c.Id, StringComparer.Ordinal);
        var frames = new Dictionary<string, WallFrame>(StringComparer.Ordinal);
        foreach (var wall in geometry.Walls)
        {
            var a = corners[wall.From];
            var b = corners[wall.To];
            double dx = b.X - a.X;
            double dy = b.Y - a.Y;
            var length = Math.Sqrt((dx * dx) + (dy * dy));
            var ux = dx / length;
            var uy = dy / length;
            var depth = geometry.Corners.Max(c => ((c.X - a.X) * -uy) + ((c.Y - a.Y) * ux));
            frames[wall.Id] = new WallFrame(wall.Id, a.X, a.Y, ux, uy, length, depth);
        }

        return frames;
    }
}
