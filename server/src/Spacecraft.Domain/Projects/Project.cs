using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Projects;

public enum ProjectType
{
    /// <summary>A single room: created with exactly one room, and limited to one.</summary>
    Room = 1,

    /// <summary>A house: any number of rooms, grouped by floor level.</summary>
    House = 2,
}

/// <summary>An entity that belongs to one user. The owner is set by the server from the session, never from input.</summary>
public interface IOwned
{
    Guid OwnerId { get; }
}

public static class ProjectRules
{
    public const int NameMaxLength = 100;
    public const int DescriptionMaxLength = 1000;

    /// <summary>Resource limits (ASVS V11 anti-automation): generous for real use, bounded against abuse.</summary>
    public const int MaxProjectsPerUser = 100;

    public const int MaxRoomsPerProject = 50;
    public const int MaxRoomsInRoomProject = 1;

    /// <summary>Soft-deleted projects can be restored for this long, then the purge job removes them and their files.</summary>
    public static readonly TimeSpan RestoreWindow = TimeSpan.FromDays(30);

    /// <summary>The planner's "recently used colours" list, newest first (CLAUDE.md section 5).</summary>
    public const int MaxRecentColours = 16;

    public static int MaxRoomsFor(ProjectType type) => type == ProjectType.Room ? MaxRoomsInRoomProject : MaxRoomsPerProject;
}

/// <summary>
/// A user's project: one room, or a house of rooms (CLAUDE.md section 1). Deleting a project is soft: it disappears at
/// once and can be restored for <see cref="ProjectRules.RestoreWindow"/>, after which it is purged with its files.
/// </summary>
public sealed class Project : IOwned
{
    private Project() { }

    public Guid Id { get; private set; }

    public Guid OwnerId { get; private set; }

    public string Name { get; private set; } = string.Empty;

    public ProjectType Type { get; private set; }

    public string? Description { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset UpdatedAt { get; private set; }

    public DateTimeOffset? DeletedAt { get; private set; }

    /// <summary>JSON array of up to <see cref="ProjectRules.MaxRecentColours"/> <c>#RRGGBB</c> colours.</summary>
    public string RecentColoursJson { get; private set; } = "[]";

    public byte[] RowVersion { get; private set; } = [];

    public bool IsDeleted => DeletedAt is not null;

    public static Project Create(Guid ownerId, string name, ProjectType type, string? description, DateTimeOffset now)
    {
        if (ownerId == Guid.Empty)
        {
            throw new ArgumentException("A project needs an owner.", nameof(ownerId));
        }

        var project = new Project { Id = Ids.New(now), OwnerId = ownerId, CreatedAt = now };
        project.Apply(name, type, description, now);
        return project;
    }

    /// <summary>Changes the details. A project with more rooms than the new type allows cannot become that type.</summary>
    public void Update(string name, ProjectType type, string? description, int roomCount, DateTimeOffset now)
    {
        if (roomCount > ProjectRules.MaxRoomsFor(type))
        {
            throw new InvalidOperationException("The project has more rooms than that project type allows.");
        }

        Apply(name, type, description, now);
    }

    public void SoftDelete(DateTimeOffset now)
    {
        if (DeletedAt is null)
        {
            DeletedAt = now;
            UpdatedAt = now;
        }
    }

    /// <summary>Undoes a soft delete. Returns false when the restore window has passed.</summary>
    public bool Restore(DateTimeOffset now)
    {
        if (DeletedAt is null)
        {
            return true;
        }

        if (now - DeletedAt.Value > ProjectRules.RestoreWindow)
        {
            return false;
        }

        DeletedAt = null;
        UpdatedAt = now;
        return true;
    }

    private void Apply(string name, ProjectType type, string? description, DateTimeOffset now)
    {
        Name = TextRules.RequireName(name, ProjectRules.NameMaxLength, nameof(name));
        if (!Enum.IsDefined(type))
        {
            throw new ArgumentOutOfRangeException(nameof(type));
        }

        Type = type;
        Description = TextRules.OptionalText(description, ProjectRules.DescriptionMaxLength, nameof(description));
        UpdatedAt = now;
    }
}

/// <summary>The project's recently used colours: upper case, without duplicates, newest first, at most 16.</summary>
public static class RecentColours
{
    public static IReadOnlyList<string> Normalise(IEnumerable<string> colours) =>
        [.. colours.Select(c => c.ToUpperInvariant()).Distinct(StringComparer.Ordinal).Take(ProjectRules.MaxRecentColours)];

    public static string Serialize(IEnumerable<string> colours) => System.Text.Json.JsonSerializer.Serialize(Normalise(colours));

    public static IReadOnlyList<string> Read(string json)
    {
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<string[]>(json) ?? [];
        }
        catch (System.Text.Json.JsonException)
        {
            return [];
        }
    }
}

