using Microsoft.AspNetCore.Diagnostics;
using Serilog.Events;

namespace Spacecraft.Api.Logging;

/// <summary>Levels for the one-line-per-request log, so Error means a server fault worth alerting on.</summary>
internal static class RequestLogLevel
{
    public static LogEventLevel For(HttpContext context, Exception? exception)
    {
        // The client went away mid-request (navigated, closed the tab, timed out): the cancellation surfaces as an
        // exception, but nothing on the server failed.
        if (context.RequestAborted.IsCancellationRequested)
        {
            return LogEventLevel.Information;
        }

        return exception is not null || context.Response.StatusCode >= StatusCodes.Status500InternalServerError
            ? LogEventLevel.Error
            : LogEventLevel.Information;
    }

    /// <summary>
    /// Keeps the exception handler from logging an error for a request the client abandoned. Its own check covers only
    /// <see cref="OperationCanceledException"/>; SqlClient reports a cancelled command as a <c>SqlException</c>
    /// ("Operation cancelled by user"), which would otherwise page someone for a closed browser tab.
    /// </summary>
    public static bool ClientAbandoned(ExceptionHandlerSuppressDiagnosticsContext context) =>
        context.HttpContext.RequestAborted.IsCancellationRequested;
}
