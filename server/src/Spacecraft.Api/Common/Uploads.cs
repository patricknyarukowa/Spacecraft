using Microsoft.AspNetCore.Mvc;
using Spacecraft.Api.Security;
using Spacecraft.Infrastructure.Imaging;

namespace Spacecraft.Api.Common;

public static class UploadLimits
{
    public const int ImageBytes = MagickImageProcessor.MaxInputBytes;

    /// <summary>Room for multipart boundaries and headers on top of the file itself.</summary>
    public const int MultipartOverheadBytes = 64 * 1024;
}

public static class UploadEndpointExtensions
{
    /// <summary>
    /// Shared settings for single-file multipart uploads (PLAN section 4.5): the request body and the multipart section
    /// are capped just above the file limit, uploads are rate limited per user, and the file arrives as form field
    /// <c>file</c>. Services still enforce the exact limit while reading, so a lying Content-Length gains nothing.
    /// <para>
    /// Antiforgery is disabled on purpose: these endpoints authenticate with a bearer token from the Authorization
    /// header, which a browser never attaches by itself, so there is no ambient credential for CSRF to abuse (ADR-064).
    /// </para>
    /// </summary>
    public static RouteHandlerBuilder AsUpload(this RouteHandlerBuilder builder, int maxFileBytes)
    {
        ArgumentNullException.ThrowIfNull(builder);
        var limit = maxFileBytes + UploadLimits.MultipartOverheadBytes;
        return builder
            .DisableAntiforgery()
            .RequireRateLimiting(RateLimitPolicies.Uploads)
            .WithMetadata(new RequestSizeLimitAttribute(limit))
            .WithFormOptions(multipartBodyLengthLimit: limit, valueCountLimit: 4, keyLengthLimit: 32)
            .Accepts<IFormFile>("multipart/form-data")
            .ProducesValidationProblem()
            .ProducesProblem(StatusCodes.Status413PayloadTooLarge)
            .ProducesProblem(StatusCodes.Status429TooManyRequests);
    }
}
