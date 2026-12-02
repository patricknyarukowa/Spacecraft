using Microsoft.EntityFrameworkCore;
using Spacecraft.Application.Admin;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Admin;

/// <summary>Read-only audit log viewer (PLAN section 6). Newest first; the actor's current email is joined when the account still exists.</summary>
public sealed class AuditLogQueryService(AppDbContext db)
{
    public static readonly IReadOnlyList<string> TargetTypes = ["User", "CatalogueItem", "RoomTemplate"];

    public static AuditLogFilters Filters() => new(AuditActions.All, TargetTypes);

    public async Task<PagedResponse<AuditLogEntry>> ListAsync(AuditLogQuery query, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var (page, pageSize, skip) = PageRules.Normalise(query.Page, query.PageSize);

        var logs = db.AuditLogs.AsNoTracking();
        if (query.ActorUserId is { } actor)
        {
            logs = logs.Where(a => a.ActorUserId == actor);
        }

        if (!string.IsNullOrWhiteSpace(query.Action))
        {
            logs = logs.Where(a => a.Action == query.Action);
        }

        if (!string.IsNullOrWhiteSpace(query.TargetType))
        {
            logs = logs.Where(a => a.TargetType == query.TargetType);
        }

        if (!string.IsNullOrWhiteSpace(query.TargetId))
        {
            logs = logs.Where(a => a.TargetId == query.TargetId);
        }

        if (query.From is { } from)
        {
            logs = logs.Where(a => a.OccurredAt >= from);
        }

        if (query.To is { } to)
        {
            logs = logs.Where(a => a.OccurredAt <= to);
        }

        var total = await logs.CountAsync(cancellationToken);
        var items = await logs
            .OrderByDescending(a => a.OccurredAt).ThenByDescending(a => a.Id)
            .Skip(skip).Take(pageSize)
            .Select(a => new AuditLogEntry(
                a.Id,
                a.ActorUserId,
                db.Users.Where(u => u.Id == a.ActorUserId).Select(u => u.Email).FirstOrDefault(),
                a.Action,
                a.TargetType,
                a.TargetId,
                a.Outcome,
                a.IpAddress,
                a.DetailsJson,
                a.OccurredAt))
            .ToListAsync(cancellationToken);
        return new PagedResponse<AuditLogEntry>(items, page, pageSize, total);
    }
}
