using FluentValidation;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Common;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;

namespace Spacecraft.Application.Projects;

// Projects, rooms and photos (PLAN section 6). Every route is owner-only: another user's ids return 404 (PLAN section 4.4).

/// <summary><c>templateId</c> applies to Room projects, which are created with their one room.</summary>
public sealed record CreateProjectRequest(string Name, ProjectType Type, string? Description, Guid? TemplateId);

public sealed record UpdateProjectRequest(string Name, ProjectType Type, string? Description);

public sealed record ProjectResponse(
    Guid Id,
    string Name,
    ProjectType Type,
    string? Description,
    int RoomCount,
    int PhotoCount,
    string? CoverThumbnailUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    DateTimeOffset? DeletedAt,
    IReadOnlyList<string> RecentColours,
    string Version);

/// <summary>
/// <c>type</c>: room | house. <c>sort</c>: name, createdAt, updatedAt (prefix <c>-</c> for descending; default
/// <c>-updatedAt</c>). <c>deleted=true</c> lists projects deleted within the restore window instead.
/// </summary>
public sealed record ProjectQuery(string? Search, string? Type, string? Sort, bool? Deleted, int? Page, int? PageSize);

public enum ProjectSortField
{
    Name,
    CreatedAt,
    UpdatedAt,
}

public sealed record CreateRoomRequest(string Name, int FloorLevel, Guid? TemplateId);

/// <summary>Partial update: omitted (null) fields keep their value.</summary>
public sealed record UpdateRoomRequest(string? Name, int? FloorLevel);

/// <summary>Every room of the project, in the new order.</summary>
public sealed record ReorderRoomsRequest(IReadOnlyList<Guid> RoomIds);

public sealed record RoomResponse(
    Guid Id,
    Guid ProjectId,
    string Name,
    int FloorLevel,
    int SortOrder,
    int CeilingHeightMm,
    RoomGeometry Geometry,
    Guid? TemplateId,
    int PhotoCount,
    int DesignCount,
    Guid? CurrentDesignId,
    string? CoverThumbnailUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary>
/// Marks a wall on a photo to use as its texture (ADR-034). <c>corners</c> are fractions of the photo's width and
/// height (0..1), in the order top-left, top-right, bottom-right, bottom-left as the wall is seen.
/// </summary>
public sealed record CreateWallTextureRequest(string WallId, IReadOnlyList<TexturePoint> Corners);

public sealed record TexturePoint(double X, double Y);

/// <summary>The URL is signed and short-lived (<c>urlExpiresAt</c>), like photo URLs.</summary>
public sealed record WallTextureResponse(
    Guid Id,
    Guid RoomId,
    Guid PhotoId,
    string WallId,
    IReadOnlyList<TexturePoint> Corners,
    int Width,
    int Height,
    DateTimeOffset CreatedAt,
    string Url,
    DateTimeOffset UrlExpiresAt);

/// <summary>Sets or clears (<c>null</c>) the wall a photo shows. The wall must exist in the room's geometry.</summary>
public sealed record UpdatePhotoRequest(string? WallTag);

/// <summary>URLs are signed and short-lived (<c>urlsExpireAt</c>); fetch the photo again for fresh ones.</summary>
public sealed record PhotoResponse(
    Guid Id,
    Guid RoomId,
    string OriginalFileName,
    string ContentType,
    long SizeBytes,
    int Width,
    int Height,
    string? WallTag,
    DateTimeOffset UploadedAt,
    string Url,
    string ThumbnailUrl,
    DateTimeOffset UrlsExpireAt);

public sealed class CreateProjectRequestValidator : AbstractValidator<CreateProjectRequest>
{
    public CreateProjectRequestValidator()
    {
        RuleFor(r => r.Name).ValidName(ProjectRules.NameMaxLength);
        RuleFor(r => r.Type).IsInEnum();
        RuleFor(r => r.Description).ValidDescription(ProjectRules.DescriptionMaxLength);
        RuleFor(r => r.TemplateId).Null().When(r => r.Type == ProjectType.House)
            .WithMessage("Choose a template when adding each room of a house.");
    }
}

public sealed class UpdateProjectRequestValidator : AbstractValidator<UpdateProjectRequest>
{
    public UpdateProjectRequestValidator()
    {
        RuleFor(r => r.Name).ValidName(ProjectRules.NameMaxLength);
        RuleFor(r => r.Type).IsInEnum();
        RuleFor(r => r.Description).ValidDescription(ProjectRules.DescriptionMaxLength);
    }
}

public sealed class ProjectQueryValidator : AbstractValidator<ProjectQuery>
{
    public ProjectQueryValidator()
    {
        RuleFor(q => q.Search).MaximumLength(100);
        RuleFor(q => q.Type).Must(QueryFilters.IsValid<ProjectType>).WithMessage("Unknown project type.");
        RuleFor(q => q.Sort).MaximumLength(20);
    }
}

public sealed class CreateRoomRequestValidator : AbstractValidator<CreateRoomRequest>
{
    public CreateRoomRequestValidator()
    {
        RuleFor(r => r.Name).ValidName(RoomRules.NameMaxLength);
        RuleFor(r => r.FloorLevel).InclusiveBetween(RoomRules.MinFloorLevel, RoomRules.MaxFloorLevel);
    }
}

public sealed class UpdateRoomRequestValidator : AbstractValidator<UpdateRoomRequest>
{
    public UpdateRoomRequestValidator()
    {
        RuleFor(r => r.Name!).ValidName(RoomRules.NameMaxLength).When(r => r.Name is not null);
        RuleFor(r => r.FloorLevel).InclusiveBetween(RoomRules.MinFloorLevel, RoomRules.MaxFloorLevel).When(r => r.FloorLevel.HasValue);
        RuleFor(r => r).Must(r => r.Name is not null || r.FloorLevel.HasValue).OverridePropertyName("body").WithMessage("Nothing to change.");
    }
}

public sealed class ReorderRoomsRequestValidator : AbstractValidator<ReorderRoomsRequest>
{
    public ReorderRoomsRequestValidator() =>
        RuleFor(r => r.RoomIds)
            .NotNull()
            .Must(ids => ids is { Count: > 0 and <= ProjectRules.MaxRoomsPerProject }).WithMessage("List every room of the project.")
            .Must(ids => ids is null || ids.Distinct().Count() == ids.Count).WithMessage("Each room may appear only once.");
}

public sealed class UpdatePhotoRequestValidator : AbstractValidator<UpdatePhotoRequest>
{
    public UpdatePhotoRequestValidator() =>
        RuleFor(r => r.WallTag)
            .Must(t => t is null || (t.Length is > 0 and <= PhotoRules.WallTagMaxLength && t.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c))))
            .WithMessage("Choose a wall of this room.");
}

