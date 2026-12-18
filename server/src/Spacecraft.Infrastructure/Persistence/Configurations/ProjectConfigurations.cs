using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Domain.Scenes;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Templates;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Persistence.Configurations;

// Cascades (PLAN section 5.1): user -> projects -> rooms -> photos. OwnerId on rooms and photos is denormalised for the
// ownership filter and deliberately has no foreign key: SQL Server allows only one cascade path per table.

internal sealed class ProjectConfiguration : IEntityTypeConfiguration<Project>
{
    public void Configure(EntityTypeBuilder<Project> builder)
    {
        builder.ToTable("Projects");
        builder.HasKey(p => p.Id);
        builder.Property(p => p.Id).ValueGeneratedNever();
        builder.Property(p => p.Name).HasMaxLength(ProjectRules.NameMaxLength).IsRequired();
        builder.Property(p => p.Type).HasConversion<string>().HasMaxLength(10);
        builder.Property(p => p.Description).HasMaxLength(ProjectRules.DescriptionMaxLength);

        // Up to 16 "#RRGGBB" strings as a JSON array.
        builder.Property(p => p.RecentColoursJson).HasMaxLength(200).IsUnicode(false).IsRequired().HasDefaultValue("[]");
        builder.Property(p => p.RowVersion).IsRowVersion();
        builder.Ignore(p => p.IsDeleted);

        builder.HasOne<AppUser>().WithMany().HasForeignKey(p => p.OwnerId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(p => new { p.OwnerId, p.DeletedAt, p.UpdatedAt }).IsDescending(false, false, true);
    }
}

internal sealed class RoomConfiguration : IEntityTypeConfiguration<Room>
{
    public void Configure(EntityTypeBuilder<Room> builder)
    {
        builder.ToTable("Rooms", t => t.HasCheckConstraint("CK_Rooms_PlanRotationDeg", "[PlanRotationDeg] IN (0, 90, 180, 270)"));
        builder.HasKey(r => r.Id);
        builder.Property(r => r.Id).ValueGeneratedNever();
        builder.Property(r => r.Name).HasMaxLength(RoomRules.NameMaxLength).IsRequired();

        // Bounded in code (RoomGeometryLimits.MaxJsonBytes), as for templates.
        builder.Property(r => r.GeometryJson).HasMaxLength(RoomGeometryLimits.MaxJsonBytes).IsRequired();
        builder.Property(r => r.RowVersion).IsRowVersion();

        builder.HasOne<Project>().WithMany().HasForeignKey(r => r.ProjectId).OnDelete(DeleteBehavior.Cascade);

        // Templates are never hard-deleted (they are retired), so the reference can stay a plain foreign key.
        builder.HasOne<RoomTemplate>().WithMany().HasForeignKey(r => r.TemplateId).OnDelete(DeleteBehavior.NoAction);

        // Plans and rooms both cascade from projects. SQL Server refuses a second cascade path, so deleting a plan
        // clears this reference in the same transaction (FloorPlanService) and keeps the room's position (ADR-139).
        builder.HasOne<FloorPlan>().WithMany().HasForeignKey(r => r.FloorPlanId).OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(r => r.FloorPlanId);
        builder.Property(r => r.PlanRotationDeg).HasDefaultValue(0);
        builder.HasIndex(r => new { r.ProjectId, r.SortOrder });
        builder.HasIndex(r => r.OwnerId);
    }
}

internal sealed class FloorPlanConfiguration : IEntityTypeConfiguration<FloorPlan>
{
    public void Configure(EntityTypeBuilder<FloorPlan> builder)
    {
        builder.ToTable("FloorPlans");
        builder.HasKey(p => p.Id);
        builder.Property(p => p.Id).ValueGeneratedNever();
        builder.Property(p => p.StorageKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.Property(p => p.ThumbnailKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.Property(p => p.OriginalFileName).HasMaxLength(Domain.Common.FileNames.MaxLength).IsRequired();
        builder.Property(p => p.Sha256).HasMaxLength(64).IsFixedLength().IsUnicode(false).IsRequired();

        // Bounded in code (FloorPlanDraft.MaxJsonBytes).
        builder.Property(p => p.DraftJson).HasMaxLength(FloorPlanDraft.MaxJsonBytes).IsRequired();
        builder.Property(p => p.RowVersion).IsRowVersion();
        builder.Ignore(p => p.Scale);
        builder.Ignore(p => p.StoragePrefix);

        builder.HasOne<Project>().WithMany().HasForeignKey(p => p.ProjectId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(p => new { p.ProjectId, p.UploadedAt });
        builder.HasIndex(p => p.OwnerId);

        // The orphan sweeper looks blobs up by key.
        builder.HasIndex(p => p.StorageKey);
    }
}

internal sealed class PhotoConfiguration : IEntityTypeConfiguration<Photo>
{
    public void Configure(EntityTypeBuilder<Photo> builder)
    {
        builder.ToTable("Photos");
        builder.HasKey(p => p.Id);
        builder.Property(p => p.Id).ValueGeneratedNever();
        builder.Property(p => p.StorageKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.Property(p => p.ThumbnailKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.Property(p => p.OriginalFileName).HasMaxLength(Domain.Common.FileNames.MaxLength).IsRequired();
        builder.Property(p => p.ContentType).HasMaxLength(50).IsRequired();
        builder.Property(p => p.WallTag).HasMaxLength(PhotoRules.WallTagMaxLength);
        builder.Property(p => p.Sha256).HasMaxLength(64).IsFixedLength().IsUnicode(false).IsRequired();
        builder.Ignore(p => p.StoragePrefix);

        builder.HasOne<Room>().WithMany().HasForeignKey(p => p.RoomId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(p => new { p.RoomId, p.UploadedAt });
        builder.HasIndex(p => p.OwnerId);

        // The orphan sweeper looks blobs up by key.
        builder.HasIndex(p => p.StorageKey);
    }
}

internal sealed class WallTextureConfiguration : IEntityTypeConfiguration<WallTexture>
{
    public void Configure(EntityTypeBuilder<WallTexture> builder)
    {
        builder.ToTable("WallTextures");
        builder.HasKey(t => t.Id);
        builder.Property(t => t.Id).ValueGeneratedNever();
        builder.Property(t => t.WallId).HasMaxLength(PhotoRules.WallTagMaxLength).IsUnicode(false).IsRequired();
        builder.Property(t => t.StorageKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.Property(t => t.CornersJson).HasMaxLength(400).IsUnicode(false).IsRequired();

        // Photos cascade from rooms, and textures from photos. SQL Server refuses a second cascade path from rooms,
        // so the room reference takes no action: every texture goes with its photo first.
        builder.HasOne<Photo>().WithMany().HasForeignKey(t => t.PhotoId).OnDelete(DeleteBehavior.Cascade);
        builder.HasOne<Room>().WithMany().HasForeignKey(t => t.RoomId).OnDelete(DeleteBehavior.NoAction);

        // One texture per wall: a new one replaces the old (ADR-034).
        builder.HasIndex(t => new { t.RoomId, t.WallId }).IsUnique();
        builder.HasIndex(t => t.OwnerId);
        builder.HasIndex(t => t.StorageKey);
    }
}

internal sealed class DesignConfiguration : IEntityTypeConfiguration<Design>
{
    public void Configure(EntityTypeBuilder<Design> builder)
    {
        builder.ToTable("Designs");
        builder.HasKey(d => d.Id);
        builder.Property(d => d.Id).ValueGeneratedNever();
        builder.Property(d => d.Name).HasMaxLength(DesignRules.NameMaxLength).IsRequired();

        // Bounded in code (SceneLimits.MaxJsonBytes).
        builder.Property(d => d.SceneJson).HasMaxLength(SceneLimits.MaxJsonBytes).IsRequired();
        builder.Property(d => d.RowVersion).IsRowVersion();

        builder.HasOne<Room>().WithMany().HasForeignKey(d => d.RoomId).OnDelete(DeleteBehavior.Cascade);

        // Exactly one current-state design per room.
        builder.HasIndex(d => d.RoomId).IsUnique().HasFilter("[IsCurrentState] = 1").HasDatabaseName("IX_Designs_RoomId_CurrentState");

        // One design per room per house version (ADR-141). Rooms and versions both cascade from projects, and SQL
        // Server refuses a second cascade path, so deleting a version deletes its designs in the same transaction.
        builder.HasOne<HouseVersion>().WithMany().HasForeignKey(d => d.HouseVersionId).OnDelete(DeleteBehavior.NoAction);
        builder.HasIndex(d => new { d.RoomId, d.HouseVersionId }).IsUnique().HasFilter("[HouseVersionId] IS NOT NULL")
            .HasDatabaseName("IX_Designs_RoomId_HouseVersionId");
        builder.HasIndex(d => d.HouseVersionId);
        builder.HasIndex(d => new { d.RoomId, d.CreatedAt });
        builder.HasIndex(d => d.OwnerId);
    }
}

internal sealed class DesignThumbnailConfiguration : IEntityTypeConfiguration<DesignThumbnail>
{
    public void Configure(EntityTypeBuilder<DesignThumbnail> builder)
    {
        builder.ToTable("DesignThumbnails");
        builder.HasKey(t => t.DesignId);
        builder.Property(t => t.DesignId).ValueGeneratedNever();
        builder.Property(t => t.StorageKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.HasOne<Design>().WithOne().HasForeignKey<DesignThumbnail>(t => t.DesignId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(t => t.OwnerId);
        builder.HasIndex(t => t.StorageKey);
    }
}

internal sealed class HouseLayoutConfiguration : IEntityTypeConfiguration<HouseLayout>
{
    public void Configure(EntityTypeBuilder<HouseLayout> builder)
    {
        builder.ToTable("HouseLayouts");
        builder.HasKey(l => l.Id);
        builder.Property(l => l.Id).ValueGeneratedNever();

        // Bounded in code (HouseRules.MaxLayoutJsonBytes).
        builder.Property(l => l.LayoutJson).HasMaxLength(HouseRules.MaxLayoutJsonBytes).IsRequired();
        builder.Property(l => l.RowVersion).IsRowVersion();
        builder.HasOne<Project>().WithMany().HasForeignKey(l => l.ProjectId).OnDelete(DeleteBehavior.Cascade);

        // One layout per house.
        builder.HasIndex(l => l.ProjectId).IsUnique();
        builder.HasIndex(l => l.OwnerId);
    }
}

internal sealed class HouseVersionConfiguration : IEntityTypeConfiguration<HouseVersion>
{
    public void Configure(EntityTypeBuilder<HouseVersion> builder)
    {
        builder.ToTable("HouseVersions");
        builder.HasKey(v => v.Id);
        builder.Property(v => v.Id).ValueGeneratedNever();
        builder.Property(v => v.Name).HasMaxLength(DesignRules.NameMaxLength).IsRequired();
        builder.Property(v => v.FinishesJson).HasMaxLength(HouseRules.MaxFinishesJsonBytes).IsRequired();

        // Null until a garden is saved (ADR-149); bounded in code (OutdoorRules.MaxGardenJsonBytes).
        builder.Property(v => v.GardenJson).HasMaxLength(OutdoorRules.MaxGardenJsonBytes);
        builder.Property(v => v.RowVersion).IsRowVersion();
        builder.HasOne<Project>().WithMany().HasForeignKey(v => v.ProjectId).OnDelete(DeleteBehavior.Cascade);

        // Exactly one current state per house.
        builder.HasIndex(v => v.ProjectId).IsUnique().HasFilter("[IsCurrentState] = 1").HasDatabaseName("IX_HouseVersions_ProjectId_CurrentState");
        builder.HasIndex(v => new { v.ProjectId, v.CreatedAt });
        builder.HasIndex(v => v.OwnerId);
    }
}

internal sealed class HouseVersionThumbnailConfiguration : IEntityTypeConfiguration<HouseVersionThumbnail>
{
    public void Configure(EntityTypeBuilder<HouseVersionThumbnail> builder)
    {
        builder.ToTable("HouseVersionThumbnails");
        builder.HasKey(t => t.HouseVersionId);
        builder.Property(t => t.HouseVersionId).ValueGeneratedNever();
        builder.Property(t => t.StorageKey).HasMaxLength(StorageKeys.MaxLength).IsRequired();
        builder.HasOne<HouseVersion>().WithOne().HasForeignKey<HouseVersionThumbnail>(t => t.HouseVersionId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(t => t.OwnerId);
        builder.HasIndex(t => t.StorageKey);
    }
}

internal sealed class ReconstructionConfiguration : IEntityTypeConfiguration<Reconstruction>
{
    public void Configure(EntityTypeBuilder<Reconstruction> builder)
    {
        builder.ToTable("Reconstructions");
        builder.HasKey(r => r.Id);
        builder.Property(r => r.Id).ValueGeneratedNever();

        // Stored as names: the worker's claim SQL compares them as literals.
        builder.Property(r => r.Status).HasConversion<string>().HasMaxLength(20).IsUnicode(false);
        builder.Property(r => r.Verdict).HasConversion<string>().HasMaxLength(20).IsUnicode(false);
        builder.Property(r => r.Step).HasMaxLength(ReconstructionRules.StepMaxLength).IsUnicode(false);
        builder.Property(r => r.ErrorCode).HasMaxLength(ReconstructionRules.ErrorCodeMaxLength).IsUnicode(false);

        // Bounded in code (ReconstructionRules).
        builder.Property(r => r.InputJson).HasMaxLength(ReconstructionRules.MaxInputJsonBytes).IsRequired();
        builder.Property(r => r.CheckJson).HasMaxLength(ReconstructionRules.MaxCheckJsonBytes);
        builder.Property(r => r.ProposalJson).HasMaxLength(ReconstructionRules.MaxProposalJsonBytes);
        builder.Property(r => r.RowVersion).IsRowVersion();
        builder.Ignore(r => r.IsRunning);
        builder.Ignore(r => r.IsFinished);
        builder.Ignore(r => r.CanBuild);

        builder.HasOne<Room>().WithMany().HasForeignKey(r => r.RoomId).OnDelete(DeleteBehavior.Cascade);
        builder.HasIndex(r => new { r.RoomId, r.CreatedAt });
        builder.HasIndex(r => new { r.OwnerId, r.CreatedAt });

        // The worker's claim and the expiry sweep.
        builder.HasIndex(r => new { r.Status, r.CreatedAt });
    }
}
