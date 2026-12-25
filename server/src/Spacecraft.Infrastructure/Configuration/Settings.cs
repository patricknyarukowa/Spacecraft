using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;
using Spacecraft.Domain.Auth;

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

        if (key.Length < MinimumKeyBytes)
        {
            return ValidateOptionsResult.Fail($"Jwt:SigningKey must be at least {MinimumKeyBytes * 8} bits.");
        }

        return KeyMaterial.LooksRandom(key)
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail("Jwt:SigningKey is not random (too few distinct bytes). Generate it with scripts/dev-up.ps1.");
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

    /// <summary>Android: how long a refresh token lasts without use. Web has its own, much shorter window.</summary>
    [Range(1, 30)]
    public int RefreshSlidingDays { get; init; } = 14;

    /// <summary>
    /// Web: how long a refresh token lasts without use. The web app signs out after 10 minutes without activity and
    /// refreshes on activity once its session is 4 minutes old (idle-session.ts), so refreshes of an active person are at
    /// most 14 minutes apart. The minimum of 15 is that gap plus a minute; any lower would sign active people out.
    /// </summary>
    [Range(15, 60)]
    public int WebRefreshSlidingMinutes { get; init; } = 15;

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

    public TimeSpan RefreshSlidingLifetime(ClientType client) => client == ClientType.Web
        ? TimeSpan.FromMinutes(WebRefreshSlidingMinutes)
        : TimeSpan.FromDays(RefreshSlidingDays);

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

/// <summary>
/// The furniture catalogue shipped with the product (ADR-087): assets/catalogue, copied next to the API at build.
/// Seeding is idempotent (fixed ids) and runs at startup unless disabled.
/// </summary>
public sealed class SeedCatalogueSettings
{
    public const string Section = "Seed:Catalogue";

    public bool Enabled { get; init; } = true;

    /// <summary>Folder holding manifest.json, relative to the API's base directory unless absolute.</summary>
    [Required]
    public string Path { get; init; } = "SeedData/catalogue";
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

    /// <summary>File uploads (catalogue now, photos in Phase 4), per user.</summary>
    [Range(1, 100_000)]
    public int UploadsPerMinutePerUser { get; init; } = 60;

    /// <summary>Admin actions that email users or set passwords, per admin.</summary>
    [Range(1, 100_000)]
    public int AdminPasswordActionsPerHourPerAdmin { get; init; } = 30;

    /// <summary>Find rooms on a floor plan, per user (PLAN 22.2): each run reads a whole plan image.</summary>
    [Range(1, 100_000)]
    public int FindRoomsPerHourPerUser { get; init; } = 20;

    /// <summary>Anonymous /media reads, per IP (a planner session loads many thumbnails and models).</summary>
    [Range(1, 100_000)]
    public int MediaPerMinutePerIp { get; init; } = 1200;
}

public enum StorageProvider
{
    Local = 1,
    Azure = 2,
}

/// <summary>Blob storage (PLAN section 4.6). The media signing key comes from user-secrets (dev) or Key Vault (prod).</summary>
public sealed class StorageSettings
{
    public const string Section = "Storage";

    public StorageProvider Provider { get; init; } = StorageProvider.Local;

    /// <summary>Local provider: a folder outside the web root, relative to the API's content root unless absolute.</summary>
    public string LocalRoot { get; init; } = "../../../.data/storage";

    /// <summary>Local provider: base64 HMAC key (256 bits or more) for signed /media URLs.</summary>
    public string? MediaSigningKey { get; init; }

    /// <summary>Lifetime of private read URLs (ADR-019).</summary>
    [Range(1, 60)]
    public int ReadUrlMinutes { get; init; } = 5;

    /// <summary>Azure provider: the account endpoint, used with managed identity (prod).</summary>
    public string? AzureServiceUri { get; init; }

    /// <summary>Azure provider: a connection string, for Azurite in development and tests only.</summary>
    public string? AzureConnectionString { get; init; }

    public string UserContentContainer { get; init; } = "user-content";

    public string CatalogueContainer { get; init; } = "catalogue";

    /// <summary>How often the deletion outbox is drained; 0 disables the worker (tests drive it directly).</summary>
    [Range(0, 3600)]
    public int DeletionWorkerIntervalSeconds { get; init; } = 30;

