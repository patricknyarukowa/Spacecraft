using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Audit;

public enum AuditOutcome
{
    Success = 1,
    Denied = 2,
    Failed = 3,
}

/// <summary>Stable audit action names. Admin actions are added in Phase 3.</summary>
public static class AuditActions
{
    public const string PasswordChanged = "User.Password.Change";
    public const string PasswordReset = "User.Password.Reset";
    public const string LogoutEverywhere = "User.Sessions.RevokeAll";
    public const string AccountDeleted = "User.Account.Delete";
    public const string RefreshTokenReuse = "Security.RefreshToken.Reuse";
    public const string AdminSeeded = "System.Admin.Seed";
}

/// <summary>
/// Append-only record of admin and sensitive user actions (CLAUDE.md section 7 A09). There is no foreign key
/// to the user, so entries survive account deletion. Details never contain secrets or passwords.
/// </summary>
public sealed class AuditLog
{
    public const int DetailsMaxLength = 4000;

    private AuditLog() { }

    public Guid Id { get; private set; }

    /// <summary>Who acted; null for system actions (seeding, jobs).</summary>
    public Guid? ActorUserId { get; private set; }

    public string Action { get; private set; } = string.Empty;

    public string TargetType { get; private set; } = string.Empty;

    public string? TargetId { get; private set; }

    public AuditOutcome Outcome { get; private set; }

    /// <summary>Nulled after 12 months (POPIA minimisation, PLAN section 4.7).</summary>
    public string? IpAddress { get; private set; }

    public string? DetailsJson { get; private set; }

    public DateTimeOffset OccurredAt { get; private set; }

    public static AuditLog Create(
        Guid? actorUserId,
        string action,
        string targetType,
        string? targetId,
        AuditOutcome outcome,
        string? ipAddress,
        string? detailsJson,
        DateTimeOffset occurredAt)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(action);
        ArgumentException.ThrowIfNullOrWhiteSpace(targetType);
        if (detailsJson is { Length: > DetailsMaxLength })
        {
            throw new ArgumentException($"Audit details are limited to {DetailsMaxLength} characters.", nameof(detailsJson));
        }

        return new AuditLog
        {
            Id = Ids.New(occurredAt),
            ActorUserId = actorUserId,
            Action = action,
            TargetType = targetType,
            TargetId = targetId,
            Outcome = outcome,
            IpAddress = ipAddress,
            DetailsJson = detailsJson,
            OccurredAt = occurredAt,
        };
    }
}