public sealed class CreateWallTextureRequestValidator : AbstractValidator<CreateWallTextureRequest>
{
    public CreateWallTextureRequestValidator()
    {
        RuleFor(r => r.WallId)
            .Must(t => t is { Length: > 0 and <= PhotoRules.WallTagMaxLength } && t.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c)))
            .WithMessage("Choose a wall of this room.");
        RuleFor(r => r.Corners)
            .Must(c => WallTextureCorners.Create(c?.Select(p => new PhotoPoint(p?.X ?? double.NaN, p?.Y ?? double.NaN)).ToList()).Error is null)
            .WithMessage((_, c) => WallTextureCorners.Create(c?.Select(p => new PhotoPoint(p?.X ?? double.NaN, p?.Y ?? double.NaN)).ToList()).Error);
    }
}

internal static class ProjectFieldRules
{
    public static IRuleBuilderOptions<T, string> ValidName<T>(this IRuleBuilder<T, string> rule, int maxLength) =>
        rule.Must(n => !string.IsNullOrWhiteSpace(n)).WithMessage("Enter a name.")
            .Must(n => n is null || n.Trim().Length <= maxLength).WithMessage($"Use at most {maxLength} characters.")
            .Must(TextRules.IsSafeLine).WithMessage("The name contains characters that are not allowed.");

    public static IRuleBuilderOptions<T, string?> ValidDescription<T>(this IRuleBuilder<T, string?> rule, int maxLength) =>
        rule.Must(d => d is null || d.Trim().Length <= maxLength).WithMessage($"Use at most {maxLength} characters.")
            .Must(TextRules.IsSafeMultiline).WithMessage("The description contains characters that are not allowed.");
}

/// <summary>The planner's recently used colours for a project, newest first (replaces the list).</summary>
public sealed record RecentColoursRequest(IReadOnlyList<string> Colours);

public sealed record RecentColoursResponse(IReadOnlyList<string> Colours);

public sealed partial class RecentColoursRequestValidator : AbstractValidator<RecentColoursRequest>
{
    public RecentColoursRequestValidator()
    {
        RuleFor(r => r.Colours).NotNull().Must(c => c.Count <= ProjectRules.MaxRecentColours)
            .WithMessage($"Keep at most {ProjectRules.MaxRecentColours} recent colours.");
        RuleForEach(r => r.Colours).NotNull().Matches(Colour()).WithMessage("Colours must be hex colours like #7A8F7B.");
    }

    [System.Text.RegularExpressions.GeneratedRegex("^#[0-9A-Fa-f]{6}$", System.Text.RegularExpressions.RegexOptions.CultureInvariant)]
    private static partial System.Text.RegularExpressions.Regex Colour();
}

