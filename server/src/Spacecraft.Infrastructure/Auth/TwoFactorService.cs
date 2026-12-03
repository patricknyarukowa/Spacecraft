using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Email;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>
/// Two-step verification with an authenticator app (ADR-105): setup with a QR code, recovery codes, and code checks
/// for sign-in and for sensitive changes. Wrong codes at sign-in and when turning it off count towards the same
/// escalating lockout as wrong passwords. Every change is audited and emailed to the account owner.
/// </summary>
public sealed partial class TwoFactorService(
    UserManager<AppUser> users,
    AppDbContext db,
    TotpSecretProtector protector,
    RefreshTokenService refreshTokens,
    UserSessionCache sessions,
    SessionIssuer sessionIssuer,
    IEmailSender email,
    EmailTemplates templates,
    AuditWriter audit,
    FailedPasswordCounter failedPasswords,
    TimeProvider time,
    IOptions<TwoFactorSettings> settings,
    ILogger<TwoFactorService> logger)
{
    private readonly TwoFactorSettings _settings = settings.Value;

    private static AppError SessionEnded => AppError.Unauthorized("session_ended", AuthMessages.SessionEnded);

    private static AppError WrongCode => AppError.Validation("code", "That code didn't work. Check the time on your phone and try again.");

    private static AppError TooManyAttempts => AppError.TooManyRequests();

    public async Task<Result<TwoFactorStatusResponse>> GetStatusAsync(Guid userId, bool sessionVerified, CancellationToken cancellationToken)
    {
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        var left = user.TotpEnabledAt is null ? 0 : await UnusedRecoveryCodesAsync(userId, cancellationToken);
        return new TwoFactorStatusResponse(user.TotpEnabledAt is not null, left, _settings.RequiredForAdmins, sessionVerified);
    }

    /// <summary>Starts setup with a new secret. Nothing changes for sign-in until a code from it is confirmed.</summary>
    public async Task<Result<TwoFactorSetupResponse>> BeginSetupAsync(Guid userId, CancellationToken cancellationToken)
    {
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        if (user.TotpEnabledAt is not null)
        {
            return AppError.Conflict("two_factor_enabled", "Two-step verification is already on. Turn it off first to set up a new phone.");
        }

        var secret = Totp.NewSecret();
        var updated = await db.Users.Where(u => u.Id == userId).ExecuteUpdateAsync(set => set
            .SetProperty(u => u.TotpPendingSecret, protector.Protect(userId, secret))
            .SetProperty(u => u.TotpPendingAt, time.GetUtcNow()), cancellationToken);
        if (updated == 0)
        {
            return SessionEnded;
        }

        var key = Base32.Encode(secret);
        var grouped = string.Join(' ', key.Chunk(4).Select(c => new string(c)));
        return new TwoFactorSetupResponse(grouped, Totp.AuthenticatorUri(_settings.Issuer, user.Email!, secret));
    }

    /// <summary>
    /// Confirms setup with a code from the new secret. Ends every other session (they did not pass the second step) and
    /// returns a fresh, verified session for the caller plus the recovery codes, shown once.
    /// </summary>
    public async Task<Result<(IReadOnlyList<string> Codes, IssuedSession Session)>> EnableAsync(
        Guid userId, EnableTwoFactorRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        if (user.TotpEnabledAt is not null)
        {
            return AppError.Conflict("two_factor_enabled", "Two-step verification is already on.");
        }

        var now = time.GetUtcNow();
        var pending = protector.Unprotect(userId, user.TotpPendingSecret);
        if (pending is null || user.TotpPendingAt is null || now - user.TotpPendingAt > TimeSpan.FromMinutes(_settings.SetupMinutes))
        {
            return AppError.Validation("code", "This setup has expired. Start again to get a new QR code.");
        }

        // Typos here only fail the user's own setup, so they don't count towards the lockout.
        var step = Totp.Verify(pending, request.Code, now, lastUsedStep: null);
        if (step is null)
        {
            return WrongCode;
        }

        user.TotpSecret = user.TotpPendingSecret;
        user.TotpPendingSecret = null;
        user.TotpPendingAt = null;
        user.TotpEnabledAt = now;
        user.TotpLastTimeStep = step;
        user.TwoFactorEnabled = true;
        audit.Add(userId, AuditActions.TwoFactorEnabled, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress);

        // The secret, the recovery codes, the new security stamp and the audit entry commit together, and the concurrency
        // stamp refuses a stale write. The rotated stamp ends every existing access token; the refresh families go next.
        IReadOnlyList<string> codes = [];
        var saved = await InTransactionAsync(async ct =>
        {
            codes = await ReplaceRecoveryCodesAsync(userId, now, ct);
            return (await users.UpdateSecurityStampAsync(user)).Succeeded;
        }, cancellationToken);
        if (!saved)
        {
            return AppError.Conflict("concurrent_change", "Your account changed at the same time. Start the setup again.");
        }

        await refreshTokens.RevokeAllForUserAsync(userId, RefreshTokenRevocationReason.TwoFactorChanged, cancellationToken);

        sessions.Invalidate(userId);
        LogEnabled(logger, userId);
        await email.SendAsync(templates.TwoFactorEnabled(user.Email!, user.DisplayName), cancellationToken);
        var session = await sessionIssuer.IssueAsync(user, request.Client, context, multiFactor: true, cancellationToken);
        return (codes, session);
    }

    /// <summary>Turns two-step verification off. Needs the password and a current code (or a recovery code).</summary>
    public async Task<Result> DisableAsync(Guid userId, DisableTwoFactorRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        if (user.TotpEnabledAt is null)
        {
            return AppError.Conflict("two_factor_disabled", "Two-step verification is already off.");
        }

        if (await users.IsLockedOutAsync(user))
        {
            return TooManyAttempts;
        }

        if (!await users.CheckPasswordAsync(user, request.Password))
        {
            await failedPasswords.RecordAsync(userId, cancellationToken);
            return AppError.Validation("password", "The password is incorrect.");
        }

        if (await VerifyAsync(user, request.Code, context, cancellationToken) == CodeCheck.Wrong)
        {
            return WrongCode;
        }

        // Reload: a recovery code or the replay guard may have changed the row since it was read.
        await db.Entry(user).ReloadAsync(cancellationToken);
        user.TotpSecret = null;
        user.TotpPendingSecret = null;
        user.TotpPendingAt = null;
        user.TotpEnabledAt = null;
        user.TotpLastTimeStep = null;
        user.TwoFactorEnabled = false;
        audit.Add(userId, AuditActions.TwoFactorDisabled, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress);
        var saved = await InTransactionAsync(async ct =>
        {
            await db.TwoFactorRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(ct);
            return (await users.UpdateAsync(user)).Succeeded;
        }, cancellationToken);
        if (!saved)
        {
            return AppError.Conflict("concurrent_change", "Your account changed at the same time. Try again.");
        }

        sessions.Invalidate(userId);
        LogDisabled(logger, userId);
        await email.SendAsync(templates.TwoFactorDisabled(user.Email!, user.DisplayName), cancellationToken);
        return Result.Success();
    }

    /// <summary>Replaces every recovery code with a new set, after a current code.</summary>
    public async Task<Result<IReadOnlyList<string>>> RegenerateRecoveryCodesAsync(
        Guid userId, TwoFactorCodeRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        if (user.TotpEnabledAt is null)
        {
            return AppError.Conflict("two_factor_disabled", "Turn on two-step verification first.");
        }

        if (await users.IsLockedOutAsync(user))
        {
            return TooManyAttempts;
        }

        if (await VerifyAsync(user, request.Code, context, cancellationToken) == CodeCheck.Wrong)
        {
            return WrongCode;
        }

        IReadOnlyList<string> codes = [];
        await InTransactionAsync(async ct =>
        {
            codes = await ReplaceRecoveryCodesAsync(userId, time.GetUtcNow(), ct);
            audit.Add(userId, AuditActions.TwoFactorRecoveryCodesRegenerated, "User", userId.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(ct);
            return true;
        }, cancellationToken);
        return Result.Success(codes);
    }

    /// <summary>
    /// Checks an authenticator code (each time step accepted once) or a recovery code (each usable once). A wrong code
    /// counts towards the lockout; a used recovery code is audited and the owner is emailed.
    /// </summary>
    public async Task<CodeCheck> VerifyAsync(AppUser user, string? code, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(user);
        ArgumentNullException.ThrowIfNull(context);
        var now = time.GetUtcNow();
        if (Totp.NormaliseCode(code) is not null)
        {
            var secret = protector.Unprotect(user.Id, user.TotpSecret);
            var step = secret is null ? null : Totp.Verify(secret, code, now, user.TotpLastTimeStep);
            // The conditional update makes the step single-use even when two requests carry the same code.
            if (step is not null && await db.Users
                    .Where(u => u.Id == user.Id && (u.TotpLastTimeStep == null || u.TotpLastTimeStep < step))
                    .ExecuteUpdateAsync(set => set.SetProperty(u => u.TotpLastTimeStep, step), cancellationToken) == 1)
            {
                return CodeCheck.Authenticator;
            }
        }
        else if (TwoFactorRecoveryCode.Hash(code) is { } hash)
        {
            var redeemed = await db.TwoFactorRecoveryCodes
                .Where(c => c.UserId == user.Id && c.CodeHash == hash && c.UsedAt == null)
                .ExecuteUpdateAsync(set => set.SetProperty(c => c.UsedAt, now), cancellationToken);
            if (redeemed == 1)
            {
                var left = await UnusedRecoveryCodesAsync(user.Id, cancellationToken);
                audit.Add(user.Id, AuditActions.TwoFactorRecoveryCodeUsed, "User", user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress, new { left });
                await db.SaveChangesAsync(cancellationToken);
                await email.SendAsync(templates.RecoveryCodeUsed(user.Email!, user.DisplayName, left), cancellationToken);
                return CodeCheck.RecoveryCode;
            }
        }

        await failedPasswords.RecordAsync(user.Id, cancellationToken);
        LogWrongCode(logger, user.Id);
        return CodeCheck.Wrong;
    }

    /// <summary>Runs <paramref name="work"/> in one transaction (inside EF's retry strategy); false rolls it back.</summary>
    private Task<bool> InTransactionAsync(Func<CancellationToken, Task<bool>> work, CancellationToken cancellationToken) =>
        db.Database.CreateExecutionStrategy().ExecuteAsync(async ct =>
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            if (!await work(ct))
            {
                await transaction.RollbackAsync(ct);
                return false;
            }

            await transaction.CommitAsync(ct);
            return true;
        }, cancellationToken);

    private async Task<IReadOnlyList<string>> ReplaceRecoveryCodesAsync(Guid userId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await db.TwoFactorRecoveryCodes.Where(c => c.UserId == userId).ExecuteDeleteAsync(cancellationToken);
        var (codes, entities) = TwoFactorRecoveryCode.NewSet(userId, now);
        db.TwoFactorRecoveryCodes.AddRange(entities);
        return codes;
    }

    private Task<int> UnusedRecoveryCodesAsync(Guid userId, CancellationToken cancellationToken) =>
        db.TwoFactorRecoveryCodes.CountAsync(c => c.UserId == userId && c.UsedAt == null, cancellationToken);

    [LoggerMessage(EventId = 1020, EventName = "TwoFactorEnabled", Level = LogLevel.Information, Message = "User {UserId} turned on two-step verification.")]
    private static partial void LogEnabled(ILogger logger, Guid userId);

    [LoggerMessage(EventId = 1021, EventName = "TwoFactorDisabled", Level = LogLevel.Warning, Message = "User {UserId} turned off two-step verification.")]
    private static partial void LogDisabled(ILogger logger, Guid userId);

    [LoggerMessage(EventId = 1022, EventName = "TwoFactorWrongCode", Level = LogLevel.Warning, Message = "Wrong two-step verification code for user {UserId}.")]
    private static partial void LogWrongCode(ILogger logger, Guid userId);
}

public enum CodeCheck
{
    Wrong,
    Authenticator,
    RecoveryCode,
}
