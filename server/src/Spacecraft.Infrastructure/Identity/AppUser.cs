using Microsoft.AspNetCore.Identity;
using Spacecraft.Domain.Common;
using Spacecraft.Domain.Users;

namespace Spacecraft.Infrastructure.Identity;

/// <summary>
/// Application user (ASP.NET Core Identity). Holds only what the product needs (POPIA minimisation):
/// no phone number use, no profile photo, no address.
/// </summary>
public sealed class AppUser : IdentityUser<Guid>
{
    public AppUser()
    {
        Id = Ids.New();
        SecurityStamp = Guid.NewGuid().ToString("N");
    }

    public string DisplayName { get; set; } = string.Empty;

    public UserStatus Status { get; set; } = UserStatus.Active;

    /// <summary>Set for seeded admins and admin-issued temporary passwords; login yields only a password-change token.</summary>
    public bool MustChangePassword { get; set; }

    /// <summary>Consecutive lockouts, used to escalate the next lockout duration (ADR-038).</summary>
    public int ConsecutiveLockouts { get; set; }

    /// <summary>Version of the photo privacy notice the user consented to (ADR-037).</summary>
    public int? PhotoConsentVersion { get; set; }

    public DateTimeOffset? PhotoConsentAt { get; set; }

    /// <summary>Version of the privacy notice the user acknowledged, at registration or after it changed (ADR-104).</summary>
    public int? PrivacyNoticeVersion { get; set; }

    public DateTimeOffset? PrivacyNoticeAcceptedAt { get; set; }

    /// <summary>The authenticator secret, encrypted (TotpSecretProtector, ADR-105). Set while two-step verification is on.</summary>
    public string? TotpSecret { get; set; }

    /// <summary>A secret being set up but not yet confirmed with a code; replaced by each new setup.</summary>
    public string? TotpPendingSecret { get; set; }

    public DateTimeOffset? TotpPendingAt { get; set; }

    public DateTimeOffset? TotpEnabledAt { get; set; }

    /// <summary>The last time step a code was accepted for, so a code can't be used twice (ASVS 2.8.4).</summary>
    public long? TotpLastTimeStep { get; set; }

    public DateTimeOffset CreatedAt { get; set; }

    public DateTimeOffset? LastLoginAt { get; set; }
}
