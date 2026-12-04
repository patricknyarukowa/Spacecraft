using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Serilog.Events;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Api.Logging;

namespace Spacecraft.Api.IntegrationTests;

public sealed class RequestLogLevelTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    [Theory]
    [InlineData(200, false, LogEventLevel.Information)]
    [InlineData(404, false, LogEventLevel.Information)]
    [InlineData(500, false, LogEventLevel.Error)]
    [InlineData(200, true, LogEventLevel.Error)]
    public void Server_faults_are_errors_and_everything_else_is_information(int status, bool threw, LogEventLevel expected)
    {
        var context = new DefaultHttpContext();
        context.Response.StatusCode = status;

        RequestLogLevel.For(context, threw ? new InvalidOperationException() : null).Should().Be(expected);
    }

    [Fact]
    public void A_request_the_client_abandoned_is_not_a_server_error()
    {
        using var aborted = new CancellationTokenSource();
        aborted.Cancel();
        var context = new DefaultHttpContext { RequestAborted = aborted.Token };
        context.Response.StatusCode = 500;

        RequestLogLevel.For(context, new OperationCanceledException(aborted.Token)).Should().Be(LogEventLevel.Information);
    }

    [Theory]
    [InlineData(true, true)]
    [InlineData(false, false)]
    public void The_exception_handler_stays_quiet_only_when_the_client_has_gone(bool aborted, bool suppressed)
    {
        using var cts = new CancellationTokenSource();
        if (aborted)
        {
            cts.Cancel();
        }

        var callback = factory.Services.GetRequiredService<IOptions<ExceptionHandlerOptions>>().Value.SuppressDiagnosticsCallback;
        callback.Should().NotBeNull();
        var context = new ExceptionHandlerSuppressDiagnosticsContext
        {
            HttpContext = new DefaultHttpContext { RequestAborted = cts.Token },
            Exception = new InvalidOperationException("SqlClient reports a cancelled command as a SqlException, not a cancellation."),
            ExceptionHandledBy = ExceptionHandledType.Unhandled,
        };

        callback!(context).Should().Be(suppressed);
    }
}
