using Spacecraft.Domain.Catalogue;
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

    /// <summary>How far an item steps back towards its wall at a time until its footprint is inside the room.</summary>
    public const int FootprintStepMm = 50;

    /// <summary>Share of a box inside a door's box above which the object is taken to be in the next room.</summary>
    public const double AnotherRoomOverlap = 0.6;

    /// <summary>Boxes whose bottom is above this (fraction of photo height) suggest a wall-mounted item.</summary>
    public const double HighBoxBottom = 0.55;

    /// <summary>Boxes narrower or shorter than this (fraction of the photo) are too small to place: mostly noise.</summary>
    public const double MinBoxSide = 0.03;

    /// <summary>Overlap (intersection over union) above which two labels on one box are one object: the best label wins.</summary>
    public const double SameBoxOverlap = 0.7;

    /// <summary>
    /// Items at or above this score (and not seen through a doorway) are ticked in the review to start with; a label with
    /// its own minimum score needs <see cref="SuggestMargin"/> more than that minimum.
    /// </summary>
    public const double SuggestScore = 0.4;

    public const double SuggestMargin = 0.1;

    /// <summary>
    /// The photo tutorial asks for the phone held level at chest height, so the middle of the photo is about this high
    /// on the wall; a wall-mounted item's height is measured from there (ADR-118).
    /// </summary>
    public const int CameraHeightMm = 1300;

    /// <summary>
    /// A catalogue item usually this high or higher hangs on the wall (wall cabinet, cooker hood, mirror cabinet), so it
    /// is placed like a wall-mounted one whatever label found it: OWLv2 calls upper cupboards "cabinet".
    /// </summary>
    public const int HangingFromMm = 1000;

    /// <summary>
    /// A hanging item's height from the photo stays within this of its catalogue height: the model is the ruler, so a
    /// model much bigger than the real thing (an 800 mm towel rail for a towel ring) would otherwise end up on the floor.
    /// </summary>
    public const int HeightRangeMm = 600;

    /// <summary>Share of the smaller box inside another box of the same label above which both are one object.</summary>
    public const double SameLabelContainment = 0.5;

    /// <summary>
    /// A door box this close to the photo's left or right edge is cut off by the frame: on the owner's photos that was
    /// always the open door leaf beside the camera or a door on the next wall, never a door on the photo's own wall.
    /// </summary>
    public const double DoorEdgeMargin = 0.01;

    /// <summary>A door is at least this share of the photo wide (thinner boxes were door edges) and high.</summary>
    public const double MinDoorWidth = 0.07;

    public const double MinDoorHeight = 0.4;

    /// <summary>A door is at least this many times taller than wide, in pixels.</summary>
    public const double MinDoorAspect = 1.6;

    /// <summary>A door reaches the floor: its bottom edge is in the lower part of the photo (cabinet doors are higher).</summary>
    public const double DoorBottomFrom = 0.65;

    /// <summary>Share of a door box inside a stronger furniture box above which it is that furniture's door (a wardrobe's).</summary>
    public const double FurnitureDoorOverlap = 0.6;

    /// <summary>A window's height and sill from the photo stay within these (ADR-124).</summary>
    public const int MinWindowHeightMm = 300;

    public const int MaxWindowHeightMm = 2400;
    public const int MaxWindowSillMm = 1500;

    /// <summary>Same-model items against one wall whose centres are closer than this share of their width overlap: one object.</summary>
    public const double OverlapShare = 0.9;

    public const int MaxAlternatives = 2;
    public const int MaxWindowsPerWall = 3;
    public const int DefaultDoorWidthMm = 820;
    public const int DoorHeightMm = 2040;
    public const int WindowHeightMm = 1200;
    public const int WindowSillMm = 900;

    /// <summary>A labelled box's sides are kept between these (ADR-119).</summary>
    public const int MinBoxMm = 100;

    public const int MaxBoxMm = 3000;

    /// <summary>A box is at most this deep: a photo shows width and height, not depth.</summary>
    public const int MaxBoxDepthMm = 600;

    /// <summary>
    /// <paramref name="box"/> is the "Box" catalogue item, when active: anything found with no model in
    /// <paramref name="catalogue"/> becomes a box at the size seen in the photo, rather than only being listed.
    /// </summary>
    public static Proposal Propose(RoomGeometry geometry, IReadOnlyList<AnalysedPhoto> photos, IReadOnlyList<CatalogueCandidate> catalogue, CatalogueCandidate? box = null)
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

            var cleaned = Clean([.. photo.Detections.Where(d => d.Score >= (DetectionLabels.Find(d.Label)?.MinScore ?? 0))]);
            var detections = cleaned.Where(d => d.Label != "door" || LooksLikeDoor(d, photo, cleaned)).ToList();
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

                var seen = detection.Box.Normalised();
                var candidates = Rank(label, seen, wall, photo, catalogue);
                var isBox = candidates.Count == 0;
                if (isBox && box is null)
                {
                    notInCatalogue.Add(new Sighting(label.Name, photo.Assignment.PhotoId, seen, Round(detection.Score)));
                    continue;
                }

                var anotherRoom = doors.Any(door => seen.Area > 0 && seen.IntersectionArea(door) / seen.Area >= AnotherRoomOverlap && door.Contains(seen.CentreX, seen.CentreY));

                var chosen = AtHeight(label, seen, isBox ? SizedBox(box!, seen, wall, photo, geometry.CeilingHeightMm) : candidates[0], geometry.CeilingHeightMm);
                var along = (int)Math.Round((1 - seen.CentreX) * wall.LengthMm);
                var extra = label.Kind switch
                {
                    LabelKind.FreeStanding => FreeStandingExtra(seen, wall, along, chosen),
                    LabelKind.Ceiling => CeilingExtra(wall, along, chosen),
                    _ => 0,
                };
                var (position, rotation, dimensions) = Place(wall, along, extra, chosen);
                var item = new ProposedItem(
                    string.Empty,
                    label.Name,
                    photo.Assignment.PhotoId,
                    seen,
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
                    false,
                    isBox);
                Merge(items, item);
            }
        }

        Collapse(items, walls);
        var numbered = items
            .Select((entry, i) => entry.Item with { Id = $"f{i + 1}", Suggested = entry.Item.Score >= SuggestFrom(entry.Item.Label) && !entry.Item.AnotherRoom })
            .ToList();
        // Things we have no model for are listed once per label (the strongest sighting), for the review to mention.
        var missing = notInCatalogue.GroupBy(m => m.Label, StringComparer.Ordinal).Select(g => g.MaxBy(m => m.Score)!).ToList();
        var curtains = numbered.Where(i => i.Label is "curtains" or "blinds" && !i.AnotherRoom).ToList();
        return new Proposal(ReconstructionDocuments.SchemaVersion, numbered, ProposeOpenings(geometry, walls, openings, curtains), missing, doorFound);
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
        var maxDistance = Math.Max(minDistance, wall.DepthAt(along) - minDistance);
        var distance = Math.Clamp(minDistance + Math.Max(0, extraMm), minDistance, maxDistance);

        // In an L-shaped or boxed-out room the straight line out from the wall can be clear while a wide item's corner
        // would still reach past an inside corner: step back towards the wall until the whole footprint is in the room.
        while (distance > minDistance && !wall.FootprintInside(along, distance, item.WidthMm, item.DepthMm))
        {
            distance = Math.Max(minDistance, distance - FootprintStepMm);
        }

        var x = wall.Ax + (wall.Ux * along) + (wall.Nx * distance);
        var y = wall.Ay + (wall.Uy * along) + (wall.Ny * distance);
        var rotation = (int)Math.Round(Math.Atan2(wall.Nx, -wall.Ny) * 180 / Math.PI);
        rotation = ((rotation % 360) + 360) % 360;
        return (
            new ScenePosition((int)Math.Round(x), (int)Math.Round(y), item.ElevationMm),
            rotation,
            new SceneDimensions(item.WidthMm, item.DepthMm, item.HeightMm));
    }

    /// <summary>The score from which an item of <paramref name="label"/> starts ticked in the review.</summary>
    public static double SuggestFrom(string label) => Math.Max(SuggestScore, (DetectionLabels.Find(label)?.MinScore ?? 0) + SuggestMargin);

    /// <summary>
    /// <paramref name="item"/> at the height its kind of label needs: a wall-mounted item (or one that usually hangs, see
    /// <see cref="HangingFromMm"/>) where it sits in the photo,
    /// using its own real height as the ruler (its box's height in the photo is that many millimetres on the wall), and a
    /// ceiling item hanging from the ceiling, both kept under the ceiling; anything else at the catalogue height.
    /// Accepting a different model in the review calls this again, so the new model hangs at the same place.
    /// </summary>
    public static CatalogueCandidate AtHeight(string label, PhotoBox seen, CatalogueCandidate item, int ceilingMm)
    {
        ArgumentNullException.ThrowIfNull(label);
        return DetectionLabels.Find(label) is { } found ? AtHeight(found, seen, item, ceilingMm) : item;
    }

    internal static CatalogueCandidate AtHeight(DetectionLabel label, PhotoBox seen, CatalogueCandidate item, int ceilingMm)
    {
        ArgumentNullException.ThrowIfNull(label);
        ArgumentNullException.ThrowIfNull(seen);
        ArgumentNullException.ThrowIfNull(item);
        var highest = Math.Max(0, ceilingMm - item.HeightMm);
        if (label.Kind == LabelKind.Ceiling)
        {
            return item with { ElevationMm = highest };
        }

        if (label.Kind != LabelKind.WallMounted && item.ElevationMm < HangingFromMm)
        {
            return item;
        }

        var elevation = seen.H >= MinBoxSide
            ? (int)(Math.Round((CameraHeightMm + ((0.5 - seen.Bottom) * item.HeightMm / seen.H)) / 10) * 10)
            : item.ElevationMm;
        // The Box has no usual height, so only the floor and ceiling limit it.
        var usual = item.Id != CatalogueRules.BoxItemId;
        var lowest = Math.Min(usual ? Math.Max(0, item.ElevationMm - HeightRangeMm) : 0, highest);
        var top = Math.Max(lowest, usual ? Math.Min(highest, item.ElevationMm + HeightRangeMm) : highest);
        return item with { ElevationMm = Math.Clamp(elevation, lowest, top) };
    }

    /// <summary>A box's label in the scene: the detection label with a capital ("air conditioner" is "Air conditioner").</summary>
    public static string BoxLabel(string label)
    {
        ArgumentNullException.ThrowIfNull(label);
        return label.Length == 0 ? label : string.Concat(label[..1].ToUpperInvariant(), label.AsSpan(1));
    }

    /// <summary>
    /// The "Box" item at the size seen in the photo: the width from the share of the wall the box covers, the height from
    /// the box's proportions in the photo (no higher than the ceiling), and a depth guessed from the width.
    /// </summary>
    internal static CatalogueCandidate SizedBox(CatalogueCandidate box, PhotoBox seen, WallFrame wall, AnalysedPhoto photo, int ceilingMm)
    {
        static int Side(double mm, int max) => (int)Math.Clamp(Math.Round(mm / 10) * 10, MinBoxMm, Math.Max(MinBoxMm, max));
        var width = Side(seen.W * wall.LengthMm, MaxBoxMm);
        var aspect = Math.Max(1e-3, seen.H * photo.Height) / Math.Max(1e-3, seen.W * photo.Width);
        var height = Side(width * aspect, Math.Min(MaxBoxMm, ceilingMm));
        var depth = Side(width / 2.0, MaxBoxDepthMm);
        return box with { WidthMm = width, DepthMm = depth, HeightMm = height, ElevationMm = 0 };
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

    /// <summary>A ceiling light or fan goes halfway across the room from where it is along the wall.</summary>
    private static int CeilingExtra(WallFrame wall, int alongMm, CatalogueCandidate item) =>
        (int)Math.Round(Math.Max(0, (wall.DepthAt(alongMm) / 2) - (item.DepthMm / 2.0) - WallGapMm));

    private static int FreeStandingExtra(PhotoBox box, WallFrame wall, int alongMm, CatalogueCandidate item)
    {
        // Lower in the photo means nearer the camera, so further from the wall; capped at the middle of the room, measured
        // straight out from where the item is along the wall.
        var t = Math.Clamp((box.Bottom - 0.6) / 0.4, 0, 1);
        var room = Math.Max(0, (wall.DepthAt(alongMm) / 2) - (item.DepthMm / 2.0) - WallGapMm);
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
        List<(DetectionLabel Label, AnalysedPhoto Photo, Detection Detection)> found,
        List<ProposedItem> curtains)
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
            var opening = OpeningFor(label.Kind, wall, box, photo, geometry.CeilingHeightMm, NextId(used, label.Kind == LabelKind.Door ? "pd" : "pw"));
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

        // Curtains and blinds hide the window they hang in front of, and OWLv2 then rarely sees "window". On a wall where
        // the proposal hangs curtains and no window was found, propose one behind them, unticked: as wide as the placed
        // curtains (a photo box often holds one panel of two, so the model's width is the better guess).
        var windowWalls = proposals.Where(p => p.Type == "window").Select(p => p.WallId).ToHashSet(StringComparer.Ordinal);
        foreach (var onWall in curtains.GroupBy(c => c.WallId, StringComparer.Ordinal).Where(g => !windowWalls.Contains(g.Key)))
        {
            var wall = walls[onWall.Key];
            var start = Math.Max(0, onWall.Min(c => c.AlongMm - (c.DimensionsMm.W / 2.0)));
            var end = Math.Min(wall.LengthMm, onWall.Max(c => c.AlongMm + (c.DimensionsMm.W / 2.0)));
            var strongest = onWall.MaxBy(c => c.Score)!;
            var opening = CurtainWindow(wall, start, end, geometry.CeilingHeightMm, NextId(used, "pw"));
            if (opening is null || !RoomGeometryJson.Validate(geometry with { Openings = [.. accepted, opening] }).IsValid)
            {
                continue;
            }

            used.Add(opening.Id);
            accepted.Add(opening);
            proposals.Add(new ProposedOpening(
                opening.Id, opening.Type, opening.WallId, opening.OffsetMm, opening.WidthMm, opening.HeightMm, opening.SillMm,
                strongest.PhotoId, strongest.Box, strongest.Score, Suggested: false, BehindCurtains: true));
        }

        return proposals;
    }

    /// <summary>
    /// True when a door detection looks like a door in this wall (ADR-124): inside the frame, upright, tall, reaching the
    /// floor, and not mostly inside a stronger furniture box from the same photo (a wardrobe's or cupboard's doors).
    /// </summary>
    internal static bool LooksLikeDoor(Detection door, AnalysedPhoto photo, IReadOnlyList<Detection> photoDetections)
    {
        var box = door.Box.Normalised();
        if (box.X <= DoorEdgeMargin || box.Right >= 1 - DoorEdgeMargin || box.W < MinDoorWidth || box.H < MinDoorHeight || box.Bottom < DoorBottomFrom)
        {
            return false;
        }

        if (box.H * photo.Height < MinDoorAspect * box.W * photo.Width)
        {
            return false;
        }

        return !photoDetections.Any(d =>
            d.Score > door.Score
            && DetectionLabels.Find(d.Label) is { IsOpening: false }
            && box.IntersectionArea(d.Box.Normalised()) / Math.Max(1e-9, box.Area) >= FurnitureDoorOverlap);
    }

    /// <summary>
    /// Same-model items placed against one wall so close that they overlap are one object found as several boxes (a
    /// wardrobe's three doors as three tall cupboards, ADR-124): they are repacked side by side, as many as fit in the
    /// width the boxes covered, keeping the strongest sighting's details.
    /// </summary>
    internal static void Collapse(List<(ProposedItem Item, HashSet<Guid> Photos)> items, IReadOnlyDictionary<string, WallFrame> walls)
    {
        bool Overlapping(ProposedItem a, ProposedItem b) =>
            a.CatalogueItemId == b.CatalogueItemId
            && string.Equals(a.WallId, b.WallId, StringComparison.Ordinal)
            && Math.Abs(a.AlongMm - b.AlongMm) < OverlapShare * a.DimensionsMm.W
            && Math.Abs(a.Position.ElevationMm - b.Position.ElevationMm) < 100
            && Math.Abs(a.ExtraMm - b.ExtraMm) < a.DimensionsMm.D;

        var groups = new List<List<int>>();
        for (var i = 0; i < items.Count; i++)
        {
            var joined = groups.Where(g => g.Any(j => Overlapping(items[j].Item, items[i].Item))).ToList();
            var merged = joined.SelectMany(g => g).Append(i).ToList();
            groups.RemoveAll(joined.Contains);
            groups.Add(merged);
        }

        var result = new List<(ProposedItem Item, HashSet<Guid> Photos)>();
        foreach (var group in groups.Select(g => g.Order().ToList()))
        {
            if (group.Count == 1 || !walls.TryGetValue(items[group[0]].Item.WallId, out var wall))
            {
                result.AddRange(group.Select(i => items[i]));
                continue;
            }

            var members = group.Select(i => items[i]).ToList();
            var strongest = members.MaxBy(m => m.Item.Score);
            var width = strongest.Item.DimensionsMm.W;
            var start = members.Min(m => m.Item.AlongMm - (width / 2.0));
            var end = members.Max(m => m.Item.AlongMm + (width / 2.0));
            var count = Math.Clamp((int)Math.Floor((end - start) / width), 1, members.Count);
            var first = ((start + end) / 2) - (count * width / 2.0) + (width / 2.0);
            var sightings = members.Sum(m => m.Item.Sightings);
            var photos = members.SelectMany(m => m.Photos).ToHashSet();
            for (var k = 0; k < count; k++)
            {
                var along = (int)Math.Round(first + (k * width));
                var shift = along - strongest.Item.AlongMm;
                var position = strongest.Item.Position with
                {
                    X = (int)Math.Round(strongest.Item.Position.X + (wall.Ux * shift)),
                    Y = (int)Math.Round(strongest.Item.Position.Y + (wall.Uy * shift)),
                };
                result.Add((strongest.Item with { AlongMm = along, Position = position, Sightings = sightings }, photos));
            }
        }

        items.Clear();
        items.AddRange(result);
    }

    private static GeometryOpening? OpeningFor(LabelKind kind, WallFrame wall, PhotoBox box, AnalysedPhoto photo, int ceilingMm, string id)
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
            (height, sill) = MeasuredWindow(box, wall, photo, ceilingMm);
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

    /// <summary>
    /// A window's height and sill from its box (ADR-124). The photo is taken to span the wall's length across, so one
    /// unit of the photo's height is <c>length × height / width</c> millimetres, and its middle is at
    /// <see cref="CameraHeightMm"/> (the tutorial's chest height). Kept within the window limits and under the ceiling.
    /// </summary>
    internal static (int HeightMm, int SillMm) MeasuredWindow(PhotoBox box, WallFrame wall, AnalysedPhoto photo, int ceilingMm)
    {
        var mmPerUnit = wall.LengthMm * photo.Height / Math.Max(1.0, photo.Width);
        var height = (int)Math.Clamp(Math.Round(box.H * mmPerUnit / 10, MidpointRounding.AwayFromZero) * 10, MinWindowHeightMm, MaxWindowHeightMm);
        var sill = (int)Math.Clamp(
            Math.Round((CameraHeightMm + ((0.5 - box.Bottom) * mmPerUnit)) / 10, MidpointRounding.AwayFromZero) * 10, 0, MaxWindowSillMm);
        return Fit(height, sill, ceilingMm);
    }

    /// <summary>
    /// A window behind curtains: as wide as the curtains cover, with the usual height and sill (the curtains hide where
    /// the window's edges are), fitted under the ceiling.
    /// </summary>
    private static GeometryOpening? CurtainWindow(WallFrame wall, double start, double end, int ceilingMm, string id)
    {
        var width = (int)Math.Min(Math.Max(end - start, 400), wall.LengthMm - 100) / 10 * 10;
        var (height, sill) = Fit(WindowHeightMm, WindowSillMm, ceilingMm);
        if (width < RoomGeometryLimits.MinOpeningSizeMm || height < RoomGeometryLimits.MinOpeningSizeMm * 3)
        {
            return null;
        }

        var offset = (int)Math.Clamp(Math.Round((((start + end) / 2) - (width / 2.0)) / 10) * 10, 0, wall.LengthMm - width);
        return RoomShapes.Window(id, wall.Id, offset, width, height, sill);
    }

    /// <summary>Lowers the sill, then shortens the window, until it fits under the ceiling with 100 mm to spare.</summary>
    private static (int HeightMm, int SillMm) Fit(int height, int sill, int ceilingMm)
    {
        var room = ceilingMm - 100;
        sill = Math.Max(0, Math.Min(sill, room - height));
        height = Math.Min(height, room - sill);
        return (height, sill);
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
/// room reaches from this wall at its furthest; <see cref="DepthAt"/> measures straight out from one point, which is what
/// matters in rooms that aren't rectangles (ADR-120).
/// </summary>
public sealed record WallFrame(string Id, double Ax, double Ay, double Ux, double Uy, double LengthMm, double DepthAcrossMm)
{
    public double Nx => -Uy;

    public double Ny => Ux;

    /// <summary>Every wall of the room as a segment, for <see cref="DepthAt"/> and <see cref="FootprintInside"/>.</summary>
    public IReadOnlyList<(double Ax, double Ay, double Bx, double By)> Room { get; init; } = [];

    /// <summary>How far the room reaches straight out from the point <paramref name="alongMm"/> along this wall.</summary>
    public double DepthAt(double alongMm)
    {
        var px = Ax + (Ux * alongMm) + (Nx * 0.5);
        var py = Ay + (Uy * alongMm) + (Ny * 0.5);
        var nearest = double.PositiveInfinity;
        foreach (var (ax, ay, bx, by) in Room)
        {
            // Ray P + t N against segment A + s (B - A): solve with 2D cross products.
            var ex = bx - ax;
            var ey = by - ay;
            var denominator = (Nx * ey) - (Ny * ex);
            if (Math.Abs(denominator) < 1e-9)
            {
                continue;
            }

            var t = (((ax - px) * ey) - ((ay - py) * ex)) / denominator;
            var s = (((ax - px) * Ny) - ((ay - py) * Nx)) / denominator;
            if (t > 0 && s >= -1e-9 && s <= 1 + 1e-9)
            {
                nearest = Math.Min(nearest, t + 0.5);
            }
        }

        return double.IsPositiveInfinity(nearest) ? DepthAcrossMm : Math.Min(nearest, DepthAcrossMm);
    }

    /// <summary>True when an item centred <paramref name="distanceMm"/> out from <paramref name="alongMm"/>, facing into the room, lies inside it.</summary>
    public bool FootprintInside(double alongMm, double distanceMm, double widthMm, double depthMm)
    {
        if (Room.Count == 0)
        {
            return true;
        }

        var cx = Ax + (Ux * alongMm) + (Nx * distanceMm);
        var cy = Ay + (Uy * alongMm) + (Ny * distanceMm);
        foreach (var (u, n) in new[] { (-1, -1), (1, -1), (1, 1), (-1, 1) })
        {
            // A hair inside the footprint, so an item flush with another wall still counts as inside.
            var x = cx + (Ux * u * ((widthMm / 2) - 1)) + (Nx * n * ((depthMm / 2) - 1));
            var y = cy + (Uy * u * ((widthMm / 2) - 1)) + (Ny * n * ((depthMm / 2) - 1));
            if (!Inside(x, y))
            {
                return false;
            }
        }

        return true;
    }

    private bool Inside(double x, double y)
    {
        var inside = false;
        foreach (var (ax, ay, bx, by) in Room)
        {
            if ((ay > y) != (by > y) && x < ax + ((y - ay) * (bx - ax) / (by - ay)))
            {
                inside = !inside;
            }
        }

        return inside;
    }

    public static IReadOnlyDictionary<string, WallFrame> All(RoomGeometry geometry)
    {
        ArgumentNullException.ThrowIfNull(geometry);
        var corners = geometry.Corners.ToDictionary(c => c.Id, StringComparer.Ordinal);
        var frames = new Dictionary<string, WallFrame>(StringComparer.Ordinal);
        var room = geometry.Walls.Select(w => ((double)corners[w.From].X, (double)corners[w.From].Y, (double)corners[w.To].X, (double)corners[w.To].Y)).ToList();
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
            frames[wall.Id] = new WallFrame(wall.Id, a.X, a.Y, ux, uy, length, depth) { Room = room };
        }

        return frames;
    }
}
