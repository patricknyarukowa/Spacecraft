using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace Spacecraft.Infrastructure.Configuration;

/// <summary>JWT settings. The signing key comes from user-secrets (dev) or Key Vault (prod), never appsettings.</summary>
public sealed class JwtSettings
{
    public const string Section = "Jwt";

    [Required]
    public string Issuer { get; init; } = string.Empty;

    [Required]
    public string Audience { get; init; } = string.Empty;

    /// <summary>Base64-encoded HMAC-SHA256 key, at least 256 bits.</summary>
    [Required]
    public string SigningKey { get; init; } = string.Empty;

    public byte[] SigningKeyBytes() => Convert.FromBase64String(SigningKey);
}

internal sealed class JwtSettingsValidator : IValidateOptions<JwtSettings>
{
    public const int MinimumKeyBytes = 32;

    public ValidateOptionsResult Validate(string? name, JwtSettings options)
    {
        if (string.IsNullOrWhiteSpace(options.SigningKey))
        {
            return ValidateOptionsResult.Fail("Jwt:SigningKey is missing. Run scripts/dev-up.ps1 (dev) or configure Key Vault (prod).");
        }

        byte[] key;
        try
        {
            key = options.SigningKeyBytes();
        }
        catch (FormatException)
        {
            return ValidateOptionsResult.Fail("Jwt:SigningKey must be base64.");
        }

        return key.Length < MinimumKeyBytes
            ? ValidateOptionsResult.Fail($"Jwt:SigningKey must be at least {MinimumKeyBytes * 8} bits.")
            : ValidateOptionsResult.Success;
    }
}

/// <summary>Token and link lifetimes (PLAN section 4.3).</summary>
public sealed class AuthSettings
{
    public const string Section = "Auth";

    [Range(1, 60)]
    public int AccessTokenMinutes { get; init; } = 10;

    [Range(1, 15)]
    public int PasswordChangeTokenMinutes { get; init; } = 5;

    [Range(1, 30)]
    public int RefreshSlidingDays { get; init; } = 14;

    [Range(1, 90)]
    public int RefreshAbsoluteDays { get; init; } = 30;

    [Range(1, 72)]
    public int EmailConfirmationHours { get; init; } = 24;

    [Range(5, 240)]
    public int PasswordResetMinutes { get; init; } = 60;

    /// <summary>PBKDF2-HMAC-SHA512 iterations; OWASP's current recommendation is 210,000.</summary>
    [Range(1_000, 10_000_000)]
    public int PasswordHashIterations { get; init; } = 210_000;

    public TimeSpan AccessTokenLifetime => TimeSpan.FromMinutes(AccessTokenMinutes);

    public TimeSpan PasswordChangeTokenLifetime => TimeSpan.FromMinutes(PasswordChangeTokenMinutes);

    public TimeSpan RefreshSlidingLifetime => TimeSpan.FromDays(RefreshSlidingDays);

    public TimeSpan RefreshAbsoluteLifetime => TimeSpan.FromDays(RefreshAbsoluteDays);
}

/// <summary>The public web origin: used to build email links and to check the Origin of cookie-authenticated calls.</summary>
public sealed class AppSettings
{
    public const string Section = "App";

    [Required]
    public string PublicBaseUrl { get; init; } = string.Empty;

    /// <summary>Scheme, host and port of <see cref="PublicBaseUrl"/>, for comparison with an Origin header.</summary>
    public string PublicOrigin => new Uri(PublicBaseUrl).GetLeftPart(UriPartial.Authority);
}

internal sealed class AppSettingsValidator : IValidateOptions<AppSettings>
{
    public ValidateOptionsResult Validate(string? name, AppSettings options) =>
        Uri.TryCreate(options.PublicBaseUrl, UriKind.Absolute, out var uri)
        && uri.Scheme is "https" or "http"
        && !options.PublicBaseUrl.EndsWith('/')
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail("App:PublicBaseUrl must be an absolute http(s) URL without a trailing slash.");
}

/// <summary>SMTP delivery (Mailpit in development, ADR-028).</summary>
public sealed class EmailSettings
{
    public const string Section = "Email";

    [Required]
    public string Host { get; init; } = string.Empty;

    [Range(1, 65535)]
    public int Port { get; init; } = 587;

    /// <summary>STARTTLS is required everywhere except the local Mailpit container.</summary>
    public bool RequireTls { get; init; } = true;

    public string? Username { get; init; }

    public string? Password { get; init; }

    [Required]
    [EmailAddress]
    public string FromAddress { get; init; } = string.Empty;

    [Required]
    public string FromName { get; init; } = "Spacecraft";
}

/// <summary>First-admin seeding (CLAUDE.md section 3). Values come from user-secrets or Key Vault only.</summary>
public sealed class SeedAdminSettings
{
    public const string Section = "Seed:Admin";

    public string? Email { get; init; }

    public string? Password { get; init; }

    public string DisplayName { get; init; } = "Administrator";

    public bool IsConfigured => !string.IsNullOrWhiteSpace(Email) && !string.IsNullOrWhiteSpace(Password);
}

/// <summary>Rate limits (PLAN section 6). Anonymous limits partition by IP; authenticated ones by user id.</summary>
public sealed class RateLimitSettings
{
    public const string Section = "RateLimits";

    [Range(1, 100_000)]
    public int LoginPerMinutePerIp { get; init; } = 10;

    [Range(1, 100_000)]
    public int LoginPerMinutePerEmail { get; init; } = 5;

    [Range(1, 100_000)]
    public int RegisterPerHourPerIp { get; init; } = 5;

    /// <summary>Forgot-password and resend-confirmation, per IP.</summary>
    [Range(1, 100_000)]
    public int EmailActionsPerHourPerIp { get; init; } = 10;

    /// <summary>Forgot-password and resend-confirmation, per target email.</summary>
    [Range(1, 100_000)]
    public int EmailActionsPerHourPerEmail { get; init; } = 3;

    /// <summary>Other anonymous auth endpoints: csrf, refresh, logout, confirm, reset.</summary>
    [Range(1, 100_000)]
    public int AnonymousAuthPerMinutePerIp { get; init; } = 60;

    [Range(1, 100_000)]
    public int AccountDeletePerHourPerUser { get; init; } = 3;

    [Range(1, 100_000)]
    public int AuthenticatedPerMinutePerUser { get; init; } = 300;
}
