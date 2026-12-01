using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Diagnostics.HealthChecks;
using Spacecraft.Infrastructure;

namespace Spacecraft.Api.Features.Health;

/// <summary>Health status. Deliberately minimal: no version, host or dependency details are disclosed.</summary>
public sealed record HealthResponse(string Status);

public static class HealthEndpoints
{
    public static IEndpointRouteBuilder MapHealthEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/health")
            .WithTags("Health")
            .AllowAnonymous()
            .AddEndpointFilter(async (ctx, next) =>
            {
                ctx.HttpContext.Response.Headers.CacheControl = "no-store";
                return await next(ctx);
            });

        group.MapGet("/live", () => TypedResults.Ok(new HealthResponse(nameof(HealthStatus.Healthy))))
            .WithName("GetLiveness")
            .WithSummary("Liveness: the process is up.");

        group.MapGet("/ready", GetReadiness)
            .Produces<HealthResponse>(StatusCodes.Status503ServiceUnavailable)
            .WithName("GetReadiness")
            .WithSummary("Readiness: the API can serve requests (database reachable).");

        return app;
    }

    internal static async Task<Results<Ok<HealthResponse>, JsonHttpResult<HealthResponse>>> GetReadiness(
        HealthCheckService healthChecks, CancellationToken cancellationToken)
    {
        var report = await healthChecks.CheckHealthAsync(c => c.Tags.Contains(HealthTags.Ready), cancellationToken);
        var body = new HealthResponse(report.Status.ToString());

        return report.Status == HealthStatus.Healthy
            ? TypedResults.Ok(body)
            : TypedResults.Json(body, statusCode: StatusCodes.Status503ServiceUnavailable);
    }
}
