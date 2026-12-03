using System.Data;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>Account self-service: profile, photo consent, sign out everywhere and full erasure (POPIA).</summary>
public sealed partial class AccountService(
    UserManager<AppUser> users,
    AppDbContext db,
    RefreshTokenService refreshTokens,
    UserSessionCache sessions,
    AuditWriter audit,
    FailedPasswordCounter failedPasswords,
    TimeProvider time,
    ILogger<AccountService> logger)
{
    private static AppError SessionEnded => AppError.Unauthorized("session_ended", AuthMessages.SessionEnded);

    public async Task<Result<AccountResponse>> GetAsync(Guid userId)
    {
        var user = await users.FindByIdAsync(userId.ToString());
        return user is null ? SessionEnded : AuthService.ToAccount(user, await users.GetRolesAsync(user));
    }

    public async Task<Result<AccountResponse>> UpdateProfileAsync(Guid userId, UpdateProfileRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        user.DisplayName = DisplayNames.Normalise(request.DisplayName);
        await users.UpdateAsync(user);
        return AuthService.ToAccount(user, await users.GetRolesAsync(user));
    }

    /// <summary>
    /// Records consent to the photo privacy notice (ADR-037) with a set-based update, so it cannot be lost to a concurrent
    /// write to the user row, and audits it: consent is evidence the service must be able to show (POPIA).
    /// </summary>
    public async Task<Result<AccountResponse>> RecordPhotoConsentAsync(Guid userId, PhotoConsentRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var now = time.GetUtcNow();
        var updated = await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(set => set
            .SetProperty(u => u.PhotoConsentVersion, request.Version)
            .SetProperty(u => u.PhotoConsentAt, now), cancellationToken);
        if (updated == 0)
        {
            return SessionEnded;
        }

        audit.Add(userId, AuditActions.PhotoConsentGranted, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress, new { version = request.Version });
        await db.SaveChangesAsync(cancellationToken);
        return await GetAsync(userId);
    }

    /// <summary>
    /// Withdraws consent to the photo notice (POPIA section 11(2)(b)). New uploads are refused until consent is given
    /// again; stored photos stay until the user deletes them or the account. Audited, like the grant, as evidence.
    /// </summary>
    public async Task<Result<AccountResponse>> WithdrawPhotoConsentAsync(Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var updated = await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(set => set
            .SetProperty(u => u.PhotoConsentVersion, (int?)null)
            .SetProperty(u => u.PhotoConsentAt, (DateTimeOffset?)null), cancellationToken);
        if (updated == 0)
        {
            return SessionEnded;
        }

        audit.Add(userId, AuditActions.PhotoConsentWithdrawn, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress, null);
        await db.SaveChangesAsync(cancellationToken);
        return await GetAsync(userId);
    }

    /// <summary>Records that a signed-in user has read the current privacy notice after it changed (ADR-104).</summary>
    public async Task<Result<AccountResponse>> AcceptPrivacyNoticeAsync(Guid userId, PrivacyNoticeRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var now = time.GetUtcNow();
        var updated = await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(set => set
            .SetProperty(u => u.PrivacyNoticeVersion, request.Version)
            .SetProperty(u => u.PrivacyNoticeAcceptedAt, now), cancellationToken);
        if (updated == 0)
        {
            return SessionEnded;
        }

        audit.Add(userId, AuditActions.PrivacyNoticeAccepted, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress, new { version = request.Version });
        await db.SaveChangesAsync(cancellationToken);
        return await GetAsync(userId);
    }

    public async Task<Result> LogoutEverywhereAsync(Guid userId, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        await refreshTokens.RevokeAllForUserAsync(user.Id, RefreshTokenRevocationReason.LogoutEverywhere, cancellationToken);
        await users.UpdateSecurityStampAsync(user);
        sessions.Invalidate(user.Id);
        audit.Add(user.Id, AuditActions.LogoutEverywhere, "User", user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
        await db.SaveChangesAsync(cancellationToken);
        return Result.Success();
    }

    /// <summary>
    /// Deletes the account and, through cascades, everything it owns; blobs go to the storage-deletion outbox
    /// in the same transaction. The last active administrator cannot delete their account.
    /// </summary>
    public async Task<Result> DeleteAsync(Guid userId, DeleteAccountRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        if (await users.IsLockedOutAsync(user))
        {
            return AppError.TooManyRequests();
        }

        if (!await users.CheckPasswordAsync(user, request.Password))
        {
            await failedPasswords.RecordAsync(user.Id, cancellationToken);
            return AppError.Validation("password", "The password is incorrect.");
        }

        var isAdmin = await users.IsInRoleAsync(user, RoleNames.Admin);
        var strategy = db.Database.CreateExecutionStrategy();
        var outcome = await strategy.ExecuteAsync(async ct =>
        {
            // Serializable so two admins cannot delete themselves concurrently and leave none (PLAN section 4.3).
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            if (isAdmin && !await OtherActiveAdminExistsAsync(user.Id, ct))
            {
                return AppError.Conflict("last_admin", "You are the only active administrator, so this account cannot be deleted.");
            }

            var now = time.GetUtcNow();
            db.StorageDeletions.Add(StorageDeletion.ForPrefix(StorageDeletion.UserPrefix(user.Id), "AccountDeleted", now));
            audit.Add(user.Id, AuditActions.AccountDeleted, "User", user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(ct);

            var deleted = await users.DeleteAsync(user);
            if (!deleted.Succeeded)
            {
                throw new InvalidOperationException("Account deletion failed: " + string.Join(", ", deleted.Errors.Select(e => e.Code)));
            }

            await transaction.CommitAsync(ct);
            return (AppError?)null;
        }, cancellationToken);

        if (outcome is not null)
        {
            return outcome;
        }

        sessions.Invalidate(user.Id);
        LogAccountDeleted(logger, user.Id);
        return Result.Success();
    }

    private Task<bool> OtherActiveAdminExistsAsync(Guid userId, CancellationToken cancellationToken) =>
        db.UserRoles
            .Where(ur => ur.RoleId == RoleNames.AdminRoleId && ur.UserId != userId)
            .Join(db.Users, ur => ur.UserId, u => u.Id, (_, u) => u)
            .AnyAsync(u => u.Status == UserStatus.Active, cancellationToken);

    [LoggerMessage(EventId = 1010, EventName = "AccountDeleted", Level = LogLevel.Information, Message = "User {UserId} deleted their account.")]
    private static partial void LogAccountDeleted(ILogger logger, Guid userId);
}
