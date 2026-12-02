using System.Security.Cryptography;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Configuration;

namespace Spacecraft.Api.Security;

/// <summary>
/// Adds security headers to every response (PLAN §4.8). HTML documents get the application CSP with a
/// per-request nonce (Angular's <c>ngCspNonce</c> placeholder is replaced with the same value); every other
/// response gets a locked-down <c>default-src 'none'</c> policy.
/// </summary>
public sealed class SecurityHeadersMiddleware(RequestDelegate next, IHostEnvironment environment, IOptions<CspSettings> cspOptions)
{
    public const string NonceItemKey = "sc.csp-nonce";

    private const string ApiPolicy = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

    private readonly string _imgExtra = Join(cspOptions.Value.ExtraImgSources);
    private readonly string _connectExtra = Join(cspOptions.Value.ExtraConnectSources);

    public Task InvokeAsync(HttpContext context)
    {
        var nonce = CreateNonce();
        context.Items[NonceItemKey] = nonce;

        context.Response.OnStarting(() =>
        {
            var headers = context.Response.Headers;
            headers.XContentTypeOptions = "nosniff";
            headers.XFrameOptions = "DENY";
            headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
            headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()";
            headers["Cross-Origin-Opener-Policy"] = "same-origin";
            if (!headers.ContainsKey("Cross-Origin-Resource-Policy"))
            {
                // /media opts in to cross-origin so the mobile WebView can embed images and models.
                headers["Cross-Origin-Resource-Policy"] = "same-origin";
            }

            if (!headers.ContainsKey("Content-Security-Policy"))
            {
                var isHtml = context.Response.ContentType?.StartsWith("text/html", StringComparison.OrdinalIgnoreCase) == true;
                if (!isHtml)
                {
                    headers.ContentSecurityPolicy = ApiPolicy;
                }
                else if (!IsDevToolingPath(context))
                {
                    headers.ContentSecurityPolicy = BuildDocumentPolicy(nonce);
                }
            }

            return Task.CompletedTask;
        });

        return next(context);
    }

    /// <summary>
    /// Application document policy. 'self' scripts only (all bundled, no CDN); 'wasm-unsafe-eval' is required by
    /// the self-hosted Draco/Basis decoders used by Three.js; blob: workers/images for texture decoding and exports.
    /// </summary>
    internal string BuildDocumentPolicy(string nonce) =>
        "default-src 'self'; " +
        $"script-src 'self' 'nonce-{nonce}' 'wasm-unsafe-eval'; " +
        $"style-src 'self' 'nonce-{nonce}'; " +
        $"img-src 'self' data: blob:{_imgExtra}; " +
        $"connect-src 'self' blob:{_connectExtra}; " +
        "worker-src 'self' blob:; " +
        "font-src 'self'; " +
        // base-uri 'self': the Angular app declares <base href="/">.
        "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; " +
        "upgrade-insecure-requests";

    /// <summary>Scalar API reference (Development only) uses inline bootstrap script; it is never mapped in other environments.</summary>
    private bool IsDevToolingPath(HttpContext context) =>
        environment.IsDevelopment() && context.Request.Path.StartsWithSegments("/scalar", StringComparison.OrdinalIgnoreCase);

    private static string CreateNonce() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));

    private static string Join(string[] sources) => sources.Length == 0 ? string.Empty : " " + string.Join(' ', sources);
}
