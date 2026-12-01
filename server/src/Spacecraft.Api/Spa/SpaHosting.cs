using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Configuration;
using Spacecraft.Api.Security;

namespace Spacecraft.Api.Spa;

/// <summary>
/// Serves the built Angular app from the same origin as the API in production (ADR-011).
/// Hashed bundles are cached immutably; <c>index.html</c> is never served as a static file: it is rendered
/// per request so the CSP nonce placeholder can be replaced with the request's nonce.
/// </summary>
public static partial class SpaHosting
{
    public const string NoncePlaceholder = "__CSP_NONCE__";

    /// <summary>Path prefixes owned by the server; the SPA fallback never answers for them.</summary>
    private static readonly string[] ReservedPrefixes = ["/api", "/health", "/media", "/openapi", "/scalar"];

    public static WebApplication UseSpaStaticFiles(this WebApplication app)
    {
        var settings = app.Services.GetRequiredService<IOptions<SpaSettings>>().Value;
        if (!settings.Enabled)
        {
            return app;
        }

        var fileProvider = new PhysicalFileProvider(ResolveRoot(app.Environment, settings));

        app.UseWhen(
            ctx => !ctx.Request.Path.Equals("/index.html", StringComparison.OrdinalIgnoreCase),
            branch => branch.UseStaticFiles(new StaticFileOptions
            {
                FileProvider = fileProvider,
                OnPrepareResponse = ctx =>
                {
                    ctx.Context.Response.Headers.CacheControl = HashedAsset().IsMatch(ctx.File.Name)
                        ? "public, max-age=31536000, immutable"
                        : "no-cache";
                },
            }));

        return app;
    }

    public static WebApplication MapSpaFallback(this WebApplication app)
    {
        var settings = app.Services.GetRequiredService<IOptions<SpaSettings>>().Value;
        if (!settings.Enabled)
        {
            return app;
        }

        var indexPath = Path.Combine(ResolveRoot(app.Environment, settings), "index.html");
        var template = new Lazy<string>(() => File.ReadAllText(indexPath));

        app.MapFallback("{*path:nonfile}", async (HttpContext context) =>
        {
            if (IsReserved(context.Request.Path))
            {
                // Unknown server routes: anonymous callers get the same 401 an existing protected route would
                // give (no route enumeration); authenticated callers get 404.
                if (context.User.Identity?.IsAuthenticated != true)
                {
                    await context.ChallengeAsync();
                    return;
                }

                context.Response.StatusCode = StatusCodes.Status404NotFound;
                return;
            }

            if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method))
            {
                context.Response.StatusCode = StatusCodes.Status405MethodNotAllowed;
                return;
            }

            var nonce = (string)context.Items[SecurityHeadersMiddleware.NonceItemKey]!;
            context.Response.ContentType = "text/html; charset=utf-8";
            context.Response.Headers.CacheControl = "no-store";
            await context.Response.WriteAsync(template.Value.Replace(NoncePlaceholder, nonce, StringComparison.Ordinal));
        })
        .AllowAnonymous()
        .ExcludeFromDescription();

        return app;
    }

    internal static bool IsReserved(PathString path) =>
        ReservedPrefixes.Any(prefix => path.StartsWithSegments(prefix, StringComparison.OrdinalIgnoreCase));

    private static string ResolveRoot(IWebHostEnvironment environment, SpaSettings settings) =>
        Path.GetFullPath(Path.IsPathRooted(settings.RootPath)
            ? settings.RootPath
            : Path.Combine(environment.ContentRootPath, settings.RootPath));

    /// <summary>Angular output hashing: <c>main-ABCD1234.js</c>, <c>styles-ABCD1234.css</c>, <c>media/x-ABCD1234.woff2</c>.</summary>
    [GeneratedRegex(@"-[A-Z0-9]{8}\.[a-z0-9]+$", RegexOptions.CultureInvariant)]
    private static partial Regex HashedAsset();
}
