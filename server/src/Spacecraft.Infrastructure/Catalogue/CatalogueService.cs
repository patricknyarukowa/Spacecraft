using System.Security.Cryptography;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Audit;
using Spacecraft.Infrastructure.Persistence;
using Spacecraft.Infrastructure.Storage;

namespace Spacecraft.Infrastructure.Catalogue;

/// <summary>
/// The furniture catalogue: read for every signed-in user (active items only), managed by admins. Uploaded files are
/// validated, scanned and stored under content-hashed keys (ADR-063); replaced files go to the deletion outbox.
/// </summary>
public sealed partial class CatalogueService(
    AppDbContext db,
    IFileStorage storage,
    IImageProcessor images,
    IGlbInspector glb,
    IMalwareScanner scanner,
    AuditWriter audit,
    TimeProvider time,
    ILogger<CatalogueService> logger)
{
    private const string TargetType = "CatalogueItem";

    private static AppError ItemNotFound => AppError.NotFound("item_not_found", "The catalogue item was not found.");

    public async Task<PagedResponse<CatalogueItemResponse>> ListAsync(CatalogueQuery query, bool isAdmin, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(query);
        var (page, pageSize, skip) = PageRules.Normalise(query.Page, query.PageSize);
        var items = db.CatalogueItems.AsNoTracking();
        if (!(isAdmin && query.IncludeRetired == true))
        {
            items = items.Where(i => i.IsActive);
        }

        if (QueryFilters.Parse<CatalogueCategory>(query.Category) is { } category)
        {
            items = items.Where(i => i.Category == category);
        }

        var search = query.Search?.Trim();
        if (!string.IsNullOrEmpty(search))
        {
            items = items.Where(i => i.Name.Contains(search));
        }

        if (query.MaxWidthMm is { } maxWidth)
        {
            items = items.Where(i => i.WidthMm <= maxWidth);
        }

        if (query.MaxDepthMm is { } maxDepth)
        {
            items = items.Where(i => i.DepthMm <= maxDepth);
        }

        var total = await items.CountAsync(cancellationToken);
        var rows = await items.OrderBy(i => i.Category).ThenBy(i => i.Name).ThenBy(i => i.Id)
            .Skip(skip).Take(pageSize).ToListAsync(cancellationToken);
        return new PagedResponse<CatalogueItemResponse>([.. rows.Select(ToResponse)], page, pageSize, total);
    }

    /// <summary>The items with these ids, retired ones included: for designs that already place them.</summary>
    public async Task<IReadOnlyList<CatalogueItemResponse>> ByIdsAsync(IReadOnlyCollection<Guid> ids, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(ids);
        if (ids.Count == 0)
        {
            return [];
        }

        var rows = await db.CatalogueItems.AsNoTracking().Where(i => ids.Contains(i.Id)).OrderBy(i => i.Name).ThenBy(i => i.Id)
            .ToListAsync(cancellationToken);
        return [.. rows.Select(ToResponse)];
    }

    public async Task<Result<CatalogueItemResponse>> GetAsync(Guid id, bool isAdmin, CancellationToken cancellationToken)
    {
        var item = await db.CatalogueItems.AsNoTracking().FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        return item is null || (!item.IsActive && !isAdmin) ? ItemNotFound : ToResponse(item);
    }

    public async Task<Result<CatalogueItemResponse>> CreateAsync(Guid adminId, CatalogueItemRequest request, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var item = CatalogueItem.Create(ToSpec(request), time.GetUtcNow());
        db.CatalogueItems.Add(item);
        audit.Add(adminId, AuditActions.AdminCatalogueCreated, TargetType, item.Id.ToString("D"), AuditOutcome.Success, context.IpAddress, new { item.Name });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(item);
    }

    /// <summary>
    /// Updates metadata. When <paramref name="ifMatch"/> is given (the <c>version</c> from a previous read), a stale
    /// version fails with 412 instead of overwriting another admin's change.
    /// </summary>
    public async Task<Result<CatalogueItemResponse>> UpdateAsync(
        Guid adminId,
        Guid id,
        CatalogueItemRequest request,
        string? ifMatch,
        RequestContext context,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(context);
        var item = await db.CatalogueItems.FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        if (item is null)
        {
            return ItemNotFound;
        }

        if (ifMatch is not null)
        {
            if (!Versions.TryParse(ifMatch, out var expected) || !expected.AsSpan().SequenceEqual(item.RowVersion))
            {
                return Stale;
            }

            db.Entry(item).Property(i => i.RowVersion).OriginalValue = expected;
        }

        item.Update(ToSpec(request), time.GetUtcNow());
        audit.Add(adminId, AuditActions.AdminCatalogueUpdated, TargetType, item.Id.ToString("D"), AuditOutcome.Success, context.IpAddress, new { item.Name });
        try
        {
            await db.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateConcurrencyException)
        {
            return Stale;
        }

        return ToResponse(item);
    }

    /// <summary>
    /// Adds a catalogue item shipped with the product (ADR-087) under a fixed id, through the same model and image
    /// pipeline as admin uploads. An existing item is left as it is (an admin may have edited or retired it), except
    /// that a file missing after an interrupted seed is uploaded again.
    /// </summary>
    public async Task<CatalogueSeedOutcome> SeedAsync(Guid id, CatalogueItemSpec spec, byte[] model, byte[] thumbnail, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(spec);
        var item = await db.CatalogueItems.AsNoTracking().FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        var outcome = CatalogueSeedOutcome.Completed;
        if (item is null)
        {
            item = CatalogueItem.Create(spec, time.GetUtcNow(), id);
            db.CatalogueItems.Add(item);
            audit.Add(null, AuditActions.AdminCatalogueCreated, TargetType, item.Id.ToString("D"), AuditOutcome.Success, ipAddress: null,
                new { item.Name, seeded = true });
            await db.SaveChangesAsync(cancellationToken);
            db.ChangeTracker.Clear();
            outcome = CatalogueSeedOutcome.Created;
        }
        else if (item.ModelKey is not null && item.ThumbnailKey is not null)
        {
            return CatalogueSeedOutcome.Unchanged;
        }

        var system = new RequestContext(null, null);
        if (item.ModelKey is null)
        {
            await using var stream = new MemoryStream(model, writable: false);
            var uploaded = await UploadModelAsync(null, id, stream, system, cancellationToken);
            if (!uploaded.IsSuccess)
            {
                throw new InvalidOperationException($"The seeded model for {spec.Name} was refused: {uploaded.Error!.Code}.");
            }
        }

        if (item.ThumbnailKey is null)
        {
            await using var stream = new MemoryStream(thumbnail, writable: false);
            var uploaded = await UploadThumbnailAsync(null, id, stream, system, cancellationToken);
            if (!uploaded.IsSuccess)
            {
                throw new InvalidOperationException($"The seeded thumbnail for {spec.Name} was refused: {uploaded.Error!.Code}.");
            }
        }

        return outcome;
    }

    public async Task<Result<CatalogueItemResponse>> UploadModelAsync(Guid? adminId, Guid id, Stream content, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var item = await db.CatalogueItems.FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        if (item is null)
        {
            return ItemNotFound;
        }

        var bytes = await BoundedReader.ReadAsync(content, GlbInspector.MaxBytes, cancellationToken);
        if (bytes is null)
        {
            return await RejectUploadAsync(adminId, AuditActions.AdminCatalogueModelUploaded, id, UploadErrors.TooLarge, context,
                FileError(UploadErrors.TooLarge, $"Models are limited to {GlbInspector.MaxBytes / (1024 * 1024)} MB."), cancellationToken);
        }

        var inspected = glb.Inspect(bytes);
        if (!inspected.IsSuccess)
        {
            return await RejectUploadAsync(adminId, AuditActions.AdminCatalogueModelUploaded, id, inspected.Error!.Code, context,
                inspected.Error, cancellationToken);
        }

        var scan = await ScanAsync(bytes, adminId, AuditActions.AdminCatalogueModelUploaded, id, context, cancellationToken);
        if (scan is not null)
        {
            return scan;
        }

        var sha = Convert.ToHexStringLower(SHA256.HashData(bytes));
        var key = StorageKeys.CatalogueModel(item.Id, sha);
        await using (var stream = new MemoryStream(bytes, writable: false))
        {
            await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
        }

        var now = time.GetUtcNow();
        var previous = item.ReplaceModel(key, bytes.Length, now);
        QueueDeletion(previous, now);
        audit.Add(adminId, AuditActions.AdminCatalogueModelUploaded, TargetType, item.Id.ToString("D"), AuditOutcome.Success, context.IpAddress,
            new { bytes = bytes.Length, sha256 = sha[..16], meshes = inspected.Value.MeshCount, extensions = inspected.Value.ExtensionsUsed });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(item);
    }

    public async Task<Result<CatalogueItemResponse>> UploadThumbnailAsync(Guid? adminId, Guid id, Stream content, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var item = await db.CatalogueItems.FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        if (item is null)
        {
            return ItemNotFound;
        }

        var processed = await images.ProcessAsync(content, ImageProfile.Thumbnail, cancellationToken);
        if (!processed.IsSuccess)
        {
            return await RejectUploadAsync(adminId, AuditActions.AdminCatalogueThumbnailUploaded, id, processed.Error!.Code, context,
                processed.Error, cancellationToken);
        }

        // Scan the re-encoded output too: it is what gets stored and served.
        var scan = await ScanAsync(processed.Value.Main, adminId, AuditActions.AdminCatalogueThumbnailUploaded, id, context, cancellationToken);
        if (scan is not null)
        {
            return scan;
        }

        var key = StorageKeys.CatalogueThumbnail(item.Id, processed.Value.MainSha256);
        await using (var stream = new MemoryStream(processed.Value.Main, writable: false))
        {
            await storage.PutAsync(key, stream, StorageContentTypes.FromKey(key), cancellationToken);
        }

        var now = time.GetUtcNow();
        QueueDeletion(item.ReplaceThumbnail(key, now), now);
        audit.Add(adminId, AuditActions.AdminCatalogueThumbnailUploaded, TargetType, item.Id.ToString("D"), AuditOutcome.Success, context.IpAddress,
            new { width = processed.Value.Width, height = processed.Value.Height, source = processed.Value.DetectedFormat });
        await db.SaveChangesAsync(cancellationToken);
        return ToResponse(item);
    }

    public Task<Result<CatalogueItemResponse>> RetireAsync(Guid adminId, Guid id, RequestContext context, CancellationToken cancellationToken) =>
        SetActiveAsync(adminId, id, active: false, context, cancellationToken);

    public Task<Result<CatalogueItemResponse>> RestoreAsync(Guid adminId, Guid id, RequestContext context, CancellationToken cancellationToken) =>
        SetActiveAsync(adminId, id, active: true, context, cancellationToken);

    private async Task<Result<CatalogueItemResponse>> SetActiveAsync(Guid adminId, Guid id, bool active, RequestContext context, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(context);
        var item = await db.CatalogueItems.FirstOrDefaultAsync(i => i.Id == id, cancellationToken);
        if (item is null)
        {
            return ItemNotFound;
        }

        if (item.IsActive != active)
        {
            var now = time.GetUtcNow();
            if (active)
            {
                item.Restore(now);
            }
            else
            {
                item.Retire(now);
            }

            audit.Add(adminId, active ? AuditActions.AdminCatalogueRestored : AuditActions.AdminCatalogueRetired, TargetType,
                item.Id.ToString("D"), AuditOutcome.Success, context.IpAddress);
            await db.SaveChangesAsync(cancellationToken);
        }

        return ToResponse(item);
    }

    private async Task<AppError?> ScanAsync(byte[] bytes, Guid? adminId, string action, Guid id, RequestContext context, CancellationToken cancellationToken)
    {
        await using var stream = new MemoryStream(bytes, writable: false);
        return await scanner.ScanAsync(stream, cancellationToken) == MalwareScanVerdict.Clean
            ? null
            : await RejectUploadAsync(adminId, action, id, UploadErrors.Infected, context,
                FileError(UploadErrors.Infected, "The file was rejected by the malware scanner."), cancellationToken);
    }

    private async Task<AppError> RejectUploadAsync(Guid? adminId, string action, Guid id, string reason, RequestContext context, AppError error, CancellationToken cancellationToken)
    {
        // A fresh change set: nothing else is pending when an upload is rejected.
        audit.Add(adminId, action, TargetType, id.ToString("D"), AuditOutcome.Denied, context.IpAddress, new { reason });
        await db.SaveChangesAsync(cancellationToken);
        LogUploadRejected(logger, adminId, action, id, reason);
        return error;
    }

    private void QueueDeletion(string? previousKey, DateTimeOffset now)
    {
        if (previousKey is not null)
        {
            db.StorageDeletions.Add(StorageDeletion.ForKey(previousKey, "Replaced", now));
        }
    }

    private static AppError Stale =>
        AppError.PreconditionFailed("stale_version", "Someone else changed this item. Reload it and try again.");

    private static AppError FileError(string code, string message) =>
        new(ErrorKind.Validation, code, message) { FieldErrors = new Dictionary<string, string[]> { ["file"] = [message] } };

    private static CatalogueItemSpec ToSpec(CatalogueItemRequest r) => new(
        r.Name.Trim(),
        r.Category,
        r.WidthMm,
        r.DepthMm,
        r.HeightMm,
        r.MinScale,
        r.MaxScale,
        [.. (r.Variants ?? []).Select(v => new CatalogueVariant(v.Name.Trim(), v.ColourHex.ToUpperInvariant()))],
        r.Licence,
        r.Attribution?.Trim(),
        r.SourceUrl?.Trim(),
        r.ElevationMm ?? 0);

    private CatalogueItemResponse ToResponse(CatalogueItem i) => new(
        i.Id,
        i.Name,
        i.Category,
        i.WidthMm,
        i.DepthMm,
        i.HeightMm,
        i.ElevationMm,
        i.MinScale,
        i.MaxScale,
        [.. i.Variants.Select(v => new CatalogueVariantDto(v.Name, v.ColourHex))],
        i.Licence,
        i.Attribution,
        i.SourceUrl,
        i.ModelKey is null ? null : storage.GetPublicUrl(i.ModelKey),
        i.ModelBytes,
        i.ThumbnailKey is null ? null : storage.GetPublicUrl(i.ThumbnailKey),
        i.IsActive,
        i.CreatedAt,
        i.UpdatedAt,
        Convert.ToBase64String(i.RowVersion));

    [LoggerMessage(EventId = 3002, EventName = "UploadRejected", Level = LogLevel.Warning,
        Message = "Upload by {AdminId} rejected for {Action} on {TargetId}: {Reason}.")]
    private static partial void LogUploadRejected(ILogger logger, Guid? adminId, string action, Guid targetId, string reason);
}

public enum CatalogueSeedOutcome
{
    Unchanged = 0,
    Created = 1,

    /// <summary>The item existed but a file was missing (an earlier seed was interrupted).</summary>
    Completed = 2,
}
