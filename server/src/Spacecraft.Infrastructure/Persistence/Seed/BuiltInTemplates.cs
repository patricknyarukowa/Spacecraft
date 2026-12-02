using Spacecraft.Domain.Geometry;

namespace Spacecraft.Infrastructure.Persistence.Seed;

/// <summary>
/// Built-in room templates, seeded by migration (EF Core HasData) like the roles, so no startup code touches the
/// database. Ids and timestamps are fixed; changing a definition here produces a new migration that updates the row.
/// </summary>
public static class BuiltInTemplates
{
    public static readonly DateTimeOffset SeededAt = new(2026, 12, 2, 0, 0, 0, TimeSpan.Zero);

    public static IReadOnlyList<Definition> All { get; } =
    [
        new(new Guid("0193a4f0-0000-7000-8000-000000000101"), "Rectangle", "A plain 4 × 3 m room. Adjust the walls to match yours.",
            RoomShapes.Rectangle(4000, 3000)),
        new(new Guid("0193a4f0-0000-7000-8000-000000000102"), "L-shape", "A 5 × 4 m room with a 2 × 1.5 m notch.",
            RoomShapes.LShape(5000, 4000, 2000, 1500)),
        new(new Guid("0193a4f0-0000-7000-8000-000000000103"), "Standard bedroom", "3.6 × 3.2 m with a door and a window.",
            RoomShapes.Rectangle(3600, 3200, openings: [RoomShapes.Door("d1", "w1", 300), RoomShapes.Window("n1", "w3", 1200)])),
        new(new Guid("0193a4f0-0000-7000-8000-000000000104"), "Galley kitchen", "2.4 × 4.2 m with a door at one end and a window at the other.",
            RoomShapes.Rectangle(2400, 4200, openings: [RoomShapes.Door("d1", "w1", 790), RoomShapes.Window("n1", "w3", 600, 1200, 1000, 1050)])),
    ];

    /// <summary>Rows for HasData. Throws at model build time if a definition stops validating.</summary>
    public static IEnumerable<object> Rows() => All.Select(d =>
    {
        var validated = RoomGeometryJson.Validate(d.Geometry);
        if (!validated.IsValid)
        {
            throw new InvalidOperationException($"Built-in template '{d.Name}' is invalid: {string.Join("; ", validated.Errors)}");
        }

        return (object)new
        {
            d.Id,
            d.Name,
            d.Description,
            GeometryJson = validated.CanonicalJson!,
            ThumbnailKey = (string?)null,
            IsBuiltIn = true,
            IsActive = true,
            CreatedAt = SeededAt,
            UpdatedAt = SeededAt,
        };
    });

    public sealed record Definition(Guid Id, string Name, string Description, RoomGeometry Geometry);
}
