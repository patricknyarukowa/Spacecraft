using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Api.Security;

public static class RateLimitPolicies
{
    public const string Login = "login";
    public const string Register = "register";
    public const string EmailActions = "email-actions";
    public const string AnonymousAuth = "anonymous-auth";
    public const string AccountDelete = "account-delete";
    public const string Uploads = "uploads";
    public const string AdminPasswordActions = "admin-password-actions";
    public const string Media = "media";
    public const string FindRooms = "find-rooms";
}

/// <summary>
/// ASP.NET Core rate limiter (CLAUDE.md section 7 A07; limits in PLAN section 6). Anonymous policies partition by
/// client IP (after trusted forwarded headers); authenticated ones by user id. Per-email limits, which need the
/// request body, are enforced inside the use cases (EmailRateLimiter). Runs after authentication so the global
/// per-user limit can see the user.
/// </summary>
public static class RateLimiting
{
    public static IServiceCollection AddSpacecraftRateLimiting(this IServiceCollection services)
    {
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = WriteRejectionAsync;

            options.AddPolicy(RateLimitPolicies.Login, http => PerIp(http, s => s.LoginPerMinutePerIp, TimeSpan.FromMinutes(1)));
            options.AddPolicy(RateLimitPolicies.Register, http => PerIp(http, s => s.RegisterPerHourPerIp, TimeSpan.FromHours(1)));
            options.AddPolicy(RateLimitPolicies.EmailActions, http => PerIp(http, s => s.EmailActionsPerHourPerIp, TimeSpan.FromHours(1)));
            options.AddPolicy(RateLimitPolicies.AnonymousAuth, http => PerIp(http, s => s.AnonymousAuthPerMinutePerIp, TimeSpan.FromMinutes(1)));
            options.AddPolicy(RateLimitPolicies.AccountDelete, http =>
                RateLimitPartition.GetFixedWindowLimiter("user:" + UserKey(http), _ => Window(Settings(http).AccountDeletePerHourPerUser, TimeSpan.FromHours(1))));

            options.AddPolicy(RateLimitPolicies.Uploads, http =>
                RateLimitPartition.GetFixedWindowLimiter("upload:" + UserKey(http), _ => Window(Settings(http).UploadsPerMinutePerUser, TimeSpan.FromMinutes(1))));
            options.AddPolicy(RateLimitPolicies.AdminPasswordActions, http =>
                RateLimitPartition.GetFixedWindowLimiter("admin-pw:" + UserKey(http), _ => Window(Settings(http).AdminPasswordActionsPerHourPerAdmin, TimeSpan.FromHours(1))));
            options.AddPolicy(RateLimitPolicies.FindRooms, http =>
                RateLimitPartition.GetFixedWindowLimiter("find-rooms:" + UserKey(http), _ => Window(Settings(http).FindRoomsPerHourPerUser, TimeSpan.FromHours(1))));
            options.AddPolicy(RateLimitPolicies.Media, http => PerIp(http, s => s.MediaPerMinutePerIp, TimeSpan.FromMinutes(1)));

            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(http =>
                http.User.Identity?.IsAuthenticated == true
                    ? RateLimitPartition.GetFixedWindowLimiter("user:" + UserKey(http), _ => Window(Settings(http).AuthenticatedPerMinutePerUser, TimeSpan.FromMinutes(1)))
                    : RateLimitPartition.GetNoLimiter("anonymous"));
        });

        return services;
    }

    private static RateLimitPartition<string> PerIp(HttpContext http, Func<RateLimitSettings, int> permits, TimeSpan window) =>
        RateLimitPartition.GetFixedWindowLimiter(
            http.GetEndpoint()?.DisplayName + "|" + (http.Connection.RemoteIpAddress?.ToString() ?? "unknown"),
            _ => Window(permits(Settings(http)), window));

    private static FixedWindowRateLimiterOptions Window(int permits, TimeSpan window) =>
        new() { PermitLimit = permits, Window = window, QueueLimit = 0, AutoReplenishment = true };

    private static RateLimitSettings Settings(HttpContext http) =>
        http.RequestServices.GetRequiredService<IOptions<RateLimitSettings>>().Value;

    private static string UserKey(HttpContext http) =>
        http.User.FindFirst(SpacecraftClaims.Subject)?.Value ?? http.Connection.RemoteIpAddress?.ToString() ?? "unknown";

    private static async ValueTask WriteRejectionAsync(OnRejectedContext context, CancellationToken cancellationToken)
    {
        var http = context.HttpContext;
        if (context.Lease.TryGetMetadata(MetadataName.RetryAfter, out var retryAfter))
        {
            http.Response.Headers.RetryAfter = ((int)Math.Ceiling(retryAfter.TotalSeconds)).ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        await http.RequestServices.GetRequiredService<IProblemDetailsService>().WriteAsync(new ProblemDetailsContext
        {
            HttpContext = http,
            ProblemDetails =
            {
                Status = StatusCodes.Status429TooManyRequests,
                Title = "Too many requests",
                Detail = "Too many attempts. Please wait a few minutes and try again.",
                Extensions = { ["code"] = "too_many_requests" },
            },
        });
    }
}
