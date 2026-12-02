using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Identity;

/// <summary>
/// Creates the first administrator from configuration (CLAUDE.md section 3): user-secrets in development,
/// Key Vault in production. Idempotent: does nothing while any active admin exists. The account starts with a
/// confirmed email and <see cref="AppUser.MustChangePassword"/>, so the configured password works only once.
/// It never promotes an existing account, because whoever registered that email first would become admin.
/// </summary>
public static partial class AdminSeeder
{
    public static async Task SeedAsync(IServiceProvider services, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(services);
        await using var scope = services.CreateAsyncScope();
        var provider = scope.ServiceProvider;
        var settings = provider.GetRequiredService<IOptions<SeedAdminSettings>>().Value;
        var logger = provider.GetRequiredService<ILoggerFactory>().CreateLogger(typeof(AdminSeeder));
        if (!settings.IsConfigured)
        {
            return;
        }

        var db = provider.GetRequiredService<AppDbContext>();
        var activeAdminExists = await db.UserRoles
            .Where(ur => ur.RoleId == RoleNames.AdminRoleId)
            .Join(db.Users, ur => ur.UserId, u => u.Id, (_, u) => u)
            .AnyAsync(u => u.Status == UserStatus.Active, cancellationToken);
        if (activeAdminExists)
        {
            LogSkipped(logger, "an active administrator already exists");
            return;
        }

        var users = provider.GetRequiredService<UserManager<AppUser>>();
        if (await users.FindByEmailAsync(settings.Email!) is not null)
        {
            LogEmailTaken(logger);
            return;
        }

        var admin = new AppUser
        {
            UserName = settings.Email!.Trim(),
            Email = settings.Email.Trim(),
            EmailConfirmed = true,
            DisplayName = DisplayNames.Normalise(settings.DisplayName),
            MustChangePassword = true,
            CreatedAt = provider.GetRequiredService<TimeProvider>().GetUtcNow(),
        };

        var created = await users.CreateAsync(admin, settings.Password!);
        if (!created.Succeeded)
        {
            // Error codes only: descriptions are safe, but the password itself must never be logged.
            throw new InvalidOperationException(
                "The configured Seed:Admin account could not be created: " + string.Join(", ", created.Errors.Select(e => e.Code)));
        }

        await users.AddToRolesAsync(admin, [RoleNames.User, RoleNames.Admin]);
        provider.GetRequiredService<AuditWriter>()
            .Add(null, AuditActions.AdminSeeded, "User", admin.Id.ToString("D"), AuditOutcome.Success, ipAddress: null);
        await db.SaveChangesAsync(cancellationToken);
        LogSeeded(logger, admin.Id);
    }

    [LoggerMessage(EventId = 1401, EventName = "AdminSeeded", Level = LogLevel.Warning,
        Message = "Seeded administrator {UserId}. The configured password must be changed at first sign-in; remove Seed:Admin from configuration.")]
    private static partial void LogSeeded(ILogger logger, Guid userId);

    [LoggerMessage(EventId = 1402, EventName = "AdminSeedSkipped", Level = LogLevel.Debug, Message = "Admin seeding skipped: {Reason}.")]
    private static partial void LogSkipped(ILogger logger, string reason);

    [LoggerMessage(EventId = 1403, EventName = "AdminSeedEmailTaken", Level = LogLevel.Error,
        Message = "Admin seeding skipped: Seed:Admin:Email already belongs to a non-admin account. Configure a different address.")]
    private static partial void LogEmailTaken(ILogger logger);
}
