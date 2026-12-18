using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Projects;
using Spacecraft.Domain.Reconstructions;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Templates;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>Names of the EF Core named query filters (PLAN section 4.4). Opting out is explicit and easy to grep for.</summary>
public static class QueryFilterNames
{
    /// <summary>User-owned rows are visible only to their owner. Admin and job code must opt out explicitly.</summary>
    public const string Owner = "Owner";

    /// <summary>Soft-deleted projects, and their rooms and photos, are hidden.</summary>
    public const string SoftDelete = "SoftDelete";
}

/// <summary>
/// The single EF Core context: Identity schema, sessions, audit log, the storage-deletion outbox and product entities.
/// All queries are parameterised by EF Core; raw SQL must use parameters and be justified in a comment.
/// <para>
/// User-owned entities (projects, rooms, photos) carry two named query filters: <see cref="QueryFilterNames.Owner"/>
/// (rows of the current request's user only; no user means no rows) and <see cref="QueryFilterNames.SoftDelete"/>.
/// So a handler that forgets an ownership check still cannot read another user's data (deny by default).
/// </para>
/// </summary>
public sealed class AppDbContext(DbContextOptions<AppDbContext> options, ICurrentUser currentUser)
    : IdentityDbContext<AppUser, AppRole, Guid, IdentityUserClaim<Guid>, IdentityUserRole<Guid>,
        IdentityUserLogin<Guid>, IdentityRoleClaim<Guid>, IdentityUserToken<Guid>>(options)
{
    /// <summary>Read by the Owner filter on every query (EF parameterises context members per instance).</summary>
    private Guid CurrentUserId => currentUser.UserId ?? Guid.Empty;

    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();

    public DbSet<TwoFactorRecoveryCode> TwoFactorRecoveryCodes => Set<TwoFactorRecoveryCode>();

    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();

    public DbSet<StorageDeletion> StorageDeletions => Set<StorageDeletion>();

    public DbSet<CatalogueItem> CatalogueItems => Set<CatalogueItem>();

    public DbSet<RoomTemplate> RoomTemplates => Set<RoomTemplate>();

    public DbSet<CatalogueListEntry> CatalogueListEntries => Set<CatalogueListEntry>();

    public DbSet<Project> Projects => Set<Project>();

    public DbSet<Room> Rooms => Set<Room>();

    public DbSet<Photo> Photos => Set<Photo>();

    public DbSet<FloorPlan> FloorPlans => Set<FloorPlan>();

    public DbSet<WallTexture> WallTextures => Set<WallTexture>();

    public DbSet<Design> Designs => Set<Design>();

    public DbSet<DesignThumbnail> DesignThumbnails => Set<DesignThumbnail>();

    public DbSet<HouseLayout> HouseLayouts => Set<HouseLayout>();

    public DbSet<HouseVersion> HouseVersions => Set<HouseVersion>();

    public DbSet<HouseVersionThumbnail> HouseVersionThumbnails => Set<HouseVersionThumbnail>();

    public DbSet<Reconstruction> Reconstructions => Set<Reconstruction>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        builder.ApplyConfigurationsFromAssembly(typeof(AppDbContext).Assembly);

        builder.Entity<Project>().HasQueryFilter(QueryFilterNames.Owner, p => p.OwnerId == CurrentUserId);
        builder.Entity<Project>().HasQueryFilter(QueryFilterNames.SoftDelete, p => p.DeletedAt == null);
        builder.Entity<Room>().HasQueryFilter(QueryFilterNames.Owner, r => r.OwnerId == CurrentUserId);
        builder.Entity<Room>().HasQueryFilter(QueryFilterNames.SoftDelete, r => Projects.Any(p => p.Id == r.ProjectId));
        builder.Entity<FloorPlan>().HasQueryFilter(QueryFilterNames.Owner, p => p.OwnerId == CurrentUserId);
        builder.Entity<FloorPlan>().HasQueryFilter(QueryFilterNames.SoftDelete, p => Projects.Any(project => project.Id == p.ProjectId));
        builder.Entity<Photo>().HasQueryFilter(QueryFilterNames.Owner, p => p.OwnerId == CurrentUserId);
        builder.Entity<Photo>().HasQueryFilter(QueryFilterNames.SoftDelete, p => Rooms.Any(r => r.Id == p.RoomId));
        builder.Entity<WallTexture>().HasQueryFilter(QueryFilterNames.Owner, t => t.OwnerId == CurrentUserId);
        builder.Entity<WallTexture>().HasQueryFilter(QueryFilterNames.SoftDelete, t => Rooms.Any(r => r.Id == t.RoomId));
        builder.Entity<Design>().HasQueryFilter(QueryFilterNames.Owner, d => d.OwnerId == CurrentUserId);
        builder.Entity<Design>().HasQueryFilter(QueryFilterNames.SoftDelete, d => Rooms.Any(r => r.Id == d.RoomId));
        builder.Entity<DesignThumbnail>().HasQueryFilter(QueryFilterNames.Owner, t => t.OwnerId == CurrentUserId);
        builder.Entity<DesignThumbnail>().HasQueryFilter(QueryFilterNames.SoftDelete, t => Designs.Any(d => d.Id == t.DesignId));
        builder.Entity<HouseLayout>().HasQueryFilter(QueryFilterNames.Owner, l => l.OwnerId == CurrentUserId);
        builder.Entity<HouseLayout>().HasQueryFilter(QueryFilterNames.SoftDelete, l => Projects.Any(p => p.Id == l.ProjectId));
        builder.Entity<HouseVersion>().HasQueryFilter(QueryFilterNames.Owner, v => v.OwnerId == CurrentUserId);
        builder.Entity<HouseVersion>().HasQueryFilter(QueryFilterNames.SoftDelete, v => Projects.Any(p => p.Id == v.ProjectId));
        builder.Entity<HouseVersionThumbnail>().HasQueryFilter(QueryFilterNames.Owner, t => t.OwnerId == CurrentUserId);
        builder.Entity<HouseVersionThumbnail>().HasQueryFilter(QueryFilterNames.SoftDelete, t => HouseVersions.Any(v => v.Id == t.HouseVersionId));
        builder.Entity<Reconstruction>().HasQueryFilter(QueryFilterNames.Owner, r => r.OwnerId == CurrentUserId);
        builder.Entity<Reconstruction>().HasQueryFilter(QueryFilterNames.SoftDelete, r => Rooms.Any(room => room.Id == r.RoomId));
    }

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        // Explicit lengths everywhere; never nvarchar(max) by accident.
        configurationBuilder.Properties<string>().HaveMaxLength(256);
    }
}

/// <summary>No signed-in user (tooling, background jobs): the Owner filter matches no rows.</summary>
public sealed class NoCurrentUser : ICurrentUser
{
    public static NoCurrentUser Instance { get; } = new();

    public Guid? UserId => null;
}
