using Spacecraft.Application.Admin;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;

namespace Spacecraft.Application.Tests.Catalogue;

public sealed class AdminAndCatalogueValidatorTests
{
    private static CatalogueItemRequest Item(
        string name = "Sofa",
        string licence = "CC0-1.0",
        string? attribution = null,
        string? sourceUrl = null,
        string colour = "#A1B2C3",
        decimal min = 0.5m) =>
        new(name, CatalogueCategory.Living, 2000, 900, 800, min, 2m, [new CatalogueVariantDto("Grey", colour)], licence, attribution, sourceUrl);

    [Fact]
    public void A_valid_catalogue_item_passes() =>
        new CatalogueItemRequestValidator().Validate(Item(sourceUrl: "https://polyhaven.com/a/sofa")).IsValid.Should().BeTrue();

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("http://example.com")]
    [InlineData("https://user:pass@example.com")]
    [InlineData("file:///etc/passwd")]
    public void Source_url_must_be_plain_https(string url) =>
        new CatalogueItemRequestValidator().Validate(Item(sourceUrl: url)).IsValid.Should().BeFalse();

    [Theory]
    [InlineData("red")]
    [InlineData("#FFF")]
    [InlineData("#GGGGGG")]
    [InlineData("#A1B2C3;")]
    public void Variant_colours_must_be_six_digit_hex(string colour) =>
        new CatalogueItemRequestValidator().Validate(Item(colour: colour)).IsValid.Should().BeFalse();

    [Fact]
    public void Names_reject_control_characters_and_blank_values()
    {
        var validator = new CatalogueItemRequestValidator();

        validator.Validate(Item(name: "So\u0000fa")).IsValid.Should().BeFalse();
        validator.Validate(Item(name: "   ")).IsValid.Should().BeFalse();
        validator.Validate(Item(name: new string('x', 101))).IsValid.Should().BeFalse();
    }

    [Fact]
    public void Licence_rules_match_the_domain()
    {
        var validator = new CatalogueItemRequestValidator();

        validator.Validate(Item(licence: "GPL-3.0")).IsValid.Should().BeFalse();
        validator.Validate(Item(licence: "CC-BY-4.0")).IsValid.Should().BeFalse();
        validator.Validate(Item(licence: "CC-BY-4.0", attribution: "Model by A. Artist")).IsValid.Should().BeTrue();
        validator.Validate(Item(min: 1.5m)).IsValid.Should().BeFalse();
        validator.Validate(Item(min: 0.555m)).IsValid.Should().BeFalse(); // two decimals at most
    }

    [Fact]
    public void Template_requests_validate_geometry()
    {
        var validator = new RoomTemplateRequestValidator();

        validator.Validate(new RoomTemplateRequest("Studio", null, RoomShapes.Rectangle(4000, 3000))).IsValid.Should().BeTrue();
        var bad = validator.Validate(new RoomTemplateRequest("Studio", null, RoomShapes.Rectangle(4000, 3000, ceilingMm: 100)));
        bad.IsValid.Should().BeFalse();
        bad.Errors.Should().Contain(e => e.PropertyName == "geometry");
        validator.Validate(new RoomTemplateRequest("Studio", null, null!)).IsValid.Should().BeFalse();
    }

    [Fact]
    public void Admin_queries_are_bounded()
    {
        new AdminUserQueryValidator().Validate(new AdminUserQuery(new string('x', 101), null, null, null, null, null)).IsValid.Should().BeFalse();
        new AdminUserQueryValidator().Validate(new AdminUserQuery(null, null, "Root", null, null, null)).IsValid.Should().BeFalse();
        new AdminUserQueryValidator().Validate(new AdminUserQuery("ada", null, "Admin", "-email", 2, 50)).IsValid.Should().BeTrue();

        var from = DateTimeOffset.UtcNow;
        new AuditLogQueryValidator().Validate(new AuditLogQuery(null, null, null, null, from, from.AddDays(-1), null, null)).IsValid.Should().BeFalse();
    }

    [Theory]
    [InlineData("deactivated", true)]
    [InlineData("Active", true)]
    [InlineData("2", false)]
    [InlineData("99", false)]
    [InlineData("deleted", false)]
    [InlineData("active,deactivated", false)]
    public void Status_filters_accept_names_in_any_case_only(string status, bool valid)
    {
        new AdminUserQueryValidator().Validate(new AdminUserQuery(null, status, null, null, null, null)).IsValid.Should().Be(valid);
        QueryFilters.Parse<Spacecraft.Domain.Users.UserStatus>(status).HasValue.Should().Be(valid);
    }

    [Fact]
    public void Category_filters_accept_camel_case_names() =>
        new CatalogueQueryValidator().Validate(new CatalogueQuery("bedroom", null, null, null, null, null, null)).IsValid.Should().BeTrue();

    [Fact]
    public void Temporary_passwords_follow_the_normal_policy()
    {
        new TemporaryPasswordRequestValidator().Validate(new TemporaryPasswordRequest("short")).IsValid.Should().BeFalse();
        new TemporaryPasswordRequestValidator().Validate(new TemporaryPasswordRequest("a long temporary passphrase")).IsValid.Should().BeTrue();
    }

    [Theory]
    [InlineData(null, null, 1, PageRules.DefaultPageSize, 0)]
    [InlineData(0, 0, 1, 1, 0)]
    [InlineData(-5, 1000, 1, PageRules.MaxPageSize, 0)]
    [InlineData(3, 10, 3, 10, 20)]
    [InlineData(int.MaxValue, 100, 100_000, 100, 9_999_900)]
    public void Paging_is_clamped(int? page, int? size, int expectedPage, int expectedSize, int expectedSkip) =>
        PageRules.Normalise(page, size).Should().Be((expectedPage, expectedSize, expectedSkip));

    [Theory]
    [InlineData(null, AdminUserSortField.CreatedAt, true)]
    [InlineData("name", AdminUserSortField.Name, false)]
    [InlineData("-lastLoginAt", AdminUserSortField.LastLoginAt, true)]
    [InlineData("EMAIL", AdminUserSortField.Email, false)]
    [InlineData("passwordHash", AdminUserSortField.CreatedAt, true)]
    [InlineData("1", AdminUserSortField.CreatedAt, true)]
    [InlineData("name; DROP TABLE Users", AdminUserSortField.CreatedAt, true)]
    public void Sort_accepts_only_known_fields(string? sort, AdminUserSortField field, bool descending) =>
        PageRules.ParseSort(sort, AdminUserSortField.CreatedAt, fallbackDescending: true).Should().Be((field, descending));
}
