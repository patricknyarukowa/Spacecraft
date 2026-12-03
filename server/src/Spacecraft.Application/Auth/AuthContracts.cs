using System.Text.Json.Serialization;
using Spacecraft.Domain.Auth;

namespace Spacecraft.Application.Auth;

// Request and response DTOs for /api/v1/auth and /api/v1/account (PLAN section 6).
// Passwords and tokens are never logged; the API's log redaction also masks these property names.

/// <summary><see cref="PrivacyNoticeVersion"/> is the version of the notice the person ticked as read (ADR-104).</summary>
public sealed record RegisterRequest(string Email, string Password, string DisplayName, int PrivacyNoticeVersion);

public sealed record ConfirmEmailRequest(Guid UserId, string Token);

/// <summary>Body of resend-confirmation and forgot-password.</summary>
public sealed record EmailRequest(string Email);

public sealed record LoginRequest(string Email, string Password, ClientType Client);

/// <summary>Mobile sends its refresh token in the body; web sends nothing (the cookie is the credential).</summary>
public sealed record RefreshRequest(string? RefreshToken);

public sealed record ResetPasswordRequest(string Email, string Token, string NewPassword);

/// <summary><see cref="CurrentPassword"/> is required for a full session and omitted with a password-change token.</summary>
public sealed record ChangePasswordRequest(string? CurrentPassword, string NewPassword, ClientType Client);

public sealed record AccountResponse(
    Guid Id,
    string Email,
    string DisplayName,
    IReadOnlyList<string> Roles,
    int? PhotoConsentVersion,
    int? PrivacyNoticeVersion,
    bool TwoFactorEnabled);

/// <summary>A signed-in session. <see cref="RefreshToken"/> is only present for mobile clients.</summary>
public sealed record AuthSession(string AccessToken, int ExpiresIn, AccountResponse User)
{
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public string? RefreshToken { get; init; }
}

/// <summary>Returned instead of a session when the user must set a new password first.</summary>
public sealed record PasswordChangeChallenge(string ChangeToken, int ExpiresIn);

/// <summary>Returned instead of a session when the password was right and an authenticator code is needed next (ADR-105).</summary>
public sealed record TwoFactorChallenge(string ChallengeToken, int ExpiresIn);

/// <summary>Exactly one of <see cref="Session"/>, <see cref="PasswordChange"/> and <see cref="TwoFactor"/> is set.</summary>
public sealed record LoginResponse(AuthSession? Session, PasswordChangeChallenge? PasswordChange, TwoFactorChallenge? TwoFactor = null);

/// <summary>The second sign-in step: a 6-digit authenticator code or a recovery code, sent with the challenge token.</summary>
public sealed record TwoFactorLoginRequest(string Code, ClientType Client);

/// <summary><see cref="SessionVerified"/> says whether this session passed two-step verification.</summary>
public sealed record TwoFactorStatusResponse(bool Enabled, int RecoveryCodesLeft, bool Required, bool SessionVerified);

/// <summary>The new secret, for the QR code and for typing in by hand. Shown during setup only.</summary>
public sealed record TwoFactorSetupResponse(string SharedKey, string AuthenticatorUri);

public sealed record EnableTwoFactorRequest(string Code, ClientType Client);

/// <summary>The recovery codes are shown once. <see cref="Session"/> replaces the caller's session; others are ended.</summary>
public sealed record TwoFactorEnabledResponse(IReadOnlyList<string> RecoveryCodes, AuthSession Session);

public sealed record DisableTwoFactorRequest(string Password, string Code);

public sealed record TwoFactorCodeRequest(string Code);

public sealed record RecoveryCodesResponse(IReadOnlyList<string> RecoveryCodes);

public sealed record UpdateProfileRequest(string DisplayName);

public sealed record PhotoConsentRequest(int Version);

public sealed record PrivacyNoticeRequest(int Version);

public sealed record DeleteAccountRequest(string Password);

/// <summary>Generic acknowledgement used where the outcome must not reveal whether an account exists.</summary>
public sealed record AcceptedResponse(string Message);

/// <summary>Messages shared by endpoints that must not enumerate accounts.</summary>
public static class AuthMessages
{
    public const string InvalidCredentials = "The email or password is incorrect.";
    public const string RegistrationAccepted =
        "Thanks. If the address can be registered, we have sent an email with the next step.";
    public const string ConfirmationResent = "If the address belongs to an unconfirmed account, we have sent a new link.";
    public const string ResetRequested = "If the address belongs to an account, we have sent a link to reset the password.";
    public const string InvalidLink = "This link is invalid or has expired. Request a new one.";
    public const string SessionEnded = "Your session has ended. Please sign in again.";
}
