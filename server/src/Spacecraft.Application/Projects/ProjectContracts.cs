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
    string? CoverThumbnailUrl,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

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
