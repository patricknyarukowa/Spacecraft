using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Templates;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// The single EF Core context: Identity schema, sessions, audit log, the storage-deletion outbox and (from Phase 3) product entities.
/// All queries are parameterised by EF Core; raw SQL must use parameters and be justified in a comment.
/// </summary>
public sealed class AppDbContext(DbContextOptions<AppDbContext> options)
    : IdentityDbContext<AppUser, AppRole, Guid, IdentityUserClaim<Guid>, IdentityUserRole<Guid>,
        IdentityUserLogin<Guid>, IdentityRoleClaim<Guid>, IdentityUserToken<Guid>>(options)
{
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();

    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();

    public DbSet<StorageDeletion> StorageDeletions => Set<StorageDeletion>();

    public DbSet<CatalogueItem> CatalogueItems => Set<CatalogueItem>();

    public DbSet<RoomTemplate> RoomTemplates => Set<RoomTemplate>();

    protected override void OnModelCreating(ModelBuilder builder)
    {
        base.OnModelCreating(builder);
        builder.ApplyConfigurationsFromAssembly(typeof(AppDbContext).Assembly);
    }

    protected override void ConfigureConventions(ModelConfigurationBuilder configurationBuilder)
    {
        // Explicit lengths everywhere; never nvarchar(max) by accident.
        configurationBuilder.Properties<string>().HaveMaxLength(256);
    }
}
