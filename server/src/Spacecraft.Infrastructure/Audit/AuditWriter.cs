using System.Text.Json;
using Spacecraft.Domain.Audit;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Audit;

/// <summary>
/// Adds audit entries to the current unit of work, so an entry commits (or rolls back) together with the
/// change it describes. Callers save. Details are serialised from an object: never pass secrets or passwords.
/// </summary>
public sealed class AuditWriter(AppDbContext db, TimeProvider time)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public void Add(
        Guid? actorUserId,
        string action,
        string targetType,
        string? targetId,
        AuditOutcome outcome,
        string? ipAddress,
        object? details = null)
    {
        var json = details is null ? null : JsonSerializer.Serialize(details, Json);
        db.AuditLogs.Add(AuditLog.Create(actorUserId, action, targetType, targetId, outcome, ipAddress, json, time.GetUtcNow()));
    }
}
