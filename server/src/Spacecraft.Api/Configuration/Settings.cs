using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace Spacecraft.Api.Configuration;

/// <summary>JWT validation settings. The signing key comes from user-secrets (dev) or Key Vault (prod), never appsettings.</summary>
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

/// <summary>Cross-origin access is only for the Capacitor app (ADR-011). Credentials are never allowed.</summary>
public sealed class CorsSettings
{
    public const string Section = "Cors";

    public string[] AllowedOrigins { get; init; } = [];
}

internal sealed class CorsSettingsValidator : IValidateOptions<CorsSettings>
{
    public ValidateOptionsResult Validate(string? name, CorsSettings options)
    {
        foreach (var origin in options.AllowedOrigins)
        {
            if (origin.Contains('*', StringComparison.Ordinal))
            {
                return ValidateOptionsResult.Fail("Cors:AllowedOrigins must not contain wildcards.");
            }

            if (!Uri.TryCreate(origin, UriKind.Absolute, out var uri) || uri.PathAndQuery != "/" || origin.EndsWith('/'))
            {
                return ValidateOptionsResult.Fail($"Cors:AllowedOrigins entry '{origin}' must be a bare origin (scheme://host[:port]).");
            }
        }

        return ValidateOptionsResult.Success;
    }
}

/// <summary>Production SPA hosting from wwwroot (ADR-011).</summary>
public sealed class SpaSettings
{
    public const string Section = "Spa";

    public bool Enabled { get; init; }

    /// <summary>Folder containing the built Angular app; relative paths resolve against the content root.</summary>
    public string RootPath { get; init; } = "wwwroot";
}

/// <summary>Extra CSP sources (for example the blob storage host in production).</summary>
public sealed class CspSettings
{
    public const string Section = "Csp";

    public string[] ExtraImgSources { get; init; } = [];

    public string[] ExtraConnectSources { get; init; } = [];
}