    public TimeSpan ReadUrlLifetime => TimeSpan.FromMinutes(ReadUrlMinutes);

    public byte[] MediaSigningKeyBytes() => Convert.FromBase64String(MediaSigningKey ?? string.Empty);
}

internal sealed class StorageSettingsValidator : IValidateOptions<StorageSettings>
{
    public const int MinimumKeyBytes = 32;

    public ValidateOptionsResult Validate(string? name, StorageSettings options)
    {
        if (options.Provider == StorageProvider.Azure)
        {
            return string.IsNullOrWhiteSpace(options.AzureServiceUri) && string.IsNullOrWhiteSpace(options.AzureConnectionString)
                ? ValidateOptionsResult.Fail("Storage:AzureServiceUri (or a connection string for Azurite) is required for the Azure provider.")
                : ValidateOptionsResult.Success;
        }

        if (options.Provider != StorageProvider.Local)
        {
            return ValidateOptionsResult.Fail("Storage:Provider must be Local or Azure.");
        }

        if (string.IsNullOrWhiteSpace(options.MediaSigningKey))
        {
            return ValidateOptionsResult.Fail("Storage:MediaSigningKey is missing. Run scripts/dev-up.ps1 (dev) or configure Key Vault (prod).");
        }

        try
        {
            var key = options.MediaSigningKeyBytes();
            if (key.Length < MinimumKeyBytes)
            {
                return ValidateOptionsResult.Fail($"Storage:MediaSigningKey must be at least {MinimumKeyBytes * 8} bits.");
            }

            return KeyMaterial.LooksRandom(key)
                ? ValidateOptionsResult.Success
                : ValidateOptionsResult.Fail("Storage:MediaSigningKey is not random (too few distinct bytes). Generate it with scripts/dev-up.ps1.");
        }
        catch (FormatException)
        {
            return ValidateOptionsResult.Fail("Storage:MediaSigningKey must be base64.");
        }
    }
}

/// <summary>Two-step verification (ADR-105). The encryption key comes from user-secrets (dev) or Key Vault (prod).</summary>
public sealed class TwoFactorSettings
{
    public const string Section = "TwoFactor";

    /// <summary>Base64 AES-256 key that encrypts authenticator secrets at rest.</summary>
    [Required]
    public string EncryptionKey { get; init; } = string.Empty;

    /// <summary>When true, admins must have two-step verification on (and have used it this session) to use the admin console.</summary>
    public bool RequiredForAdmins { get; init; }

    /// <summary>The name authenticator apps show next to the code.</summary>
    [Required]
    [StringLength(40)]
    public string Issuer { get; init; } = "Spacecraft";

    [Range(1, 15)]
    public int ChallengeMinutes { get; init; } = 5;

    [Range(5, 60)]
    public int SetupMinutes { get; init; } = 15;

    public byte[] EncryptionKeyBytes() => Convert.FromBase64String(EncryptionKey);
}

internal sealed class TwoFactorSettingsValidator : IValidateOptions<TwoFactorSettings>
{
    public ValidateOptionsResult Validate(string? name, TwoFactorSettings options)
    {
        if (string.IsNullOrWhiteSpace(options.EncryptionKey))
        {
            return ValidateOptionsResult.Fail("TwoFactor:EncryptionKey is missing. Run scripts/dev-up.ps1 (dev) or configure Key Vault (prod).");
        }

        byte[] key;
        try
        {
            key = options.EncryptionKeyBytes();
        }
        catch (FormatException)
        {
            return ValidateOptionsResult.Fail("TwoFactor:EncryptionKey must be base64.");
        }

        if (key.Length != 32)
        {
            return ValidateOptionsResult.Fail("TwoFactor:EncryptionKey must be exactly 256 bits (32 bytes).");
        }

        return KeyMaterial.LooksRandom(key)
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail("TwoFactor:EncryptionKey is not random. Generate it with scripts/dev-up.ps1.");
    }
}

internal static class KeyMaterial
{
    /// <summary>
    /// Catches obviously broken keys (all zeros, a repeated byte, a short pattern), which pass a length check.
    /// 32 random bytes have about 30 distinct values; a bad generator or a typo gives a handful.
    /// </summary>
    public static bool LooksRandom(byte[] key) => key.Distinct().Count() >= Math.Min(16, key.Length / 2);
}
