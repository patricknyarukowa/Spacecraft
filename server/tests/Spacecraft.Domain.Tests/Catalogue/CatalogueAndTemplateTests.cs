using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Templates;

namespace Spacecraft.Domain.Tests.Catalogue;

public sealed class CatalogueAndTemplateTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);

    private static CatalogueItemSpec Spec(
        string licence = "CC0-1.0",
        string? attribution = null,
        decimal min = 0.5m,
        decimal max = 2m,
        int width = 2000,
        int variants = 1) => new(
        "Sofa",
        CatalogueCategory.Living,
        width,
        900,
        800,
        min,
        max,
        [.. Enumerable.Range(0, variants).Select(i => new CatalogueVariant($"V{i}", "#A1B2C3"))],
        licence,
        attribution,
        null);

    [Fact]
    public void Create_sets_fields_and_variants_round_trip()
    {
        var item = CatalogueItem.Create(Spec(), Now);

        item.IsActive.Should().BeTrue();
        item.Variants.Should().ContainSingle().Which.Should().Be(new CatalogueVariant("V0", "#A1B2C3"));
        item.CreatedAt.Should().Be(Now);
        item.ModelKey.Should().BeNull();
    }

    [Theory]
    [InlineData(1.1, 2)] // range must include 1
    [InlineData(0.5, 0.9)]
    [InlineData(0.1, 2)] // below the floor
    [InlineData(0.5, 6.5)] // above the ceiling
    public void Scale_range_must_include_one_and_stay_in_bounds(double min, double max) =>
        FluentActions.Invoking(() => CatalogueItem.Create(Spec(min: (decimal)min, max: (decimal)max), Now)).Should().Throw<ArgumentOutOfRangeException>();

    [Fact]
    public void Licence_must_be_allowed_and_cc_by_needs_attribution()
    {
        FluentActions.Invoking(() => CatalogueItem.Create(Spec(licence: "Proprietary"), Now)).Should().Throw<ArgumentException>();
        FluentActions.Invoking(() => CatalogueItem.Create(Spec(licence: "CC-BY-4.0"), Now)).Should().Throw<ArgumentException>();
        CatalogueItem.Create(Spec(licence: "CC-BY-4.0", attribution: "Model by A. Artist"), Now).Attribution.Should().Be("Model by A. Artist");
    }

    [Fact]
    public void Dimensions_and_variant_count_are_bounded()
    {
        FluentActions.Invoking(() => CatalogueItem.Create(Spec(width: 5), Now)).Should().Throw<ArgumentOutOfRangeException>();
        FluentActions.Invoking(() => CatalogueItem.Create(Spec(variants: CatalogueRules.MaxVariants + 1), Now)).Should().Throw<ArgumentException>();
    }

    [Fact]
    public void Replacing_files_returns_the_previous_key_once()
    {
        var item = CatalogueItem.Create(Spec(), Now);

        item.ReplaceModel("catalogue/a/model-1.glb", 100, Now).Should().BeNull();
        item.ReplaceModel("catalogue/a/model-2.glb", 200, Now).Should().Be("catalogue/a/model-1.glb");
        item.ReplaceModel("catalogue/a/model-2.glb", 200, Now).Should().BeNull(); // same content, same key
        item.ModelBytes.Should().Be(200);

        item.ReplaceThumbnail("catalogue/a/thumb-1.webp", Now).Should().BeNull();
        item.ReplaceThumbnail("catalogue/a/thumb-2.webp", Now).Should().Be("catalogue/a/thumb-1.webp");
    }

    [Fact]
    public void Retire_and_restore_toggle_visibility()
    {
        var item = CatalogueItem.Create(Spec(), Now);
        item.Retire(Now.AddDays(1));
        item.IsActive.Should().BeFalse();
        item.UpdatedAt.Should().Be(Now.AddDays(1));
        item.Restore(Now.AddDays(2));
        item.IsActive.Should().BeTrue();
    }

    [Fact]
    public void Templates_store_canonical_geometry_and_built_ins_are_read_only()
    {
        var geometry = RoomGeometryJson.Validate(RoomShapes.Rectangle(4000, 3000));
        var custom = RoomTemplate.Create("Studio", "  ", geometry, Now);
        var builtIn = RoomTemplate.Create("Rectangle", null, geometry, Now, isBuiltIn: true);

        custom.GeometryJson.Should().Be(geometry.CanonicalJson);
        custom.Update("Studio 2", "Bigger", RoomGeometryJson.Validate(RoomShapes.Rectangle(5000, 3000)), Now);
        custom.Name.Should().Be("Studio 2");
        FluentActions.Invoking(() => builtIn.Update("x", null, geometry, Now)).Should().Throw<InvalidOperationException>();
    }

    [Fact]
    public void Templates_refuse_invalid_geometry_results() =>
        FluentActions.Invoking(() => RoomTemplate.Create("Bad", null, RoomGeometryResult.Invalid("nope"), Now)).Should().Throw<ArgumentException>();
}
