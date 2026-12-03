using FluentValidation;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Users;

namespace Spacecraft.Application.Admin;

// DTOs for /api/v1/admin/users and /api/v1/admin/audit-logs (PLAN section 6). Admin endpoints never return
// password hashes, security stamps, tokens or temporary passwords.

public enum AdminUserSortField
{
    Name = 1,
    Email = 2,
    CreatedAt = 3,
    LastLoginAt = 4,
}

/// <summary><c>status</c>: active | deactivated. <c>role</c>: User | Admin. <c>sort</c>: name | email | createdAt | lastLoginAt, prefix '-' for descending.</summary>
public sealed record AdminUserQuery(string? Search, string? Status, string? Role, string? Sort, int? Page, int? PageSize);

public sealed record AdminUserSummary(
    Guid Id,
    string Email,
    string DisplayName,
    IReadOnlyList<string> Roles,
    UserStatus Status,
    bool EmailConfirmed,
    bool MustChangePassword,
    bool IsLockedOut,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastLoginAt,
    bool TwoFactorEnabled);

public sealed record AdminUserDetail(
    AdminUserSummary User,
    int ActiveSessions,
    int? PhotoConsentVersion,
    DateTimeOffset? PhotoConsentAt,
    int? PrivacyNoticeVersion,
    DateTimeOffset? PrivacyNoticeAcceptedAt);

/// <summary>Option B (ADR-036): the admin chooses or generates the password; it is never echoed back.</summary>
public sealed record TemporaryPasswordRequest(string TemporaryPassword);

public sealed record AuditLogQuery(
    Guid? ActorUserId,
    string? Action,
    string? TargetType,
    string? TargetId,
    DateTimeOffset? From,
    DateTimeOffset? To,
    int? Page,
    int? PageSize);

public sealed record AuditLogEntry(
    Guid Id,
    Guid? ActorUserId,
    string? ActorEmail,
    string Action,
    string TargetType,
    string? TargetId,
    AuditOutcome Outcome,
    string? IpAddress,
    string? DetailsJson,
    DateTimeOffset OccurredAt);

/// <summary>Values the audit viewer offers in its filters.</summary>
public sealed record AuditLogFilters(IReadOnlyList<string> Actions, IReadOnlyList<string> TargetTypes);

public static class AdminQueryRules
{
    public const int SearchMaxLength = 100;
}

public sealed class AdminUserQueryValidator : AbstractValidator<AdminUserQuery>
{
    public AdminUserQueryValidator()
    {
        RuleFor(q => q.Search).MaximumLength(AdminQueryRules.SearchMaxLength);
        RuleFor(q => q.Status).Must(QueryFilters.IsValid<UserStatus>).WithMessage("Use active or deactivated.");
        RuleFor(q => q.Role).Must(r => r is null || RoleNames.All.Contains(r)).WithMessage("Unknown role.");
        RuleFor(q => q.Sort).MaximumLength(30);
    }
}

public sealed class TemporaryPasswordRequestValidator : AbstractValidator<TemporaryPasswordRequest>
{
    public TemporaryPasswordRequestValidator() => RuleFor(r => r.TemporaryPassword).ValidNewPassword();
}

public sealed class AuditLogQueryValidator : AbstractValidator<AuditLogQuery>
{
    public AuditLogQueryValidator()
    {
        RuleFor(q => q.Action).MaximumLength(100);
        RuleFor(q => q.TargetType).MaximumLength(50);
        RuleFor(q => q.TargetId).MaximumLength(100);
        RuleFor(q => q).Must(q => q.From is null || q.To is null || q.From <= q.To)
            .WithName("to").WithMessage("The end of the range must be after the start.");
    }
}
