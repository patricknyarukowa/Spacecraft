using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Reconstructions;
using Spacecraft.Infrastructure.Reconstructions.Vision;

namespace Spacecraft.Infrastructure.Reconstructions;

/// <summary>
/// Loads and verifies the vision models at start-up (ADR-113). In Production, an enabled feature with missing or
/// mismatched models stops the host; elsewhere the feature reports itself unavailable and the apps hide it.
/// </summary>
public sealed partial class ReconstructionStartup(
    IRoomVisionStartup vision,
    IOptions<ReconstructionSettings> settings,
    IHostEnvironment environment,
    ILogger<ReconstructionStartup> logger) : IHostedService
{
    public Task StartAsync(CancellationToken cancellationToken)
    {
        if (!settings.Value.Enabled)
        {
            return Task.CompletedTask;
        }

        var problem = vision.Initialise();
        if (problem is null)
        {
            return Task.CompletedTask;
        }

        if (environment.IsProduction())
        {
            throw new InvalidOperationException($"Rooms from photos is enabled but its model can't be used: {problem}. See docs/PRODUCTION.md.");
        }

        LogUnavailable(logger, problem);
        return Task.CompletedTask;
    }

    public Task StopAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    [LoggerMessage(EventId = 9002, EventName = "VisionUnavailable", Level = LogLevel.Warning,
        Message = "Rooms from photos is unavailable: {Problem}. Run scripts/export-models.ps1 to create the model files.")]
    private static partial void LogUnavailable(ILogger logger, string problem);
}

/// <summary>
/// Runs photo jobs in the background: <see cref="ReconstructionSettings.MaxConcurrentJobs"/> loops, each claiming the
/// next waiting stage (one scope per stage) and polling every <see cref="ReconstructionSettings.PollSeconds"/> when idle.
/// </summary>
public sealed partial class ReconstructionWorker(
    IServiceScopeFactory scopes,
    IRoomVision vision,
    IOptions<ReconstructionSettings> settings,
    TimeProvider time,
    ILogger<ReconstructionWorker> logger) : BackgroundService
{
    protected override Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var options = settings.Value;
        if (!options.Enabled || options.PollSeconds <= 0)
        {
            return Task.CompletedTask;
        }

        return Task.WhenAll(Enumerable.Range(0, options.MaxConcurrentJobs).Select(_ => LoopAsync(options, stoppingToken)));
    }

    private async Task LoopAsync(ReconstructionSettings options, CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            var worked = false;
            if (vision.IsAvailable)
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    worked = await scope.ServiceProvider.GetRequiredService<ReconstructionProcessor>().RunNextAsync(stoppingToken);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    LogLoopFailed(logger, ex.GetType().Name);
                }
            }

            if (!worked)
            {
                try
                {
                    await Task.Delay(TimeSpan.FromSeconds(options.PollSeconds), time, stoppingToken);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
        }
    }

    [LoggerMessage(EventId = 9003, EventName = "ReconstructionLoopFailed", Level = LogLevel.Error,
        Message = "The photo job worker hit an error and will try again: {ExceptionType}.")]
    private static partial void LogLoopFailed(ILogger logger, string exceptionType);
}
