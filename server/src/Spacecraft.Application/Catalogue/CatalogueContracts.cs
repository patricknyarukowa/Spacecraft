using System.Text.RegularExpressions;
using FluentValidation;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Templates;

namespace Spacecraft.Application.Catalogue;

// Catalogue items and room templates: read endpoints for signed-in users, management under /admin (PLAN section 6).

public sealed record CatalogueVariantDto(string Name, string ColourHex);

public sealed record CatalogueItemRequest(
    string Name,
    CatalogueCategory Category,
    int WidthMm,
    int DepthMm,
    int HeightMm,
    decimal MinScale,
    decimal MaxScale,
    IReadOnlyList<CatalogueVariantDto>? Variants,
    string Licence,
    string? Attribution,
    string? SourceUrl,
    int? ElevationMm = null);

public sealed record CatalogueItemResponse(
    Guid Id,
    string Name,
    CatalogueCategory Category,
    int WidthMm,
    int DepthMm,
    int HeightMm,
    int ElevationMm,
    decimal MinScale,
    decimal MaxScale,
    IReadOnlyList<CatalogueVariantDto> Variants,
    string Licence,
    string? Attribution,
    string? SourceUrl,
    string? ModelUrl,
    long? ModelBytes,
    string? ThumbnailUrl,
    bool IsActive,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt,
    string Version);

/// <summary><c>category</c>: bedroom | living | kitchen | bathroom | office | decor.</summary>
public sealed record CatalogueQuery(
    string? Category,
    string? Search,
    int? MaxWidthMm,
    int? MaxDepthMm,
    bool? IncludeRetired,
    int? Page,
    int? PageSize);

public sealed record RoomTemplateRequest(string Name, string? Description, RoomGeometry Geometry);

public sealed record RoomTemplateResponse(
    Guid Id,
    string Name,
    string? Description,
    RoomGeometry Geometry,
    string? ThumbnailUrl,
    bool IsBuiltIn,
    bool IsActive,
    DateTimeOffset CreatedAt,
    DateTimeOffset UpdatedAt);

public static partial class CatalogueFieldRules
{
    [GeneratedRegex("^#[0-9A-Fa-f]{6}$", RegexOptions.CultureInvariant)]
    public static partial Regex HexColour();

    public static bool IsHttpsUrl(string? value) =>
        string.IsNullOrWhiteSpace(value)
        || (Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && string.IsNullOrEmpty(uri.UserInfo));

    public static bool HasNoControlCharacters(string? value) => value is null || !value.Any(char.IsControl);
}

public sealed class CatalogueItemRequestValidator : AbstractValidator<CatalogueItemRequest>
{
    public CatalogueItemRequestValidator()
    {
        RuleFor(r => r.Name).Must(n => !string.IsNullOrWhiteSpace(n)).WithMessage("Enter a name.")
            .MaximumLength(CatalogueRules.NameMaxLength)
            .Must(CatalogueFieldRules.HasNoControlCharacters).WithMessage("The name contains characters that are not allowed.");
        RuleFor(r => r.Category).IsInEnum();
        RuleFor(r => r.WidthMm).InclusiveBetween(CatalogueRules.MinDimensionMm, CatalogueRules.MaxDimensionMm);
        RuleFor(r => r.DepthMm).InclusiveBetween(CatalogueRules.MinDimensionMm, CatalogueRules.MaxDimensionMm);
        RuleFor(r => r.HeightMm).InclusiveBetween(CatalogueRules.MinDimensionMm, CatalogueRules.MaxDimensionMm);
        RuleFor(r => r.ElevationMm).InclusiveBetween(0, CatalogueRules.MaxElevationMm).When(r => r.ElevationMm is not null);
        RuleFor(r => r.MinScale).InclusiveBetween(CatalogueRules.MinScaleFloor, 1m).PrecisionScale(4, 2, true);
        RuleFor(r => r.MaxScale).InclusiveBetween(1m, CatalogueRules.MaxScaleCeiling).PrecisionScale(4, 2, true);
        RuleFor(r => r.Variants).Must(v => v is null || v.Count <= CatalogueRules.MaxVariants)
            .WithMessage($"An item can have at most {CatalogueRules.MaxVariants} variants.");
        RuleForEach(r => r.Variants).ChildRules(v =>
        {
            v.RuleFor(x => x.Name).Must(n => !string.IsNullOrWhiteSpace(n)).WithMessage("Enter a variant name.")
                .MaximumLength(CatalogueRules.VariantNameMaxLength)
                .Must(CatalogueFieldRules.HasNoControlCharacters).WithMessage("The variant name contains characters that are not allowed.");
            v.RuleFor(x => x.ColourHex).Must(c => c is not null && CatalogueFieldRules.HexColour().IsMatch(c))
                .WithMessage("Use a hex colour such as #A1B2C3.");
        });
        RuleFor(r => r.Licence).Must(l => l is not null && CatalogueRules.Licences.Contains(l))
            .WithMessage("Choose one of the allowed open licences.");
        RuleFor(r => r.Attribution).MaximumLength(CatalogueRules.AttributionMaxLength)
            .Must(CatalogueFieldRules.HasNoControlCharacters).WithMessage("The attribution contains characters that are not allowed.");
        RuleFor(r => r.Attribution).NotEmpty().When(r => r.Licence is not null && CatalogueRules.RequiresAttribution(r.Licence))
            .WithMessage("This licence requires an attribution.");
        RuleFor(r => r.SourceUrl).MaximumLength(CatalogueRules.SourceUrlMaxLength)
            .Must(CatalogueFieldRules.IsHttpsUrl).WithMessage("Use an https:// link.");
    }
}

public sealed class CatalogueQueryValidator : AbstractValidator<CatalogueQuery>
{
    public CatalogueQueryValidator()
    {
        RuleFor(q => q.Category).Must(QueryFilters.IsValid<CatalogueCategory>).WithMessage("Unknown category.");
        RuleFor(q => q.Search).MaximumLength(100);
        RuleFor(q => q.MaxWidthMm).InclusiveBetween(CatalogueRules.MinDimensionMm, CatalogueRules.MaxDimensionMm).When(q => q.MaxWidthMm.HasValue);
        RuleFor(q => q.MaxDepthMm).InclusiveBetween(CatalogueRules.MinDimensionMm, CatalogueRules.MaxDimensionMm).When(q => q.MaxDepthMm.HasValue);
    }
}

public sealed class RoomTemplateRequestValidator : AbstractValidator<RoomTemplateRequest>
{
    public RoomTemplateRequestValidator()
    {
        RuleFor(r => r.Name).Must(n => !string.IsNullOrWhiteSpace(n)).WithMessage("Enter a name.")
            .MaximumLength(RoomTemplateRules.NameMaxLength)
            .Must(CatalogueFieldRules.HasNoControlCharacters).WithMessage("The name contains characters that are not allowed.");
        RuleFor(r => r.Description).MaximumLength(RoomTemplateRules.DescriptionMaxLength)
            .Must(d => d is null || d.All(c => !char.IsControl(c) || c is '\n' or '\r'))
            .WithMessage("The description contains characters that are not allowed.");
        RuleFor(r => r.Geometry).Custom((geometry, context) =>
        {
            foreach (var error in RoomGeometryJson.Validate(geometry).Errors)
            {
                context.AddFailure("geometry", error);
            }
        });
    }
}
