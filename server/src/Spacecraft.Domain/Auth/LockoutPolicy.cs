namespace Spacecraft.Domain.Auth;

/// <summary>
/// Escalating lockout (ADR-038): after <see cref="MaxFailedAttempts"/> failures the account locks for
/// 15 minutes, doubling with each consecutive lockout up to 24 hours. A successful sign-in resets the count.
/// </summary>
public static class LockoutPolicy
{
    public const int MaxFailedAttempts = 5;

    public static readonly TimeSpan BaseDuration = TimeSpan.FromMinutes(15);

    public static readonly TimeSpan MaxDuration = TimeSpan.FromHours(24);

    /// <param name="previousLockouts">Lockouts already served without a successful sign-in in between.</param>
    public static TimeSpan DurationFor(int previousLockouts)
    {
        ArgumentOutOfRangeException.ThrowIfNegative(previousLockouts);

        // 15 min * 2^7 = 32 h already exceeds the cap, so larger exponents never matter (and never overflow).
        var exponent = Math.Min(previousLockouts, 7);
        var duration = BaseDuration * (1 << exponent);
        return duration < MaxDuration ? duration : MaxDuration;
    }
}
