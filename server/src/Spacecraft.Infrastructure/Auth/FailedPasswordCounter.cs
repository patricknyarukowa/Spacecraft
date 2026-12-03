using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>
/// Counts wrong passwords and applies the escalating lockout (ADR-038, ADR-066). Every place that checks a password
/// (sign-in, change password, delete account) must use this, never <c>UserManager.AccessFailedAsync</c>: that
/// read-modify-write loses updates under the concurrency stamp, so parallel wrong guesses under-count and never reach
/// the lockout.
/// </summary>
public sealed partial class FailedPasswordCounter(AppDbContext db, TimeProvider time, ILogger<FailedPasswordCounter> logger)
{
    public async Task RecordAsync(Guid userId, CancellationToken cancellationToken)
    {
        // Each write rotates the concurrency stamp, as Identity's own writes do, so a stale UserManager update fails
        // instead of silently undoing a lockout.
        var account = db.Users.Where(u => u.Id == userId);
        await account.ExecuteUpdateAsync(set => set
            .SetProperty(u => u.AccessFailedCount, u => u.AccessFailedCount + 1)
            .SetProperty(u => u.ConcurrencyStamp, Guid.NewGuid().ToString()), cancellationToken);

        var state = await account.AsNoTracking()
            .Select(u => new { u.AccessFailedCount, u.ConsecutiveLockouts, u.LockoutEnabled })
            .SingleAsync(cancellationToken);
        if (!state.LockoutEnabled || state.AccessFailedCount < LockoutPolicy.MaxFailedAttempts)
        {
            return;
        }

        // Only one of several racing requests crosses the threshold: the predicate makes the lockout one-shot,
        // so the escalation step is applied once per lockout.
        var duration = LockoutPolicy.DurationFor(state.ConsecutiveLockouts);
        var lockedOut = await account
            .Where(u => u.AccessFailedCount >= LockoutPolicy.MaxFailedAttempts && u.ConsecutiveLockouts == state.ConsecutiveLockouts)
            .ExecuteUpdateAsync(set => set
                .SetProperty(u => u.AccessFailedCount, 0)
                .SetProperty(u => u.ConsecutiveLockouts, state.ConsecutiveLockouts + 1)
                .SetProperty(u => u.LockoutEnd, time.GetUtcNow() + duration)
                .SetProperty(u => u.ConcurrencyStamp, Guid.NewGuid().ToString()), cancellationToken);
        if (lockedOut == 1)
        {
            LogLockedOut(logger, userId, duration, state.ConsecutiveLockouts + 1);
        }
    }

    [LoggerMessage(EventId = 1003, EventName = "AuthLockedOut", Level = LogLevel.Warning,
        Message = "User {UserId} locked out for {Duration} (lockout {Count} in a row).")]
    private static partial void LogLockedOut(ILogger logger, Guid userId, TimeSpan duration, int count);
}
