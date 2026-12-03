using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Persistence.Configurations;

internal sealed class RefreshTokenConfiguration : IEntityTypeConfiguration<RefreshToken>
{
    public void Configure(EntityTypeBuilder<RefreshToken> builder)
    {
        builder.ToTable("RefreshTokens");
        builder.HasKey(t => t.Id);
        builder.Property(t => t.Id).ValueGeneratedNever();
        builder.Property(t => t.TokenHash).HasMaxLength(RefreshToken.HashLength).IsFixedLength().IsRequired();
        builder.Property(t => t.ClientType).HasConversion<string>().HasMaxLength(10);
        builder.Property(t => t.DeviceInfo).HasMaxLength(RefreshToken.DeviceInfoMaxLength);
        builder.Property(t => t.RevokedReason).HasConversion<string>().HasMaxLength(20);

        builder.HasIndex(t => t.TokenHash).IsUnique();
        builder.HasIndex(t => new { t.UserId, t.FamilyId });

        // Deleting a user removes their tokens. ReplacedById is deliberately not a foreign key: the chain is
        // informational, and a self-reference would complicate the cascade.
        builder.HasOne<AppUser>().WithMany().HasForeignKey(t => t.UserId).OnDelete(DeleteBehavior.Cascade);
    }
}

internal sealed class TwoFactorRecoveryCodeConfiguration : IEntityTypeConfiguration<TwoFactorRecoveryCode>
{
    public void Configure(EntityTypeBuilder<TwoFactorRecoveryCode> builder)
    {
        builder.ToTable("TwoFactorRecoveryCodes");
        builder.HasKey(c => c.Id);
        builder.Property(c => c.Id).ValueGeneratedNever();
        builder.Property(c => c.CodeHash).HasMaxLength(TwoFactorRecoveryCode.HashLength).IsFixedLength().IsRequired();
        builder.HasIndex(c => new { c.UserId, c.CodeHash }).IsUnique();
        builder.HasOne<AppUser>().WithMany().HasForeignKey(c => c.UserId).OnDelete(DeleteBehavior.Cascade);
    }
}

internal sealed class AuditLogConfiguration : IEntityTypeConfiguration<AuditLog>
{
    public void Configure(EntityTypeBuilder<AuditLog> builder)
    {
        builder.ToTable("AuditLogs");
        builder.HasKey(a => a.Id);
        builder.Property(a => a.Id).ValueGeneratedNever();
        builder.Property(a => a.Action).HasMaxLength(100).IsRequired();
        builder.Property(a => a.TargetType).HasMaxLength(50).IsRequired();
        builder.Property(a => a.TargetId).HasMaxLength(100);
        builder.Property(a => a.Outcome).HasConversion<string>().HasMaxLength(10);
        builder.Property(a => a.IpAddress).HasMaxLength(45);
        builder.Property(a => a.DetailsJson).HasMaxLength(AuditLog.DetailsMaxLength);

        builder.HasIndex(a => a.OccurredAt).IsDescending();
        builder.HasIndex(a => new { a.ActorUserId, a.OccurredAt });
    }
}

internal sealed class StorageDeletionConfiguration : IEntityTypeConfiguration<StorageDeletion>
{
    public void Configure(EntityTypeBuilder<StorageDeletion> builder)
    {
        builder.ToTable("StorageDeletions");
        builder.HasKey(d => d.Id);
        builder.Property(d => d.Id).ValueGeneratedNever();
        builder.Property(d => d.Key).HasMaxLength(512).IsRequired();
        builder.Property(d => d.Reason).HasMaxLength(50).IsRequired();
        builder.Property(d => d.LastError).HasMaxLength(1000);
        builder.HasIndex(d => d.NextAttemptAt);
    }
}
