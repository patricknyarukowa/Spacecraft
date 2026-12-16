using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Templates;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence.Seed;

namespace Spacecraft.Infrastructure.Persistence.Configurations;

internal sealed class CatalogueItemConfiguration : IEntityTypeConfiguration<CatalogueItem>
{
    public void Configure(EntityTypeBuilder<CatalogueItem> builder)
    {
        builder.ToTable("CatalogueItems");
        builder.HasKey(i => i.Id);
        builder.Property(i => i.Id).ValueGeneratedNever();
        builder.Property(i => i.Name).HasMaxLength(CatalogueRules.NameMaxLength).IsRequired();
        builder.Property(i => i.Category).HasConversion<string>().HasMaxLength(20);
        builder.Property(i => i.MinScale).HasPrecision(4, 2);
        builder.Property(i => i.MaxScale).HasPrecision(4, 2);
        builder.Property(i => i.ModelKey).HasMaxLength(512);
        builder.Property(i => i.ThumbnailKey).HasMaxLength(512);
        builder.Property(i => i.VariantsJson).HasMaxLength(4000).IsRequired();
        builder.Property(i => i.Licence).HasMaxLength(20).IsRequired();
        builder.Property(i => i.Attribution).HasMaxLength(CatalogueRules.AttributionMaxLength);
        builder.Property(i => i.SourceUrl).HasMaxLength(CatalogueRules.SourceUrlMaxLength);
        builder.Property(i => i.RowVersion).IsRowVersion();
        builder.Ignore(i => i.Variants);

        builder.HasIndex(i => new { i.Category, i.IsActive });
        builder.HasIndex(i => i.Name);
    }
}

internal sealed class CatalogueListEntryConfiguration : IEntityTypeConfiguration<CatalogueListEntry>
{
    public void Configure(EntityTypeBuilder<CatalogueListEntry> builder)
    {
        builder.ToTable("CatalogueListEntries");
        builder.HasKey(e => new { e.UserId, e.Kind, e.CatalogueItemId });
        builder.Property(e => e.Kind).HasConversion<string>().HasMaxLength(10);
        builder.HasIndex(e => new { e.UserId, e.Kind, e.At });

        // Deleting the account (ADR-129) or an item removes its entries.
        builder.HasOne<AppUser>().WithMany().HasForeignKey(e => e.UserId).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<CatalogueItem>().WithMany().HasForeignKey(e => e.CatalogueItemId).OnDelete(DeleteBehavior.Cascade);
    }
}

internal sealed class RoomTemplateConfiguration : IEntityTypeConfiguration<RoomTemplate>
{
    public void Configure(EntityTypeBuilder<RoomTemplate> builder)
    {
        builder.ToTable("RoomTemplates");
        builder.HasKey(t => t.Id);
        builder.Property(t => t.Id).ValueGeneratedNever();
        builder.Property(t => t.Name).HasMaxLength(RoomTemplateRules.NameMaxLength).IsRequired();
        builder.Property(t => t.Description).HasMaxLength(RoomTemplateRules.DescriptionMaxLength);

        // nvarchar(max) is deliberate here and bounded in code (RoomGeometryLimits.MaxJsonBytes).
        builder.Property(t => t.GeometryJson).HasMaxLength(RoomGeometryLimits.MaxJsonBytes).IsRequired();
        builder.Property(t => t.ThumbnailKey).HasMaxLength(512);
        builder.HasIndex(t => t.IsActive);
        builder.HasData(BuiltInTemplates.Rows());
    }
}
