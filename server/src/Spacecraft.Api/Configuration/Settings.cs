using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Api.Configuration;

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

/// <summary>
/// The extra sources go verbatim into the Content-Security-Policy header, so each must be a bare https origin: no
/// wildcards, keywords, paths or separators that could widen or break the policy. With Azure storage the account
/// origin must be in both lists, or every photo, render and model would be blocked in the browser.
/// </summary>
internal sealed class CspSettingsValidator(IOptions<StorageSettings> storage) : IValidateOptions<CspSettings>
{
    public ValidateOptionsResult Validate(string? name, CspSettings options)
    {
        foreach (var (key, sources) in new[] { ("ExtraImgSources", options.ExtraImgSources), ("ExtraConnectSources", options.ExtraConnectSources) })
        {
            foreach (var source in sources)
            {
                if (!IsBareHttpsOrigin(source))
                {
                    return ValidateOptionsResult.Fail($"Csp:{key} entry '{source}' must be a bare https origin (https://host[:port]).");
                }
            }
        }

        var azure = storage.Value;
        if (azure.Provider == StorageProvider.Azure && Uri.TryCreate(azure.AzureServiceUri, UriKind.Absolute, out var account))
        {
            var origin = account.GetLeftPart(UriPartial.Authority);
            if (!options.ExtraImgSources.Contains(origin, StringComparer.OrdinalIgnoreCase)
                || !options.ExtraConnectSources.Contains(origin, StringComparer.OrdinalIgnoreCase))
            {
                return ValidateOptionsResult.Fail($"Csp:ExtraImgSources and Csp:ExtraConnectSources must both include the storage origin {origin}.");
            }
        }

        return ValidateOptionsResult.Success;
    }

    private static bool IsBareHttpsOrigin(string source) =>
        Uri.TryCreate(source, UriKind.Absolute, out var uri)
        && uri.Scheme == Uri.UriSchemeHttps
        && string.IsNullOrEmpty(uri.UserInfo)
        && source.Equals(uri.GetLeftPart(UriPartial.Authority), StringComparison.OrdinalIgnoreCase);
}
