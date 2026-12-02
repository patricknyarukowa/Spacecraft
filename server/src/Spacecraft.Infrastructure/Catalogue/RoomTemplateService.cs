using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Geometry;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Templates;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Catalogue;

/// <summary>Room templates: read for every signed-in user (active only), managed by admins. Built-in templates are read-only.</summary>
public sealed partial class RoomTemplateService(
    AppDbContext db,
    IFileStorage storage,
    IImageProcessor images,
    IMalwareScanner scanner,
    AuditWriter audit,
    TimeProvider time,
    ILogger<RoomTemplateService> logger)
{
    public const int MaxListed = 500;

    private const string TargetType = "RoomTemplate";

    private static AppError TemplateNotFound => AppError.NotFound("template_not_found", "The room template was not found.");

    public async Task<IReadOnlyList<RoomTemplateResponse>> ListAsync(bool includeRetired, CancellationToken cancellationToken)
    {
        var templates = db.RoomTemplates.AsNoTracking();
        if (!includeRetired)
        {
            templates = templates.Where(t => t.IsActive);
        }

        var rows = await templates.OrderByDescending(t => t.IsBuiltIn).ThenBy(t => t.Name).ThenBy(t => t.Id)
            .Take(MaxListed).ToListAsync(cancellationToken);
        return [.. rows.Select(ToResponse)];
    }

    public async Task<Result<RoomTemplateResponse>> GetAsync(Guid id, bool isAdmin, CancellationToken cancellationToken)
    {
        var template = await db.RoomTemplates.AsNoTracking().FirstOrDefaultAsync(t => t.Id == id, cancellationToken);
        return template is null || (!template.IsActive && !isAdmin) ? TemplateNotFound : ToResponse(template);
    }

    public async Task<Result<RoomTemplateResponse>> CreateAsync(Guid adminId, RoomTemplateRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var geometry = RoomGeometryJson.Validate(request.Geometry);
        if (!geometry.IsValid)
        {
            return GeometryError(geometry);
        }

        var template = RoomTemplate.Create(request.Name.Trim(), Clean(request.Description), geometry, time.GetUtcNow());
        db.RoomTemplates.Add(template);
        audit.Add(adminId, AuditActions.AdminTemplateCreated, TargetType, template.Id.ToString("D"), AuditOutcome.Success, context.IpAddress, new { template.Name });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(template);
    }

    public async Task<Result<RoomTemplateResponse>> UpdateAsync(Guid adminId, Guid id, RoomTemplateRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var template = await db.RoomTemplates.FirstOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (template is null)
        {
            return TemplateNotFound;
        }

        if (template.IsBuiltIn)
        {
            return AppError.Conflict("built_in", "Built-in templates cannot be edited. Create a new template instead.");
        }

        var geometry = RoomGeometryJson.Validate(request.Geometry);
        if (!geometry.IsValid)
        {
            return GeometryError(geometry);
        }

        template.Update(request.Name.Trim(), Clean(request.Description), geometry, time.GetUtcNow());
        audit.Add(adminId, AuditActions.AdminTemplateUpdated, TargetType, template.Id.ToString("D"), AuditOutcome.Success, context.IpAddress, new { template.Name });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(template);
    }

    public async Task<Result<RoomTemplateResponse>> UploadThumbnailAsync(Guid adminId, Guid id, Stream content, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var template = await db.RoomTemplates.FirstOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (template is null)
        {
            return TemplateNotFound;
        }

        var processed = await images.ProcessAsync(content, ImageProfile.Thumbnail, cancellationToken);
        AppError? rejection = processed.IsSuccess ? null : processed.Error;
        if (rejection is null)
        {
            await using var scanStream = new MemoryStream(processed.Value.Main, writable: false);
            if (await scanner.ScanAsync(scanStream, cancellationToken) != MalwareScanVerdict.Clean)
            {
                var message = "The file was rejected by the malware scanner.";
                rejection = new AppError(ErrorKind.Validation, UploadErrors.Infected, message)
                {
                    FieldErrors = new Dictionary<string, string[]> { ["file"] = [message] },
                };
            }
        }

        if (rejection is not null)
        {
            audit.Add(adminId, AuditActions.AdminTemplateThumbnailUploaded, TargetType, id.ToString("D"), AuditOutcome.Denied, context.IpAddress, new { reason = rejection.Code });
            await db.SaveChangesAsync(cancellationToken);
            LogUploadRejected(logger, adminId, id, rejection.Code);
            return rejection;
        }

        var key = StorageKeys.TemplateThumbnail(template.Id, processed.Value.MainSha256);
        await using (var stream = new MemoryStream(processed.Value.Main, writable: false))
        {
            await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
        }

        var now = time.GetUtcNow();
        if (template.ReplaceThumbnail(key, now) is { } previous)
        {
            db.StorageDeletions.Add(StorageDeletion.ForKey(previous, "Replaced", now));
        }

        audit.Add(adminId, AuditActions.AdminTemplateThumbnailUploaded, TargetType, template.Id.ToString("D"), AuditOutcome.Success, context.IpAddress,
            new { width = processed.Value.Width, height = processed.Value.Height, source = processed.Value.DetectedFormat });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(template);
    }

    public Task<Result<RoomTemplateResponse>> RetireAsync(Guid adminId, Guid id, RequestContext context, CancellationToken cancellationToken) =>
        SetActiveAsync(adminId, id, active: false, context, cancellationToken);

    public Task<Result<RoomTemplateResponse>> RestoreAsync(Guid adminId, Guid id, RequestContext context, CancellationToken cancellationToken) =>
        SetActiveAsync(adminId, id, active: true, context, cancellationToken);

    private async Task<Result<RoomTemplateResponse>> SetActiveAsync(Guid adminId, Guid id, bool active, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var template = await db.RoomTemplates.FirstOrDefaultAsync(t => t.Id == id, cancellationToken);
        if (template is null)
        {
            return TemplateNotFound;
        }

        if (template.IsActive != active)
        {
            var now = time.GetUtcNow();
            if (active)
            {
                template.Restore(now);
            }
            else
            {
                template.Retire(now);
            }

            audit.Add(adminId, active ? AuditActions.AdminTemplateRestored : AuditActions.AdminTemplateRetired, TargetType,
                template.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(cancellationToken);
        }

        return ToResponse(template);
    }

    private static string? Clean(string? description) => string.IsNullOrWhiteSpace(description) ? null : description.Trim();

    private static AppError GeometryError(RoomGeometryResult geometry) =>
        AppError.Validation(new Dictionary<string, string[]> { ["geometry"] = [.. geometry.Errors] });

    private RoomTemplateResponse ToResponse(RoomTemplate t) => new(
        t.Id,
        t.Name,
        t.Description,
        JsonSerializer.Deserialize<RoomGeometry>(t.GeometryJson, RoomGeometryJson.Options)!,
        t.ThumbnailKey is null ? null : storage.GetPublicUrl(t.ThumbnailKey),
        t.IsBuiltIn,
        t.IsActive,
        t.CreatedAt,
        t.UpdatedAt);

    [LoggerMessage(EventId = 3003, EventName = "TemplateUploadRejected", Level = LogLevel.Warning,
        Message = "Template thumbnail upload by {AdminId} rejected for {TemplateId}: {Reason}.")]
    private static partial void LogUploadRejected(ILogger logger, Guid adminId, Guid templateId, string reason);
}
