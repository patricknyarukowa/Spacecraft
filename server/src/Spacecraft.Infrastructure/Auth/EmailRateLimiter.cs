using System.Threading.RateLimiting;
using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Auth;

public enum EmailLimit
{
    Login,
    EmailAction,
}

/// <summary>
/// Per-email limits that the ASP.NET Core rate limiter cannot apply because the email is in the request
/// body (PLAN section 6). Keys are normalised emails; nothing else is stored. In-memory per instance,
/// which is sufficient alongside the per-IP limits and the account lockout.
/// </summary>
public sealed class EmailRateLimiter : IDisposable
{
    private readonly PartitionedRateLimiter<string> _login;
    private readonly PartitionedRateLimiter<string> _emailActions;

    public EmailRateLimiter(IOptions<RateLimitSettings> options)
    {
        var settings = options.Value;
        _login = Create(settings.LoginPerMinutePerEmail, TimeSpan.FromMinutes(1));
        _emailActions = Create(settings.EmailActionsPerHourPerEmail, TimeSpan.FromHours(1));
    }

    public bool TryAcquire(EmailLimit limit, string email)
    {
        ArgumentNullException.ThrowIfNull(email);
        var key = email.Trim().ToUpperInvariant();
        using var lease = (limit == EmailLimit.Login ? _login : _emailActions).AttemptAcquire(key);
        return lease.IsAcquired;
    }

    public void Dispose()
    {
        _login.Dispose();
        _emailActions.Dispose();
    }

    private static PartitionedRateLimiter<string> Create(int permits, TimeSpan window) =>
        PartitionedRateLimiter.Create<string, string>(key => RateLimitPartition.GetFixedWindowLimiter(key, _ =>
            new FixedWindowRateLimiterOptions { PermitLimit = permits, Window = window, QueueLimit = 0, AutoReplenishment = true }));
}
