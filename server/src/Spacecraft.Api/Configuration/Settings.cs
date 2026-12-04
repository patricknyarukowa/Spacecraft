using Microsoft.AspNetCore.HttpOverrides;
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

/// <summary>
/// Which senders may set the client address and scheme through <c>X-Forwarded-For</c>/<c>-Proto</c>. Per-IP rate
/// limits and the audit log depend on it: an untrusted header would let a client pick a new address for every request.
/// With nothing configured, the headers are ignored.
/// </summary>
public sealed class ForwardedHeadersSettings
{
    public const string Section = "ForwardedHeaders";

    /// <summary>Reverse proxies by IP address.</summary>
    public string[] KnownProxies { get; init; } = [];

    /// <summary>Reverse proxy ranges in CIDR notation, for example 10.0.0.0/24.</summary>
    public string[] KnownNetworks { get; init; } = [];

    /// <summary>
    /// For platforms whose front end is the only way in and appends the client's address, such as Azure App Service:
    /// any sender is trusted, and only the last (front end-appended) address is used. Never with a directly reachable app.
    /// </summary>
    public bool TrustAllProxies { get; init; }

    public bool Enabled => TrustAllProxies || KnownProxies.Length > 0 || KnownNetworks.Length > 0;

    public void Apply(ForwardedHeadersOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        // Empty lists would mean "trust everyone" to the middleware, so an unconfigured app forwards nothing.
        options.ForwardedHeaders = Enabled ? ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto : ForwardedHeaders.None;
        options.ForwardLimit = 1;
        foreach (var proxy in KnownProxies)
        {
            options.KnownProxies.Add(System.Net.IPAddress.Parse(proxy));
        }

        foreach (var network in KnownNetworks)
        {
            options.KnownIPNetworks.Add(System.Net.IPNetwork.Parse(network));
        }
    }
}

internal sealed class ForwardedHeadersSettingsValidator : IValidateOptions<ForwardedHeadersSettings>
{
    public ValidateOptionsResult Validate(string? name, ForwardedHeadersSettings options)
    {
        if (options.TrustAllProxies && (options.KnownProxies.Length > 0 || options.KnownNetworks.Length > 0))
        {
            return ValidateOptionsResult.Fail("ForwardedHeaders:TrustAllProxies can't be combined with KnownProxies or KnownNetworks.");
        }

        var badProxy = options.KnownProxies.FirstOrDefault(p => !System.Net.IPAddress.TryParse(p, out _));
        if (badProxy is not null)
        {
            return ValidateOptionsResult.Fail($"ForwardedHeaders:KnownProxies entry '{badProxy}' is not an IP address.");
        }

        var badNetwork = options.KnownNetworks.FirstOrDefault(n => !System.Net.IPNetwork.TryParse(n, out _));
        return badNetwork is null
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail($"ForwardedHeaders:KnownNetworks entry '{badNetwork}' is not a CIDR range.");
    }
}
