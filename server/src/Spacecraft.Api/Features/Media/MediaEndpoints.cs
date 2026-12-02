using Microsoft.Net.Http.Headers;
using Spacecraft.Api.Security;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Api.Features.Media;

/// <summary>
/// <c>GET /media/{key}</c> (ADR-019, ADR-063). Anonymous at the HTTP level so plain <c>&lt;img&gt;</c> tags work, but:
/// public catalogue and template assets (content-hashed keys) are served as immutable; everything else needs a valid,
/// unexpired HMAC signature (local storage only, Azure uses SAS URLs instead). Keys are validated before any storage call.
/// </summary>
public static class MediaEndpoints
{
    public const string PathPrefix = "/media";

    public static IEndpointRouteBuilder MapMediaEndpoints(this IEndpointRouteBuilder app)
    {
        ArgumentNullException.ThrowIfNull(app);
        app.MapGet(PathPrefix + "/{**key}", Get)
            .AllowAnonymous()
            .RequireRateLimiting(RateLimitPolicies.Media)
            .ExcludeFromDescription();
        return app;
    }

    private static async Task<IResult> Get(string key, string? exp, string? sig, HttpContext http, IFileStorage storage, MediaUrlSigner signer, CancellationToken ct)
    {
        if (!StorageKeys.IsValid(key))
        {
            return TypedResults.NotFound();
        }

        var isPublic = StorageKeys.IsPublic(key);
        if (!isPublic && (storage is not LocalFileStorage || !signer.Verify(key, exp, sig)))
        {
            return TypedResults.StatusCode(StatusCodes.Status403Forbidden);
        }

        var file = await storage.OpenReadAsync(key, ct);
        if (file is null)
        {
            return TypedResults.NotFound();
        }

        var headers = http.Response.Headers;
        headers.CacheControl = isPublic ? "public, max-age=31536000, immutable" : "private, max-age=300";
        headers[HeaderNames.ContentDisposition] = new ContentDispositionHeaderValue("inline") { FileNameStar = Path.GetFileName(key) }.ToString();

        // The mobile app (https://localhost in the Capacitor WebView) is a different origin and must be able to embed these.
        headers["Cross-Origin-Resource-Policy"] = "cross-origin";

        // Our own content type from the key, never the stored one; the security middleware adds nosniff.
        return TypedResults.Stream(file.Content, StorageContentTypes.FromKey(key), enableRangeProcessing: file.Content.CanSeek);
    }
}
