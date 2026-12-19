using System.Text.Json;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Projects;

/// <summary>
/// The outlines traced on a plan but not yet made into rooms (PLAN 19.4). Points are image pixels before any turn, so
/// setting the scale again or turning the plan moves them with it; openings sit on a wall as fractions of its length.
/// The client's engine (<c>draftProblems</c> in planner/engine) applies the same rules.
/// </summary>
public sealed record FloorPlanDraft(int SchemaVersion, IReadOnlyList<TracedRoomDraft> Rooms)
{
    public const int CurrentSchemaVersion = 1;
    public const int MaxJsonBytes = 64 * 1024;
    public const int MaxRooms = ProjectRules.MaxRoomsPerProject;
    public const int MaxOpeningsPerRoom = 32;

    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        UnmappedMemberHandling = JsonUnmappedMemberHandling.Disallow,
        NumberHandling = JsonNumberHandling.Strict,
        ReadCommentHandling = JsonCommentHandling.Disallow,
        AllowTrailingCommas = false,
        MaxDepth = 8,
        RespectNullableAnnotations = true,
        RespectRequiredConstructorParameters = true,
        TypeInfoResolver = new DefaultJsonTypeInfoResolver { Modifiers = { StoreSuggestedOnlyWhenSet } },
    };

    /// <summary>The stored draft leaves out <c>suggested</c> when it is false (ADR-155); the API's own options always send it.</summary>
    private static void StoreSuggestedOnlyWhenSet(JsonTypeInfo info)
    {
        if (info.Type != typeof(TracedRoomDraft))
        {
            return;
        }

        foreach (var property in info.Properties.Where(p => p.Name == "suggested"))
        {
            property.ShouldSerialize = static (_, value) => value is true;
        }
    }

    /// <summary>Declared after <see cref="Options"/>: static fields initialise in order, and this one serialises with them.</summary>
    public static readonly string EmptyJson = Serialize(Empty());

    public static FloorPlanDraft Empty() => new(CurrentSchemaVersion, []);

    public static string Serialize(FloorPlanDraft draft) => JsonSerializer.Serialize(draft, Options);

    /// <summary>The stored draft. It was checked on the way in, so a parse failure here means corrupt data.</summary>
    public static FloorPlanDraft Parse(string json) =>
        JsonSerializer.Deserialize<FloorPlanDraft>(json, Options) ?? throw new InvalidOperationException("A stored plan draft is empty.");

    /// <summary>Problems with the draft on an image of this size, in words; empty when it can be saved.</summary>
    public IReadOnlyList<string> Problems(int widthPx, int heightPx)
    {
        var problems = new List<string>();
        if (SchemaVersion != CurrentSchemaVersion)
        {
            problems.Add("Unknown draft version.");
        }

        // Lists may arrive as null from a request body; the draft could not be stored like that.
        if (Rooms is null)
        {
            problems.Add("The draft has no room list.");
        }

        var rooms = Rooms ?? [];
        if (rooms.Count > MaxRooms)
        {
            problems.Add($"A plan can have at most {MaxRooms} rooms.");
        }

        var ids = new HashSet<string>(StringComparer.Ordinal);
        for (var r = 0; r < rooms.Count; r++)
        {
            var where = $"Room {r + 1}";
            var room = rooms[r];
            if (room is null)
            {
                problems.Add($"{where} is empty.");
                continue;
            }

            if (room.Id is not { Length: > 0 and <= 16 } || !room.Id.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-') || !ids.Add(room.Id))
            {
                problems.Add($"{where} has a bad id.");
            }

            if (string.IsNullOrWhiteSpace(room.Name) || room.Name.Length > RoomRules.NameMaxLength || !TextRules.IsSafeLine(room.Name))
            {
                problems.Add($"{where} needs a name of up to {RoomRules.NameMaxLength} characters.");
            }

            if (room.Points is null || room.Openings is null)
            {
                problems.Add($"{where} has no corner or opening list.");
            }

            var points = room.Points ?? [];
            if (points.Count > RoomGeometryLimits.MaxCorners)
            {
                problems.Add($"{where} has too many corners.");
            }

            if (!points.All(p => p is not null && double.IsFinite(p.X) && double.IsFinite(p.Y) && p.X >= 0 && p.Y >= 0 && p.X <= widthPx && p.Y <= heightPx))
            {
                problems.Add($"{where} has a corner outside the image.");
            }

            var openings = room.Openings ?? [];
            if (openings.Count > MaxOpeningsPerRoom)
            {
                problems.Add($"{where} has too many doors and windows.");
            }

            static bool Fraction(double v) => double.IsFinite(v) && v is >= 0 and <= 1;
            if (!openings.All(o => o is not null && o.WallIndex >= 0 && o.WallIndex < points.Count
                && RoomGeometryLimits.OpeningTypes.Contains(o.Type) && Fraction(o.From) && Fraction(o.To) && o.From < o.To))
            {
                problems.Add($"{where} has a door or window that isn't on one of its walls.");
            }
        }

        if (problems.Count == 0 && System.Text.Encoding.UTF8.GetByteCount(Serialize(this)) > MaxJsonBytes)
        {
            problems.Add("The draft is too large to save.");
        }

        return problems;
    }
}

/// <summary>
/// An outline traced on the plan. <c>Suggested</c> marks one Find rooms added that the user hasn't kept yet (ADR-155);
/// it is optional and false by default. The API always sends it; the stored JSON leaves it out when false, so drafts
/// saved before Phase 16 read and store unchanged.
/// </summary>
public sealed record TracedRoomDraft(
    string Id,
    string Name,
    IReadOnlyList<DraftPoint> Points,
    IReadOnlyList<DraftOpening> Openings,
    bool Suggested = false);

public sealed record DraftPoint(double X, double Y);

/// <summary>A door, window or passage on wall <c>WallIndex</c> (corner i to corner i + 1), from and to as fractions.</summary>
public sealed record DraftOpening(int WallIndex, string Type, double From, double To);
