using System.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Admin;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Email;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Admin;

/// <summary>
/// Admin user management (CLAUDE.md section 3). Admins cannot act on their own account here, the system always keeps
/// one active admin, and every action (including refused ones) is audited. Passwords are never returned or logged.
/// </summary>
public sealed partial class AdminUserService(
    UserManager<AppUser> users,
    AppDbContext db,
    RefreshTokenService refreshTokens,
    UserSessionCache sessions,
    IEmailSender email,
    EmailTemplates templates,
    AuditWriter audit,
    TimeProvider time,
    IOptions<AuthSettings> settings,
    ILogger<AdminUserService> logger)
{
    private const string TargetType = "User";

    private static AppError UserNotFound => AppError.NotFound("user_not_found", "The user was not found.");

    public async Task<PagedResponse<AdminUserSummary>> ListAsync(AdminUserQuery query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var (page, pageSize, skip) = PageRules.Normalise(query.Page, query.PageSize);
        var (sort, descending) = PageRules.ParseSort(query.Sort, AdminUserSortField.CreatedAt, fallbackDescending: true);

        var users = db.Users.AsNoTracking();
        var search = query.Search?.Trim();
        if (!string.IsNullOrEmpty(search))
        {
            // EF Core parameterises and escapes LIKE wildcards in Contains.
            var upper = search.ToUpperInvariant();
            users = users.Where(u => u.NormalizedEmail!.Contains(upper) || u.DisplayName.Contains(search));
        }

        if (QueryFilters.Parse<UserStatus>(query.Status) is { } status)
        {
            users = users.Where(u => u.Status == status);
        }

        if (query.Role is not null)
        {
            var roleId = query.Role == RoleNames.Admin ? RoleNames.AdminRoleId : RoleNames.UserRoleId;
            users = users.Where(u => db.UserRoles.Any(ur => ur.UserId == u.Id && ur.RoleId == roleId));
        }

        users = (sort, descending) switch
        {
            (AdminUserSortField.Name, false) => users.OrderBy(u => u.DisplayName).ThenBy(u => u.NormalizedEmail),
            (AdminUserSortField.Name, true) => users.OrderByDescending(u => u.DisplayName).ThenBy(u => u.NormalizedEmail),
            (AdminUserSortField.Email, false) => users.OrderBy(u => u.NormalizedEmail),
            (AdminUserSortField.Email, true) => users.OrderByDescending(u => u.NormalizedEmail),
            (AdminUserSortField.LastLoginAt, false) => users.OrderBy(u => u.LastLoginAt).ThenBy(u => u.Id),
            (AdminUserSortField.LastLoginAt, true) => users.OrderByDescending(u => u.LastLoginAt).ThenBy(u => u.Id),
            (_, false) => users.OrderBy(u => u.CreatedAt).ThenBy(u => u.Id),
            _ => users.OrderByDescending(u => u.CreatedAt).ThenBy(u => u.Id),
        };

        var total = await users.CountAsync(cancellationToken);
        var rows = await users.Skip(skip).Take(pageSize).ToListAsync(cancellationToken);
        var roles = await RolesForAsync(rows.Select(u => u.Id).ToList(), cancellationToken);
        var now = time.GetUtcNow();
        var items = rows.Select(u => ToSummary(u, roles.GetValueOrDefault(u.Id, []), now)).ToList();
        return new PagedResponse<AdminUserSummary>(items, page, pageSize, total);
    }

    public async Task<Result<AdminUserDetail>> GetAsync(Guid userId, CancellationToken cancellationToken)
    {
        var user = await db.Users.AsNoTracking().FirstOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (user is null)
        {
            return UserNotFound;
        }

        var now = time.GetUtcNow();
        var roles = await RolesForAsync([user.Id], cancellationToken);
        var activeSessions = await db.RefreshTokens.CountAsync(
            t => t.UserId == user.Id && t.RevokedAt == null && t.ExpiresAt > now && t.FamilyExpiresAt > now, cancellationToken);
        return new AdminUserDetail(ToSummary(user, roles.GetValueOrDefault(user.Id, []), now), activeSessions, user.PhotoConsentVersion, user.PhotoConsentAt,
            user.PrivacyNoticeVersion, user.PrivacyNoticeAcceptedAt);
    }

    /// <summary>Blocks sign-in and ends every session at once (refresh tokens revoked, security stamp rotated).</summary>
    public async Task<Result<AdminUserDetail>> DeactivateAsync(Guid adminId, Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (adminId == userId)
        {
            return await DenyAsync(adminId, AuditActions.AdminUserDeactivated, userId, "self", context,
                AppError.Conflict("self_action", "You cannot deactivate your own account."), cancellationToken);
        }

        var strategy = db.Database.CreateExecutionStrategy();
        var outcome = await strategy.ExecuteAsync(async ct =>
        {
            // Serializable, so two admins deactivating each other at the same moment cannot leave no active admin.
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, ct);
            if (user is null)
            {
                return UserNotFound;
            }

            if (user.Status == UserStatus.Deactivated)
            {
                return (AppError?)null;
            }

            if (await IsAdminAsync(user.Id, ct) && !await OtherActiveAdminExistsAsync(user.Id, ct))
            {
                return AppError.Conflict("last_admin", "This is the only active administrator, so it cannot be deactivated.");
            }

            user.Status = UserStatus.Deactivated;
            user.SecurityStamp = Guid.NewGuid().ToString("N");
            await refreshTokens.RevokeAllForUserAsync(user.Id, RefreshTokenRevocationReason.Deactivated, ct);
            audit.Add(adminId, AuditActions.AdminUserDeactivated, TargetType, user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return null;
        }, cancellationToken);

        if (outcome is not null)
        {
            return outcome.Code == "last_admin"
                ? await DenyAsync(adminId, AuditActions.AdminUserDeactivated, userId, "last_admin", context, outcome, cancellationToken)
                : outcome;
        }

        sessions.Invalidate(userId);
        LogUserDeactivated(logger, adminId, userId);
        return await GetAsync(userId, cancellationToken);
    }

    public async Task<Result<AdminUserDetail>> ActivateAsync(Guid adminId, Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (adminId == userId)
        {
            return await DenyAsync(adminId, AuditActions.AdminUserActivated, userId, "self", context,
                AppError.Conflict("self_action", "You cannot change the status of your own account."), cancellationToken);
        }

        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (user is null)
        {
            return UserNotFound;
        }

        if (user.Status != UserStatus.Active)
        {
            user.Status = UserStatus.Active;
            audit.Add(adminId, AuditActions.AdminUserActivated, TargetType, user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(cancellationToken);
            sessions.Invalidate(user.Id);
            LogUserActivated(logger, adminId, userId);
        }

        return await GetAsync(userId, cancellationToken);
    }

    /// <summary>Option A: emails the user a time-limited, single-use reset link. The admin never sees the token.</summary>
    public async Task<Result> SendPasswordResetAsync(Guid adminId, Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (adminId == userId)
        {
            return await DenyAsync(adminId, AuditActions.AdminPasswordResetEmail, userId, "self", context,
                AppError.Conflict("self_action", "Use \"Change password\" on your own account instead."), cancellationToken);
        }

        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return UserNotFound;
        }

        if (user.Status != UserStatus.Active)
        {
            return AppError.Conflict("user_deactivated", "Activate the account before resetting its password.");
        }

        var token = await users.GeneratePasswordResetTokenAsync(user);
        await email.SendAsync(templates.ResetPassword(user.Email!, user.DisplayName, user.Email!, token, settings.Value.PasswordResetMinutes), cancellationToken);
        audit.Add(adminId, AuditActions.AdminPasswordResetEmail, TargetType, user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
        await db.SaveChangesAsync(cancellationToken);
        LogResetEmailSent(logger, adminId, userId);
        return Result.Success();
    }

    /// <summary>
    /// For an admin who lost both their phone and their recovery codes (ADR-105): turns off two-step verification and
    /// ends every session, so whoever might hold the old sessions is out. The user is told by email.
    /// </summary>
    public async Task<Result<AdminUserDetail>> DisableTwoFactorAsync(Guid adminId, Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        if (adminId == userId)
        {
            return await DenyAsync(adminId, AuditActions.AdminTwoFactorDisabled, userId, "self", context,
                AppError.Conflict("self_action", "Turn off two-step verification on your own account page instead."), cancellationToken);
        }

        var user = await db.Users.FirstOrDefaultAsync(u => u.Id == userId, cancellationToken);
        if (user is null)
        {
            return UserNotFound;
        }

        if (user.TotpEnabledAt is null)
        {
            return await GetAsync(userId, cancellationToken);
        }

        var strategy = db.Database.CreateExecutionStrategy();
        await strategy.ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            user.TotpSecret = null;
            user.TotpPendingSecret = null;
            user.TotpPendingAt = null;
            user.TotpEnabledAt = null;
            user.TotpLastTimeStep = null;
            user.TwoFactorEnabled = false;
            user.SecurityStamp = Guid.NewGuid().ToString("N");
            await db.TwoFactorRecoveryCodes.Where(c => c.UserId == user.Id).ExecuteDeleteAsync(ct);
            await refreshTokens.RevokeAllForUserAsync(user.Id, RefreshTokenRevocationReason.TwoFactorChanged, ct);
            audit.Add(adminId, AuditActions.AdminTwoFactorDisabled, TargetType, user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }, cancellationToken);

        sessions.Invalidate(userId);
        await email.SendAsync(templates.TwoFactorDisabled(user.Email!, user.DisplayName), cancellationToken);
        LogTwoFactorDisabled(logger, adminId, userId);
        return await GetAsync(userId, cancellationToken);
    }

    /// <summary>
    /// Option B (ADR-036): sets an admin-chosen temporary password that must be changed at next sign-in, and ends every
    /// session. The password passes the normal policy and breach check, and is never echoed, stored in plain text or logged.
    /// </summary>
    public async Task<Result> SetTemporaryPasswordAsync(
        Guid adminId,
        Guid userId,
        TemporaryPasswordRequest request,
        RequestContext context,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        if (adminId == userId)
        {
            return await DenyAsync(adminId, AuditActions.AdminTemporaryPassword, userId, "self", context,
                AppError.Conflict("self_action", "Use \"Change password\" on your own account instead."), cancellationToken);
        }

        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return UserNotFound;
        }

        if (user.Status != UserStatus.Active)
        {
            return AppError.Conflict("user_deactivated", "Activate the account before resetting its password.");
        }

        // A reset token lets Identity replace the password through its normal validators (length, breach list),
        // and rotates the security stamp, which kills existing access tokens.
        var token = await users.GeneratePasswordResetTokenAsync(user);
        var result = await users.ResetPasswordAsync(user, token, request.TemporaryPassword);
        if (!result.Succeeded)
        {
            return AuthService.ToValidation("temporaryPassword", result);
        }

        user.MustChangePassword = true;
        user.AccessFailedCount = 0;
        user.ConsecutiveLockouts = 0;
        user.LockoutEnd = null;
        await users.UpdateAsync(user);
        await refreshTokens.RevokeAllForUserAsync(user.Id, RefreshTokenRevocationReason.AdminPasswordReset, cancellationToken);
        sessions.Invalidate(user.Id);
        audit.Add(adminId, AuditActions.AdminTemporaryPassword, TargetType, user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
        await db.SaveChangesAsync(cancellationToken);
        await email.SendAsync(templates.TemporaryPasswordSet(user.Email!, user.DisplayName), cancellationToken);
        LogTemporaryPasswordSet(logger, adminId, userId);
        return Result.Success();
    }

    private async Task<AppError> DenyAsync(
        Guid adminId,
        string action,
        Guid userId,
        string reason,
        RequestContext context,
        AppError error,
        CancellationToken cancellationToken)
    {
        audit.Add(adminId, action, TargetType, userId.ToString("D"), AuditOutcome.Denied, context.IpAddress, new { reason });
        await db.SaveChangesAsync(cancellationToken);
        LogAdminActionDenied(logger, adminId, action, userId, reason);
        return error;
    }

    private async Task<Dictionary<Guid, List<string>>> RolesForAsync(List<Guid> userIds, CancellationToken cancellationToken)
    {
        var pairs = await db.UserRoles.AsNoTracking()
            .Where(ur => userIds.Contains(ur.UserId))
            .Join(db.Roles, ur => ur.RoleId, r => r.Id, (ur, r) => new { ur.UserId, r.Name })
            .ToListAsync(cancellationToken);
        return pairs.GroupBy(p => p.UserId).ToDictionary(g => g.Key, g => g.Select(p => p.Name!).Order(StringComparer.Ordinal).ToList());
    }

    private Task<bool> IsAdminAsync(Guid userId, CancellationToken cancellationToken) =>
        db.UserRoles.AnyAsync(ur => ur.UserId == userId && ur.RoleId == RoleNames.AdminRoleId, cancellationToken);

    private Task<bool> OtherActiveAdminExistsAsync(Guid userId, CancellationToken cancellationToken) =>
        db.UserRoles
            .Where(ur => ur.RoleId == RoleNames.AdminRoleId && ur.UserId != userId)
            .Join(db.Users, ur => ur.UserId, u => u.Id, (_, u) => u)
            .AnyAsync(u => u.Status == UserStatus.Active, cancellationToken);

    private static AdminUserSummary ToSummary(AppUser user, IReadOnlyList<string> roles, DateTimeOffset now) => new(
        user.Id,
        user.Email ?? string.Empty,
        user.DisplayName,
        roles,
        user.Status,
        user.EmailConfirmed,
        user.MustChangePassword,
        user.LockoutEnd is { } end && end > now,
        user.CreatedAt,
        user.LastLoginAt,
        user.TotpEnabledAt is not null);

    [LoggerMessage(EventId = 2001, EventName = "AdminUserDeactivated", Level = LogLevel.Warning, Message = "Admin {AdminId} deactivated user {UserId}.")]
    private static partial void LogUserDeactivated(ILogger logger, Guid adminId, Guid userId);

    [LoggerMessage(EventId = 2002, EventName = "AdminUserActivated", Level = LogLevel.Information, Message = "Admin {AdminId} activated user {UserId}.")]
    private static partial void LogUserActivated(ILogger logger, Guid adminId, Guid userId);

    [LoggerMessage(EventId = 2003, EventName = "AdminResetEmailSent", Level = LogLevel.Information, Message = "Admin {AdminId} sent a password reset email to user {UserId}.")]
    private static partial void LogResetEmailSent(ILogger logger, Guid adminId, Guid userId);

    [LoggerMessage(EventId = 2004, EventName = "AdminTemporaryPasswordSet", Level = LogLevel.Warning, Message = "Admin {AdminId} set a temporary password for user {UserId}.")]
    private static partial void LogTemporaryPasswordSet(ILogger logger, Guid adminId, Guid userId);

    [LoggerMessage(EventId = 2006, EventName = "AdminTwoFactorDisabled", Level = LogLevel.Warning, Message = "Admin {AdminId} turned off two-step verification for user {UserId}.")]
    private static partial void LogTwoFactorDisabled(ILogger logger, Guid adminId, Guid userId);

    [LoggerMessage(EventId = 2005, EventName = "AdminActionDenied", Level = LogLevel.Warning, Message = "Admin {AdminId} was refused {Action} on user {UserId}: {Reason}.")]
    private static partial void LogAdminActionDenied(ILogger logger, Guid adminId, string action, Guid userId, string reason);
}
