using Spacecraft.Domain.Scenes;

namespace Spacecraft.Domain.Projects;

/// <summary>How points and walls of a room that was merged into another carry over (ADR-165).</summary>
public sealed record RoomMergeTransform(int Dx, int Dy, int RotationDeg, IReadOnlyDictionary<string, string> Walls);

/// <summary>One room's scene joined into another's, as the planner engine's <c>mergeRooms</c> does for the open version.</summary>
public static class SceneMerge
{
    /// <param name="into">The scene of the room that stays: its floor, ceiling and lighting are kept.</param>
    /// <param name="from">The scene of the room that went.</param>
    /// <param name="transform">Where the room that went stands in the other.</param>
    /// <param name="ownWalls">Walls the room that stays had already; they keep their paint.</param>
    public static SceneDocument Join(SceneDocument into, SceneDocument from, RoomMergeTransform transform, IReadOnlySet<string> ownWalls)
    {
        ArgumentNullException.ThrowIfNull(into);
        ArgumentNullException.ThrowIfNull(from);
        ArgumentNullException.ThrowIfNull(transform);
        ArgumentNullException.ThrowIfNull(ownWalls);

        var used = into.Items.Select(i => i.Id).ToHashSet(StringComparer.Ordinal);
        var next = 1;
        string FreshId()
        {
            while (!used.Add($"i{next}"))
            {
                next++;
            }

            return $"i{next}";
        }

        var moved = from.Items.Select(item =>
        {
            var (x, y) = Move(item.Position.X, item.Position.Y, transform);
            return item with
            {
                Id = FreshId(),
                Position = item.Position with { X = x, Y = y },
                RotationDeg = (((item.RotationDeg + transform.RotationDeg) % 360) + 360) % 360,
            };
        }).ToList();

        var walls = new Dictionary<string, WallFinish>(into.Finishes.Walls, StringComparer.Ordinal);
        foreach (var (old, id) in transform.Walls)
        {
            var finish = from.Finishes.Walls.TryGetValue(old, out var own) ? own : from.Finishes.WallDefault;
            if (!ownWalls.Contains(id) && finish != into.Finishes.WallDefault)
            {
                walls[id] = finish;
            }
        }

        var measures = (into.Measures ?? [])
            .Concat((from.Measures ?? []).Select(m => m with { A = Move(m.A, transform), B = Move(m.B, transform) }))
            .Take(SceneLimits.MaxMeasures)
            .Select((m, i) => m with { Id = $"m{i + 1}" })
            .ToList();

        return into with
        {
            Items = [.. into.Items, .. moved],
            Finishes = into.Finishes with { Walls = walls },
            Measures = measures.Count > 0 ? measures : null,
        };
    }

    private static ScenePoint Move(ScenePoint p, RoomMergeTransform t)
    {
        var (x, y) = Move(p.X, p.Y, t);
        return new ScenePoint(x, y);
    }

    private static (int X, int Y) Move(int x, int y, RoomMergeTransform t) => t.RotationDeg switch
    {
        90 => (t.Dx - y, t.Dy + x),
        180 => (t.Dx - x, t.Dy - y),
        270 => (t.Dx + y, t.Dy - x),
        _ => (t.Dx + x, t.Dy + y),
    };
}
