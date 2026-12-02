using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Domain.Templates;

public static class RoomTemplateRules
{
    public const int NameMaxLength = 100;
    public const int DescriptionMaxLength = 500;
}

/// <summary>
/// A pre-built room layout ("Standard bedroom", "Galley kitchen") that a new room can start from. The geometry is
/// stored as canonical RoomGeometry v1 JSON, already validated and normalised.
/// </summary>
public sealed class RoomTemplate
{
    private RoomTemplate() { }

    public Guid Id { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public string? Description { get; private set; }

    public string GeometryJson { get; private set; } = string.Empty;

    public string? ThumbnailKey { get; private set; }

    /// <summary>Shipped with the product (seeded); admins can retire but not edit them.</summary>
    public bool IsBuiltIn { get; private set; }

    public bool IsActive { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public static RoomTemplate Create(string name, string? description, RoomGeometryResult geometry, DateTimeOffset now, bool isBuiltIn = false)
    {
        var template = new RoomTemplate { Id = Ids.New(now), IsActive = true, IsBuiltIn = isBuiltIn, CreatedAt = now };
        template.Apply(name, description, geometry, now);
        return template;
    }

    public void Update(string name, string? description, RoomGeometryResult geometry, DateTimeOffset now)
    {
        if (IsBuiltIn)
        {
            throw new InvalidOperationException("Built-in templates cannot be edited.");
        }

        Apply(name, description, geometry, now);
    }

    public string? ReplaceThumbnail(string key, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(key);
        var previous = ThumbnailKey;
        ThumbnailKey = key;
        UpdatedAt = now;
        return previous == key ? null : previous;
    }

    public void Retire(DateTimeOffset now)
    {
        IsActive = false;
        UpdatedAt = now;
    }

    public void Restore(DateTimeOffset now)
    {
        IsActive = true;
        UpdatedAt = now;
    }

    private void Apply(string name, string? description, RoomGeometryResult geometry, DateTimeOffset now)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(name);
        ArgumentNullException.ThrowIfNull(geometry);
        if (name.Length > RoomTemplateRules.NameMaxLength || description is { Length: > RoomTemplateRules.DescriptionMaxLength })
        {
            throw new ArgumentException("The template name or description is too long.", nameof(name));
        }

        if (!geometry.IsValid)
        {
            throw new ArgumentException("Only validated geometry can be stored.", nameof(geometry));
        }

        Name = name;
        Description = string.IsNullOrWhiteSpace(description) ? null : description;
        GeometryJson = geometry.CanonicalJson!;
        UpdatedAt = now;
    }
}
