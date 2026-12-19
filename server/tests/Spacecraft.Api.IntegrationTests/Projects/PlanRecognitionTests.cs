using OpenCvSharp;
using Spacecraft.Domain.Projects;
using Spacecraft.Infrastructure.Projects.PlanRecognition;
using CvScalar = OpenCvSharp.Scalar;

namespace Spacecraft.Api.IntegrationTests.Projects;

/// <summary>
/// Find rooms (PLAN 22.3, 22.6; ADR-154) on plans drawn by <see cref="PlanDrawings"/>, scored against the drawing's
/// truth as in docs/PHASE16-SPIKE.md: a room is found when a suggestion covers it with an IoU of at least 0.9, and an
/// opening when a suggested one's middle is within 500 mm of it.
/// </summary>
public sealed class PlanRecognitionTests
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    internal sealed record Score(int Rooms, int Found, int Openings, int OpeningsFound, int TypesRight, int Suggestions);

    /// <summary>Scores 16 drawn plans of each style; writes the report to the file named by PLAN_MEASURE_OUT. Run on its own.</summary>
    [Fact(Explicit = true)]
    public void Measure()
    {
        var report = new System.Text.StringBuilder();
        foreach (var style in PlanDrawings.Styles)
        {
            var total = new Score(0, 0, 0, 0, 0, 0);
            var full = 0;
            var plans = 0;
            for (var seed = 1; seed <= 16; seed++)
            {
                using var plan = PlanDrawings.House(seed, style);
                var clock = System.Diagnostics.Stopwatch.StartNew();
                var score = Rate(plan, Find(plan));
                report.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"{style} {seed}: rooms {score.Found}/{score.Rooms}, openings {score.OpeningsFound}/{score.Openings} ({score.TypesRight} typed), suggestions {score.Suggestions}, {clock.ElapsedMilliseconds} ms");
                total = new Score(total.Rooms + score.Rooms, total.Found + score.Found, total.Openings + score.Openings, total.OpeningsFound + score.OpeningsFound, total.TypesRight + score.TypesRight, total.Suggestions + score.Suggestions);
                full += score.Found == score.Rooms && score.Suggestions == score.Rooms ? 1 : 0;
                plans++;
            }

            report.AppendLine(System.Globalization.CultureInfo.InvariantCulture, $"== {style}: rooms {total.Found}/{total.Rooms}, openings {total.OpeningsFound}/{total.Openings}, typed {total.TypesRight}, fully right {full}/{plans}");
        }

        File.WriteAllText(Environment.GetEnvironmentVariable("PLAN_MEASURE_OUT") ?? Path.Combine(Path.GetTempPath(), "plan-measure.txt"), report.ToString());
    }

    /// <summary>Writes each drawing in PLAN_DUMP ("style:seed,...") and its suggestions to the folder PLAN_DUMP_DIR, to look at.</summary>
    [Fact(Explicit = true)]
    public void Dump()
    {
        var folder = Environment.GetEnvironmentVariable("PLAN_DUMP_DIR") ?? Path.GetTempPath();
        foreach (var item in (Environment.GetEnvironmentVariable("PLAN_DUMP") ?? "solid:1").Split(','))
        {
            var (style, seed) = (item.Split(':')[0], int.Parse(item.Split(':')[1], System.Globalization.CultureInfo.InvariantCulture));
            using var plan = PlanDrawings.House(seed, style);
            var width = plan.Image.Width;
            var scale = Math.Min(1.0, PlanRecognizer.WorkingEdge / (double)Math.Max(width, plan.Image.Height));
            using var small = plan.Image.Resize(new Size(Math.Round(width * scale), Math.Round(plan.Image.Height * scale)), 0, 0, InterpolationFlags.Area);
            small.GetArray(out byte[] pixels);
            var toImage = width / (double)small.Width;
            var (solidReading, hollowReading) = PlanRecognizer.ReadBoth(pixels, small.Width, small.Height, plan.MmPerPx * toImage, _ct, (name, mat) => Cv2.ImWrite(Path.Combine(folder, $"{style}-{seed}-{name}.png"), mat));
            foreach (var (name, reading) in new[] { ("solid", solidReading), ("hollow", hollowReading) })
            {
                var set = PlanSuggestions.Build(reading, toImage, width, plan.Image.Height, plan.MmPerPx);
                var rated = Rate(plan, set);
                File.AppendAllText(Path.Combine(folder, "readings.txt"), $"{style}:{seed} mm {plan.MmPerPx * toImage:0.000} walls {plan.InsideWallMm / (plan.MmPerPx * toImage):0.0}/{plan.OutsideWallMm / (plan.MmPerPx * toImage):0.0} {name}: wall {reading.WallPx:0.0} px, rooms {reading.Rooms.Count} cover {reading.Rooms.Sum(r => r.AreaPx):0}, good {rated.Found}/{rated.Rooms}{Environment.NewLine}");
            }

            var found = Find(plan);
            using var colour = new Mat();
            Cv2.CvtColor(plan.Image, colour, ColorConversionCodes.GRAY2BGR);
            foreach (var room in found.Rooms)
            {
                var points = room.Points.Select(p => new Point((int)Math.Round(p.X), (int)Math.Round(p.Y))).ToArray();
                colour.Polylines([points], true, new CvScalar(40, 160, 40), 3);
                foreach (var opening in room.Openings)
                {
                    var a = room.Points[opening.WallIndex];
                    var b = room.Points[(opening.WallIndex + 1) % room.Points.Count];
                    var from = new Point((int)(a.X + ((b.X - a.X) * opening.From)), (int)(a.Y + ((b.Y - a.Y) * opening.From)));
                    var to = new Point((int)(a.X + ((b.X - a.X) * opening.To)), (int)(a.Y + ((b.Y - a.Y) * opening.To)));
                    colour.Line(from, to, opening.Type == "door" ? new CvScalar(0, 0, 220) : opening.Type == "window" ? new CvScalar(220, 120, 0) : new CvScalar(0, 160, 220), 5);
                }
            }

            Cv2.ImWrite(Path.Combine(folder, $"{style}-{seed}-input.png"), plan.Image);
            Cv2.ImWrite(Path.Combine(folder, $"{style}-{seed}.png"), colour);
        }
    }

    // ---- Pinned scores (measured with Measure on seeds 1 to 16, 2026-12-19) ----

    /// <summary>
    /// Solid, grey-filled and scanned plans: every room on every plan measured (174 of 174 in each style over 16 seeds);
    /// here, four plans each must come out fully right, with nine in ten openings found.
    /// </summary>
    [Theory]
    [InlineData("solid")]
    [InlineData("grey")]
    [InlineData("scanned")]
    public void Clean_plans_come_out_right(string style)
    {
        var total = new Score(0, 0, 0, 0, 0, 0);
        for (var seed = 1; seed <= 4; seed++)
        {
            using var plan = PlanDrawings.House(seed, style);
            var found = Find(plan);
            var score = Rate(plan, found);
            ShouldBeSavable(plan, found);
            score.Found.Should().Be(score.Rooms, $"every room of {style} plan {seed} is found");
            score.Suggestions.Should().Be(score.Rooms, $"{style} plan {seed} has no extra rooms");
            total = Add(total, score);
        }

        ((double)total.OpeningsFound / total.Openings).Should().BeGreaterThanOrEqualTo(0.9);
        ((double)total.TypesRight / total.OpeningsFound).Should().BeGreaterThanOrEqualTo(0.75);
    }

    /// <summary>Hatched walls: 91 % of rooms over 16 seeds; seeds 1 to 6 hold 61 of 70.</summary>
    [Fact]
    public void Hatched_plans_come_out_mostly_right()
    {
        var total = Seeds("hatched", 6);
        ((double)total.Found / total.Rooms).Should().BeGreaterThanOrEqualTo(0.85);
        ((double)total.OpeningsFound / total.Openings).Should().BeGreaterThanOrEqualTo(0.85);
    }

    /// <summary>
    /// Walls drawn as two lines: 64 % of rooms over 16 seeds; seeds 1 to 6 hold 46 of 70. Furniture against a wall and
    /// cupboard lines fill in with the walls and split rooms, which the user corrects (PLAN 22.8).
    /// </summary>
    [Fact]
    public void Two_line_plans_come_out_partly_right()
    {
        var total = Seeds("outline", 6);
        ((double)total.Found / total.Rooms).Should().BeGreaterThanOrEqualTo(0.6);
    }

    private Score Seeds(string style, int count)
    {
        var total = new Score(0, 0, 0, 0, 0, 0);
        for (var seed = 1; seed <= count; seed++)
        {
            using var plan = PlanDrawings.House(seed, style);
            var found = Find(plan);
            ShouldBeSavable(plan, found);
            total = Add(total, Rate(plan, found));
        }

        return total;
    }

    private static Score Add(Score a, Score b) =>
        new(a.Rooms + b.Rooms, a.Found + b.Found, a.Openings + b.Openings, a.OpeningsFound + b.OpeningsFound, a.TypesRight + b.TypesRight, a.Suggestions + b.Suggestions);

    /// <summary>Every suggestion passes the draft's own checks, as the save will run them, and walls are at least 100 mm.</summary>
    private static void ShouldBeSavable(DrawnPlan plan, PlanSuggestionSet found)
    {
        new FloorPlanDraft(FloorPlanDraft.CurrentSchemaVersion, found.Rooms).Problems(plan.Image.Width, plan.Image.Height).Should().BeEmpty();
        found.Rooms.Should().OnlyContain(r => r.Suggested && r.Points.Count >= 3);
        foreach (var room in found.Rooms)
        {
            for (var i = 0; i < room.Points.Count; i++)
            {
                var a = room.Points[i];
                var b = room.Points[(i + 1) % room.Points.Count];
                (Math.Sqrt(((b.X - a.X) * (b.X - a.X)) + ((b.Y - a.Y) * (b.Y - a.Y))) * plan.MmPerPx).Should().BeGreaterThanOrEqualTo(100);
            }
        }
    }

    // ---- A plan with known sizes ----

    [Fact]
    public void Two_rooms_are_found_at_their_sizes_with_the_door_between_them()
    {
        using var plan = PlanDrawings.TwoRooms();
        var found = Find(plan);

        found.Rooms.Should().HaveCount(2);
        found.Doors.Should().Be(1);
        found.Windows.Should().Be(0);
        found.Rooms.Select(r => r.Name).Should().Equal("Room 1", "Room 2");
        found.Rooms.Select(r => r.Id).Should().Equal("s1", "s2");

        // Inside faces: 4000 and 3000 mm cells, a 230 mm outside wall and a 110 mm wall between them.
        var sizes = found.Rooms.Select(r => (
            Width: (r.Points.Max(p => p.X) - r.Points.Min(p => p.X)) * plan.MmPerPx,
            Depth: (r.Points.Max(p => p.Y) - r.Points.Min(p => p.Y)) * plan.MmPerPx)).OrderByDescending(s => s.Width).ToList();
        sizes[0].Width.Should().BeApproximately(4000 - 115 - 55, 50);
        sizes[1].Width.Should().BeApproximately(3000 - 115 - 55, 50);
        sizes.Should().OnlyContain(s => Math.Abs(s.Depth - (3500 - 230)) <= 50);
        found.Rooms.Should().OnlyContain(r => r.Points.Count == 4);

        // The door is on the wall the rooms share: the left room's right side.
        var left = found.Rooms.MinBy(r => r.Points.Min(p => p.X))!;
        var door = found.Rooms.SelectMany(r => r.Openings.Select(o => (Room: r, Opening: o))).Single(x => x.Opening.Type == "door");
        var middle = Middle(door.Room, door.Opening);
        middle.X.Should().BeApproximately(door.Room == left ? left.Points.Max(p => p.X) : found.Rooms.Except([left]).Single().Points.Min(p => p.X), 2);
        ((door.Opening.To - door.Opening.From) * 3270).Should().BeInRange(650, 1000);
    }

    // ---- Nothing to find, and bounds ----

    [Theory]
    [InlineData(255)]
    [InlineData(0)]
    public void A_blank_or_black_image_gives_no_rooms(byte shade)
    {
        var pixels = Enumerable.Repeat(shade, 800 * 600).ToArray();

        var reading = PlanRecognizer.Read(pixels, 800, 600, 10, _ct);

        reading.Rooms.Should().BeEmpty();
        reading.Problem.Should().NotBeNull();
        PlanSuggestions.Build(reading, 1, 800, 600, 10).Rooms.Should().BeEmpty();
    }

    [Fact]
    public void Noise_gives_a_bounded_answer_that_can_be_saved()
    {
        var random = new Random(7);
        var pixels = new byte[1200 * 900];
        random.NextBytes(pixels);

        var reading = PlanRecognizer.Read(pixels, 1200, 900, 20, _ct);
        var found = PlanSuggestions.Build(reading, 2, 2400, 1800, 10);

        found.Rooms.Count.Should().BeLessThanOrEqualTo(FloorPlanDraft.MaxRooms);
        new FloorPlanDraft(FloorPlanDraft.CurrentSchemaVersion, found.Rooms).Problems(2400, 1800).Should().BeEmpty();
    }

    [Theory]
    [InlineData(1000)]
    [InlineData(0.05)]
    public void A_scale_no_house_could_have_gives_no_rooms(double mmPerPx)
    {
        using var plan = PlanDrawings.TwoRooms();
        plan.Image.GetArray(out byte[] pixels);

        var reading = PlanRecognizer.Read(pixels, plan.Image.Width, plan.Image.Height, mmPerPx, _ct);

        reading.Rooms.Should().BeEmpty();
        reading.Problem.Should().BeOneOf("walls_too_thin_at_scale", "walls_too_thick_at_scale");
    }

    [Fact]
    public void Bad_input_is_refused()
    {
        var read = (byte[] pixels, int w, int h, double mm) => PlanRecognizer.Read(pixels, w, h, mm, _ct);

        read.Invoking(f => f(new byte[10], 4, 4, 10)).Should().Throw<ArgumentException>();
        read.Invoking(f => f(new byte[16], 4, 4, 0)).Should().Throw<ArgumentOutOfRangeException>();
        read.Invoking(f => f(new byte[16], 4, 4, double.NaN)).Should().Throw<ArgumentOutOfRangeException>();
        read.Invoking(f => f(null!, 4, 4, 10)).Should().Throw<ArgumentNullException>();
    }

    [Fact]
    public void A_cancelled_request_stops_reading()
    {
        using var plan = PlanDrawings.TwoRooms();
        plan.Image.GetArray(out byte[] pixels);
        using var cancelled = new CancellationTokenSource();
        cancelled.Cancel();

        var read = () => PlanRecognizer.Read(pixels, plan.Image.Width, plan.Image.Height, plan.MmPerPx, cancelled.Token);

        read.Should().Throw<OperationCanceledException>();
    }

    // ---- Making outlines valid ----

    [Fact]
    public void A_short_jog_in_a_wall_is_folded_into_one_wall()
    {
        // A 4 x 3 m room (10 mm a pixel) with a 50 mm step half way along its top wall.
        Point2d[] outline = [new(0, 0), new(200, 0), new(200, 5), new(400, 5), new(400, 300), new(0, 300)];

        var clean = PlanSuggestions.Clean(outline, PlanSuggestions.MinWallMm / 10, 1000, 1000);

        clean.Should().NotBeNull();
        clean!.Should().HaveCount(4);
        clean.Select(p => p.Y).Distinct().Should().HaveCount(2, "the top wall is one level line");
        clean.Min(p => p.Y).Should().BeApproximately(2.5, 0.01);
    }

    [Fact]
    public void A_crossing_outline_is_left_out()
    {
        Point2d[] bowTie = [new(0, 0), new(300, 300), new(300, 0), new(0, 300)];

        PlanSuggestions.Clean(bowTie, 15, 1000, 1000).Should().BeNull();
    }

    [Fact]
    public void Corners_on_a_straight_wall_are_dropped()
    {
        Point2d[] outline = [new(0, 0), new(150, 0), new(300, 0), new(300, 200), new(0, 200)];

        PlanSuggestions.Clean(outline, 15, 1000, 1000)!.Should().HaveCount(4);
    }

    [Fact]
    public void An_opening_goes_on_the_nearest_parallel_wall_as_fractions()
    {
        Point2d[] room = [new(0, 0), new(400, 0), new(400, 300), new(0, 300)];

        // A gap along the middle of the wall above the top side, 100 to 180 px along it.
        var placed = PlanSuggestions.OnWall(room, new Point2d(100, -6), new Point2d(180, -6), reachPx: 40, minWidthPx: 25);

        placed.Should().NotBeNull();
        placed!.Value.Wall.Should().Be(0);
        placed.Value.From.Should().BeApproximately(0.25, 0.001);
        placed.Value.To.Should().BeApproximately(0.45, 0.001);
        PlanSuggestions.OnWall(room, new Point2d(100, -80), new Point2d(180, -80), 40, 25).Should().BeNull("too far from any wall");
        PlanSuggestions.OnWall(room, new Point2d(100, 10), new Point2d(110, 10), 40, 25).Should().BeNull("too narrow");
    }

    internal PlanSuggestionSet Find(DrawnPlan plan)
    {
        var width = plan.Image.Width;
        var height = plan.Image.Height;
        var scale = Math.Min(1.0, PlanRecognizer.WorkingEdge / (double)Math.Max(width, height));
        using var small = scale < 1 ? plan.Image.Resize(new Size(Math.Round(width * scale), Math.Round(height * scale)), 0, 0, InterpolationFlags.Area) : plan.Image.Clone();
        small.GetArray(out byte[] pixels);
        var toImage = width / (double)small.Width;
        var reading = PlanRecognizer.Read(pixels, small.Width, small.Height, plan.MmPerPx * toImage, _ct);
        return PlanSuggestions.Build(reading, toImage, width, height, plan.MmPerPx);
    }

    internal static Score Rate(DrawnPlan plan, PlanSuggestionSet found)
    {
        using var truth = new Mat();
        using var mine = new Mat(plan.Labels.Size(), MatType.CV_8UC1);
        using var both = new Mat();
        using var either = new Mat();
        var rooms = 0;
        for (var n = 1; n <= plan.Rooms; n++)
        {
            Cv2.InRange(plan.Labels, CvScalar.All(n), CvScalar.All(n), truth);
            var best = 0.0;
            foreach (var room in found.Rooms)
            {
                mine.SetTo(CvScalar.All(0));
                mine.FillPoly([room.Points.Select(p => new Point((int)Math.Round(p.X), (int)Math.Round(p.Y))).ToArray()], CvScalar.All(255));
                Cv2.BitwiseAnd(truth, mine, both);
                Cv2.BitwiseOr(truth, mine, either);
                best = Math.Max(best, Cv2.CountNonZero(both) / (double)Math.Max(1, Cv2.CountNonZero(either)));
            }

            rooms += best >= 0.9 ? 1 : 0;
        }

        var suggested = found.Rooms.SelectMany(r => r.Openings.Select(o => (Middle: Middle(r, o), o.Type))).ToList();
        var openingsFound = 0;
        var typesRight = 0;
        foreach (var opening in plan.Openings)
        {
            var middle = (opening.A + opening.B) * 0.5;
            var near = suggested.Where(s => s.Middle.DistanceTo(middle) * plan.MmPerPx <= 500).ToList();
            if (near.Count == 0)
            {
                continue;
            }

            openingsFound++;
            var kind = opening.Kind == "opening" ? "passage" : opening.Kind;
            typesRight += near.Any(s => s.Type == kind) ? 1 : 0;
        }

        return new Score(plan.Rooms, rooms, plan.Openings.Count, openingsFound, typesRight, found.Rooms.Count);
    }

    internal static Point2d Middle(TracedRoomDraft room, DraftOpening opening)
    {
        var a = room.Points[opening.WallIndex];
        var b = room.Points[(opening.WallIndex + 1) % room.Points.Count];
        var t = (opening.From + opening.To) / 2;
        return new Point2d(a.X + ((b.X - a.X) * t), a.Y + ((b.Y - a.Y) * t));
    }
}
