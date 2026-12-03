using System.Collections.Concurrent;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Email;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>A new or refreshed session, including the plaintext refresh token the API hands to the client once.</summary>
public sealed record IssuedSession(AuthSession Session, IssuedRefreshToken RefreshToken, ClientType Client);

/// <summary>Exactly one of the three is set.</summary>
public sealed record LoginOutcome(IssuedSession? Session, PasswordChangeChallenge? PasswordChange, TwoFactorChallenge? TwoFactor = null);

/// <summary>
/// Authentication use cases (PLAN section 4.3). They live in Infrastructure because they are built on
/// ASP.NET Core Identity's UserManager; contracts, validation and pure rules live in Application and Domain.
/// Every failure that could reveal whether an account exists returns the same response.
/// </summary>
public sealed partial class AuthService(
    UserManager<AppUser> users,
    AppDbContext db,
    JwtTokenService jwt,
    RefreshTokenService refreshTokens,
    SessionIssuer sessionIssuer,
    TwoFactorService twoFactor,
    UserSessionCache sessions,
    IEmailSender email,
    EmailTemplates templates,
    EmailRateLimiter emailLimiter,
    AuditWriter audit,
    FailedPasswordCounter failedPasswords,
    TimeProvider time,
    IOptions<AuthSettings> settings,
    IOptions<TwoFactorSettings> twoFactorSettings,
    ILogger<AuthService> logger)
{
    private static readonly ConcurrentDictionary<int, string> DummyHashes = new();

    private readonly AuthSettings _settings = settings.Value;

    private static AppError InvalidCredentials => AppError.Unauthorized("invalid_credentials", AuthMessages.InvalidCredentials);

    private static AppError SessionEnded => AppError.Unauthorized("session_ended", AuthMessages.SessionEnded);

    private static AppError InvalidLink => new(ErrorKind.Validation, "invalid_link", AuthMessages.InvalidLink);

    public async Task<Result<LoginOutcome>> LoginAsync(LoginRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!emailLimiter.TryAcquire(EmailLimit.Login, request.Email))
        {
            return AppError.TooManyRequests();
        }

        var user = await users.FindByEmailAsync(request.Email);
        if (user is null)
        {
            // Spend the same hashing time as a real check so response time does not reveal unknown emails.
            users.PasswordHasher.VerifyHashedPassword(new AppUser(), DummyHash(), request.Password);
            LogLoginFailed(logger, EmailMasker.Mask(request.Email), "unknown_email");
            return InvalidCredentials;
        }

        if (await users.IsLockedOutAsync(user))
        {
            LogLoginFailed(logger, EmailMasker.Mask(request.Email), "locked_out");
            return InvalidCredentials;
        }

        if (!await users.CheckPasswordAsync(user, request.Password))
        {
            await failedPasswords.RecordAsync(user.Id, cancellationToken);
            LogLoginFailed(logger, EmailMasker.Mask(request.Email), "wrong_password");
            return InvalidCredentials;
        }

        // The password is proven from here on, so these specific answers no longer enumerate accounts.
        if (!user.EmailConfirmed)
        {
            return AppError.Forbidden("email_not_confirmed", "Confirm your email address first. We can send you a new link.");
        }

        if (user.Status != UserStatus.Active)
        {
            return AppError.Forbidden("account_deactivated", "This account has been deactivated.");
        }

        if (user.TotpEnabledAt is not null)
        {
            // Half-way: the failure count is not reset, so wrong passwords and wrong codes add up to one lockout (ADR-105).
            var (challenge, challengeExpiresIn) = jwt.CreateTwoFactorChallengeToken(
                user, TimeSpan.FromMinutes(twoFactorSettings.Value.ChallengeMinutes));
            return new LoginOutcome(null, null, new TwoFactorChallenge(challenge, challengeExpiresIn));
        }

        return await CompleteSignInAsync(user, request.Client, multiFactor: false, context, cancellationToken);
    }

    /// <summary>The second sign-in step: the challenge token proved the password; this checks the code.</summary>
    public async Task<Result<LoginOutcome>> CompleteTwoFactorAsync(
        Guid userId, TwoFactorLoginRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is not { Status: UserStatus.Active, EmailConfirmed: true } || user.TotpEnabledAt is null)
        {
            return SessionEnded;
        }

        if (await users.IsLockedOutAsync(user))
        {
            LogLoginFailed(logger, EmailMasker.Mask(user.Email!), "locked_out");
            return AppError.TooManyRequests();
        }

        if (await twoFactor.VerifyAsync(user, request.Code, context, cancellationToken) == CodeCheck.Wrong)
        {
            LogLoginFailed(logger, EmailMasker.Mask(user.Email!), "wrong_code");
            return AppError.Validation("code", "That code didn't work. Check the time on your phone and try again.");
        }

        return await CompleteSignInAsync(user, request.Client, multiFactor: true, context, cancellationToken);
    }

    private async Task<Result<LoginOutcome>> CompleteSignInAsync(
        AppUser user, ClientType client, bool multiFactor, RequestContext context, CancellationToken cancellationToken)
    {
        // One atomic statement rather than UserManager.UpdateAsync: overlapping sign-ins to the same account
        // otherwise race on Identity's concurrency stamp, and the losing request's still-dirty user entity
        // failed the refresh-token insert below with a 500.
        await db.Users
            .Where(u => u.Id == user.Id)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.LastLoginAt, time.GetUtcNow())
                .SetProperty(u => u.ConsecutiveLockouts, 0)
                .SetProperty(u => u.AccessFailedCount, 0), cancellationToken);
        LogLoginSucceeded(logger, user.Id, client);

        if (user.MustChangePassword)
        {
            var (changeToken, expiresIn) = jwt.CreatePasswordChangeToken(user, multiFactor);
            return new LoginOutcome(null, new PasswordChangeChallenge(changeToken, expiresIn));
        }

        return new LoginOutcome(await sessionIssuer.IssueAsync(user, client, context, multiFactor, cancellationToken), null);
    }

    public async Task<Result<IssuedSession>> RefreshAsync(
        string? presentedToken,
        ClientType expectedClient,
        RequestContext context,
        CancellationToken cancellationToken)
    {
        var (outcome, current, next) = await refreshTokens.RotateAsync(
            presentedToken, expectedClient, context, IsEligibleForSessionAsync, cancellationToken);

        if (outcome == RefreshOutcome.ReuseDetected && current is not null)
        {
            // A stolen token may also have yielded an access token: rotate the stamp so those die too.
            var victim = await users.FindByIdAsync(current.UserId.ToString());
            if (victim is not null)
            {
                await users.UpdateSecurityStampAsync(victim);
                sessions.Invalidate(victim.Id);
            }

            return SessionEnded;
        }

        if (outcome != RefreshOutcome.Rotated || current is null || next is null)
        {
            return SessionEnded;
        }

        var user = await users.FindByIdAsync(current.UserId.ToString());
        if (user is null)
        {
            return SessionEnded;
        }

        var roles = await users.GetRolesAsync(user);
        var (accessToken, expiresIn) = jwt.CreateAccessToken(user, roles, next.FamilyId, current.MultiFactor);
        return new IssuedSession(new AuthSession(accessToken, expiresIn, ToAccount(user, roles)), next, current.ClientType);
    }

    public Task LogoutAsync(string? presentedToken, CancellationToken cancellationToken) =>
        refreshTokens.RevokeFamilyOfAsync(presentedToken, RefreshTokenRevocationReason.Logout, cancellationToken);

    public async Task<Result> RegisterAsync(RegisterRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var emailAddress = request.Email.Trim();
        var displayName = DisplayNames.Normalise(request.DisplayName);

        var existing = await users.FindByEmailAsync(emailAddress);
        if (existing is not null)
        {
            // Same validation as a new account, so the response does not depend on whether the email exists.
            var check = await ValidatePasswordAsync(new AppUser { Email = emailAddress, DisplayName = displayName }, request.Password);
            if (check is not null)
            {
                return check;
            }

            await SendAsync(existing.EmailConfirmed
                ? templates.AlreadyRegistered(existing.Email!, existing.DisplayName)
                : await ConfirmationEmailAsync(existing), cancellationToken);
            return Result.Success();
        }

        var now = time.GetUtcNow();
        var user = new AppUser
        {
            UserName = emailAddress,
            Email = emailAddress,
            DisplayName = displayName,
            CreatedAt = now,
            // The validator only accepts the current version, so this records what the person ticked as read (ADR-104).
            PrivacyNoticeVersion = request.PrivacyNoticeVersion,
            PrivacyNoticeAcceptedAt = now,
        };

        IdentityResult created;
        try
        {
            created = await users.CreateAsync(user, request.Password);
        }
        catch (DbUpdateException)
        {
            // Lost a race with a concurrent registration of the same email (unique index).
            return Result.Success();
        }

        if (!created.Succeeded)
        {
            if (created.Errors.Any(e => e.Code is "DuplicateUserName" or "DuplicateEmail"))
            {
                return Result.Success();
            }

            var field = created.Errors.Any(e => e.Code.StartsWith("Password", StringComparison.Ordinal)) ? "password" : "email";
            return ToValidation(field, created);
        }

        await users.AddToRoleAsync(user, RoleNames.User);
        await SendAsync(await ConfirmationEmailAsync(user), cancellationToken);
        LogRegistered(logger, user.Id);
        return Result.Success();
    }

    public async Task<Result> ConfirmEmailAsync(ConfirmEmailRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var user = await users.FindByIdAsync(request.UserId.ToString());
        if (user is null)
        {
            return InvalidLink;
        }

        var result = await users.ConfirmEmailAsync(user, request.Token);
        return result.Succeeded || user.EmailConfirmed ? Result.Success() : InvalidLink;
    }

    public async Task<Result> ResendConfirmationAsync(EmailRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!emailLimiter.TryAcquire(EmailLimit.EmailAction, request.Email))
        {
            return AppError.TooManyRequests();
        }

        var user = await users.FindByEmailAsync(request.Email);
        if (user is { EmailConfirmed: false, Status: UserStatus.Active })
        {
            await SendAsync(await ConfirmationEmailAsync(user), cancellationToken);
        }

        return Result.Success();
    }

    public async Task<Result> ForgotPasswordAsync(EmailRequest request, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        if (!emailLimiter.TryAcquire(EmailLimit.EmailAction, request.Email))
        {
            return AppError.TooManyRequests();
        }

        var user = await users.FindByEmailAsync(request.Email);
        if (user is { Status: UserStatus.Active })
        {
            var token = await users.GeneratePasswordResetTokenAsync(user);
            await SendAsync(templates.ResetPassword(user.Email!, user.DisplayName, user.Email!, token, _settings.PasswordResetMinutes), cancellationToken);
        }

        return Result.Success();
    }

    public async Task<Result> ResetPasswordAsync(ResetPasswordRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var user = await users.FindByEmailAsync(request.Email);
        if (user is not { Status: UserStatus.Active })
        {
            return InvalidLink;
        }

        // Identity verifies the token before the password, and rotates the security stamp on success,
        // which makes the link single-use.
        var result = await users.ResetPasswordAsync(user, request.Token, request.NewPassword);
        if (!result.Succeeded)
        {
            return result.Errors.Any(e => e.Code == "InvalidToken") ? InvalidLink : ToValidation("newPassword", result);
        }

        // Receiving the email proves ownership of the address, so a reset also confirms it.
        user.EmailConfirmed = true;
        user.MustChangePassword = false;
        user.ConsecutiveLockouts = 0;
        user.AccessFailedCount = 0;
        user.LockoutEnd = null;
        await users.UpdateAsync(user);

        await EndAllSessionsAsync(user, RefreshTokenRevocationReason.PasswordChanged, AuditActions.PasswordReset, context, cancellationToken);
        await SendAsync(templates.PasswordChanged(user.Email!, user.DisplayName), cancellationToken);
        return Result.Success();
    }

    /// <summary>
    /// Changes the password with the current one, or with a forced-change token. The caller gets a fresh session that keeps
    /// whether its sign-in passed two-step verification (the session's or the change token's <c>amr</c> claim).
    /// </summary>
    public async Task<Result<IssuedSession>> ChangePasswordAsync(
        Guid userId,
        bool viaPasswordChangeToken,
        bool multiFactor,
        ChangePasswordRequest request,
        RequestContext context,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        var user = await users.FindByIdAsync(userId.ToString());
        if (user is not { Status: UserStatus.Active })
        {
            return SessionEnded;
        }

        IdentityResult result;
        if (viaPasswordChangeToken)
        {
            if (!user.MustChangePassword)
            {
                return SessionEnded;
            }

            if (users.PasswordHasher.VerifyHashedPassword(user, user.PasswordHash!, request.NewPassword) != PasswordVerificationResult.Failed)
            {
                return AppError.Validation("newPassword", "Choose a password that is different from your temporary one.");
            }

            // The change token already proves the temporary password; a reset token applies the new one atomically.
            var resetToken = await users.GeneratePasswordResetTokenAsync(user);
            result = await users.ResetPasswordAsync(user, resetToken, request.NewPassword);
        }
        else
        {
            if (string.IsNullOrEmpty(request.CurrentPassword))
            {
                return AppError.Validation("currentPassword", "Enter your current password.");
            }

            if (await users.IsLockedOutAsync(user))
            {
                return AppError.TooManyRequests();
            }

            result = await users.ChangePasswordAsync(user, request.CurrentPassword, request.NewPassword);
            if (result.Errors.Any(e => e.Code == "PasswordMismatch"))
            {
                await failedPasswords.RecordAsync(user.Id, cancellationToken);
                return AppError.Validation("currentPassword", "The current password is incorrect.");
            }
        }

        if (!result.Succeeded)
        {
            return ToValidation("newPassword", result);
        }

        user.MustChangePassword = false;
        await users.UpdateAsync(user);
        await EndAllSessionsAsync(user, RefreshTokenRevocationReason.PasswordChanged, AuditActions.PasswordChanged, context, cancellationToken);
        await SendAsync(templates.PasswordChanged(user.Email!, user.DisplayName), cancellationToken);

        // The caller keeps a fresh session; every other session is gone.
        return await sessionIssuer.IssueAsync(user, request.Client, context, multiFactor, cancellationToken);
    }

    internal static AccountResponse ToAccount(AppUser user, IEnumerable<string> roles) =>
        new(user.Id, user.Email!, user.DisplayName, roles.Order(StringComparer.Ordinal).ToList(), user.PhotoConsentVersion, user.PrivacyNoticeVersion,
            user.TotpEnabledAt is not null);

    internal static AppError ToValidation(string field, IdentityResult result) =>
        AppError.Validation(new Dictionary<string, string[]>
        {
            [field] = result.Errors.Select(e => e.Description).Distinct().ToArray(),
        });

    /// <summary>Revokes every refresh family, rotates the security stamp (killing access tokens) and audits.</summary>
    private async Task EndAllSessionsAsync(
        AppUser user,
        RefreshTokenRevocationReason reason,
        string auditAction,
        RequestContext context,
        CancellationToken cancellationToken)
    {
        await refreshTokens.RevokeAllForUserAsync(user.Id, reason, cancellationToken);
        await users.UpdateSecurityStampAsync(user);
        sessions.Invalidate(user.Id);
        audit.Add(user.Id, auditAction, "User", user.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
        await db.SaveChangesAsync(cancellationToken);
    }

    private async Task<bool> IsEligibleForSessionAsync(Guid userId, CancellationToken cancellationToken) =>
        await db.Users.AsNoTracking()
            .AnyAsync(u => u.Id == userId && u.Status == UserStatus.Active && u.EmailConfirmed && !u.MustChangePassword, cancellationToken);

    private async Task<AppError?> ValidatePasswordAsync(AppUser candidate, string password)
    {
        var errors = new List<IdentityError>();
        foreach (var validator in users.PasswordValidators)
        {
            var result = await validator.ValidateAsync(users, candidate, password);
            errors.AddRange(result.Errors);
        }

        return errors.Count == 0 ? null : ToValidation("password", IdentityResult.Failed([.. errors]));
    }

    private async Task<EmailMessage> ConfirmationEmailAsync(AppUser user)
    {
        var token = await users.GenerateEmailConfirmationTokenAsync(user);
        return templates.ConfirmEmail(user.Email!, user.DisplayName, user.Id, token, _settings.EmailConfirmationHours);
    }

    private Task SendAsync(EmailMessage message, CancellationToken cancellationToken) => email.SendAsync(message, cancellationToken);

    private string DummyHash() =>
        DummyHashes.GetOrAdd(_settings.PasswordHashIterations, _ => users.PasswordHasher.HashPassword(new AppUser(), Guid.NewGuid().ToString("N")));

    [LoggerMessage(EventId = 1001, EventName = "AuthLoginSucceeded", Level = LogLevel.Information, Message = "User {UserId} signed in ({Client}).")]
    private static partial void LogLoginSucceeded(ILogger logger, Guid userId, ClientType client);

    [LoggerMessage(EventId = 1002, EventName = "AuthLoginFailed", Level = LogLevel.Warning, Message = "Sign-in failed for {Email}: {Reason}.")]
    private static partial void LogLoginFailed(ILogger logger, string email, string reason);

    [LoggerMessage(EventId = 1004, EventName = "AuthRegistered", Level = LogLevel.Information, Message = "User {UserId} registered.")]
    private static partial void LogRegistered(ILogger logger, Guid userId);
}
