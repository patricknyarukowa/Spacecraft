using System.ComponentModel.DataAnnotations;
using Microsoft.Extensions.Options;

namespace Spacecraft.Infrastructure.Projects.PlanRecognition;

/// <summary>Find rooms on a floor plan (PLAN 22.2, ADR-153). The per-user hourly limit is in <c>RateLimits</c>.</summary>
public sealed class PlanRecognitionSettings
{
    public const string Section = "PlanRecognition";

    /// <summary>Plans one instance reads at once; a reading takes about a second of one CPU and a few hundred MB at most.</summary>
    [Range(1, 8)]
    public int MaxConcurrent { get; init; } = 2;

    /// <summary>How long a request waits for a free slot before it is told the server is busy (429).</summary>
    [Range(0, 60)]
    public int WaitSeconds { get; init; } = 10;
}

/// <summary>Caps how many plans are read at once across every user, so a burst can't take every CPU.</summary>
public sealed class PlanRecognitionGate(IOptions<PlanRecognitionSettings> settings) : IDisposable
{
    private readonly SemaphoreSlim _slots = new(settings.Value.MaxConcurrent, settings.Value.MaxConcurrent);
    private readonly TimeSpan _wait = TimeSpan.FromSeconds(settings.Value.WaitSeconds);

    /// <summary>A slot to release with <see cref="Release"/>, or false when none came free in time.</summary>
    public Task<bool> EnterAsync(CancellationToken cancellationToken) => _slots.WaitAsync(_wait, cancellationToken);

    public void Release() => _slots.Release();

    public void Dispose() => _slots.Dispose();
}
