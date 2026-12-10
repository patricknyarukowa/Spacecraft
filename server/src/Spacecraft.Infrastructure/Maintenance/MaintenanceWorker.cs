using System.ComponentModel.DataAnnotations;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Maintenance;

public sealed class MaintenanceSettings
{
    public const string Section = "Maintenance";

    /// <summary>How often the daily jobs run, in minutes; 0 disables them (tests run jobs directly).</summary>
    [Range(0, 10_080)]
    public int IntervalMinutes { get; init; } = 1440;

    /// <summary>Delay after startup before the first run, so a deploy is not slowed down by maintenance.</summary>
    [Range(0, 1440)]
    public int StartupDelayMinutes { get; init; } = 10;
}

/// <summary>
/// Runs one maintenance job under a SQL Server application lock owned by the connection, so with several API instances a
/// job runs on one of them at a time (ADR-021). Returns null when another instance holds the lock.
/// </summary>
public sealed class MaintenanceRunner(AppDbContext db)
{
    public async Task<int?> RunAsync(IMaintenanceJob job, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(job);
        var resource = "spacecraft:job:" + job.Name;
        await db.Database.OpenConnectionAsync(cancellationToken);
        try
        {
            // Fixed SQL; the resource name comes from our own job names. Session-owned, so the job's own transactions
            // can commit as they go while the lock is held.
            var acquired = (await db.Database
                .SqlQuery<int>($"DECLARE @r int; EXEC @r = sp_getapplock @Resource = {resource}, @LockMode = 'Exclusive', @LockOwner = 'Session', @LockTimeout = 0; SELECT @r AS [Value]")
                .ToListAsync(cancellationToken)).Single();
            if (acquired < 0)
            {
                return null;
            }

            try
            {
                return await job.RunAsync(cancellationToken);
            }
            finally
            {
                await db.Database.ExecuteSqlAsync($"EXEC sp_releaseapplock @Resource = {resource}, @LockOwner = 'Session'", CancellationToken.None);
            }
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }
}

/// <summary>Runs the daily maintenance jobs (PLAN section 4.7). Each job gets its own scope, so one failing job does not stop the others.</summary>
public sealed partial class MaintenanceWorker(IServiceScopeFactory scopes, IOptions<MaintenanceSettings> settings, TimeProvider time, ILogger<MaintenanceWorker> logger)
    : BackgroundService
{
    /// <summary>The jobs, in run order: purge first so the sweep sees the outbox entries it creates.</summary>
    public static readonly IReadOnlyList<Type> Jobs =
        [typeof(SoftDeletePurgeJob), typeof(ReconstructionCleanupJob), typeof(TokenCleanupJob), typeof(AuditRetentionJob), typeof(OrphanBlobSweepJob)];

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        var interval = settings.Value.IntervalMinutes;
        if (interval <= 0)
        {
            return;
        }

        await Task.Delay(TimeSpan.FromMinutes(settings.Value.StartupDelayMinutes), time, stoppingToken);
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(interval), time);
        do
        {
            foreach (var type in Jobs)
            {
                try
                {
                    await using var scope = scopes.CreateAsyncScope();
                    var job = (IMaintenanceJob)scope.ServiceProvider.GetRequiredService(type);
                    var changed = await scope.ServiceProvider.GetRequiredService<MaintenanceRunner>().RunAsync(job, stoppingToken);
                    LogJobFinished(logger, job.Name, changed);
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    LogJobFailed(logger, type.Name, ex.GetType().Name);
                }
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    [LoggerMessage(EventId = 5010, EventName = "MaintenanceJobFinished", Level = LogLevel.Information,
        Message = "Maintenance job {Job} finished ({Changed} changed; null means another instance ran it).")]
    private static partial void LogJobFinished(ILogger logger, string job, int? changed);

    [LoggerMessage(EventId = 5011, EventName = "MaintenanceJobFailed", Level = LogLevel.Error, Message = "Maintenance job {Job} failed: {ExceptionType}.")]
    private static partial void LogJobFailed(ILogger logger, string job, string exceptionType);
}
