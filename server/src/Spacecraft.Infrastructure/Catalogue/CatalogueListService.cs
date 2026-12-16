using Microsoft.EntityFrameworkCore;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Catalogue;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Infrastructure.Catalogue;

/// <summary>
/// Favourites and recent items for the signed-in user (ADR-129). Every query is filtered by the caller's id, which
/// comes from the access token; no request names a user. Changes for one user are serialised with an application
/// lock, so the 200-favourite limit and the 24-item recent list stay exact when two devices change them at once.
/// </summary>
public sealed class CatalogueListService(AppDbContext db, CatalogueService catalogue, TimeProvider time)
{
    private static AppError ItemNotFound => AppError.NotFound("catalogue_item_not_found", "The catalogue item was not found.");

    private static AppError FavouriteLimit =>
        AppError.Conflict("favourite_limit_reached", $"You can have at most {CatalogueListRules.MaxFavourites} favourites. Remove one to add another.");

    public async Task<CatalogueListsResponse> GetAsync(Guid userId, CancellationToken cancellationToken)
    {
        var entries = await db.CatalogueListEntries.AsNoTracking()
            .Where(e => e.UserId == userId)
            .OrderByDescending(e => e.At).ThenBy(e => e.CatalogueItemId)
            .Select(e => new { e.Kind, e.CatalogueItemId })
            .ToListAsync(cancellationToken);
        var items = (await catalogue.ByIdsAsync([.. entries.Select(e => e.CatalogueItemId).Distinct()], cancellationToken))
            .Where(i => i.IsActive)
            .ToDictionary(i => i.Id);

        IReadOnlyList<CatalogueItemResponse> List(CatalogueListKind kind) =>
            [.. entries.Where(e => e.Kind == kind).Select(e => items.GetValueOrDefault(e.CatalogueItemId)).OfType<CatalogueItemResponse>()];

        return new CatalogueListsResponse(List(CatalogueListKind.Favourite), List(CatalogueListKind.Recent));
    }

    /// <summary>Favourites an active item. Favouriting it again changes nothing.</summary>
    public async Task<Result> AddFavouriteAsync(Guid userId, Guid itemId, CancellationToken cancellationToken)
    {
        var error = await InTransactionAsync(userId, async ct =>
        {
            if (!await IsActiveItemAsync(itemId, ct))
            {
                return ItemNotFound;
            }

            var favourites = db.CatalogueListEntries.Where(e => e.UserId == userId && e.Kind == CatalogueListKind.Favourite);
            if (await favourites.AnyAsync(e => e.CatalogueItemId == itemId, ct))
            {
                return null;
            }

            if (await favourites.CountAsync(ct) >= CatalogueListRules.MaxFavourites)
            {
                return FavouriteLimit;
            }

            db.CatalogueListEntries.Add(new CatalogueListEntry(userId, CatalogueListKind.Favourite, itemId, time.GetUtcNow()));
            await db.SaveChangesAsync(ct);
            return null;
        }, cancellationToken);
        return error is null ? Result.Success() : error;
    }

    /// <summary>Takes an item off the favourites. Removing one that isn't there changes nothing.</summary>
    public async Task RemoveFavouriteAsync(Guid userId, Guid itemId, CancellationToken cancellationToken) =>
        await db.CatalogueListEntries
            .Where(e => e.UserId == userId && e.Kind == CatalogueListKind.Favourite && e.CatalogueItemId == itemId)
            .ExecuteDeleteAsync(cancellationToken);

    /// <summary>Puts an active item at the top of Recent, and drops the oldest beyond <see cref="CatalogueListRules.MaxRecent"/>.</summary>
    public async Task<Result> TouchRecentAsync(Guid userId, Guid itemId, CancellationToken cancellationToken)
    {
        var error = await InTransactionAsync(userId, async ct =>
        {
            if (!await IsActiveItemAsync(itemId, ct))
            {
                return ItemNotFound;
            }

            var now = time.GetUtcNow();
            var recent = db.CatalogueListEntries.Where(e => e.UserId == userId && e.Kind == CatalogueListKind.Recent);
            var updated = await recent.Where(e => e.CatalogueItemId == itemId).ExecuteUpdateAsync(s => s.SetProperty(e => e.At, now), ct);
            if (updated == 0)
            {
                db.CatalogueListEntries.Add(new CatalogueListEntry(userId, CatalogueListKind.Recent, itemId, now));
                await db.SaveChangesAsync(ct);
            }

            var stale = await recent.OrderByDescending(e => e.At).ThenBy(e => e.CatalogueItemId)
                .Skip(CatalogueListRules.MaxRecent).Select(e => e.CatalogueItemId).ToListAsync(ct);
            if (stale.Count > 0)
            {
                await recent.Where(e => stale.Contains(e.CatalogueItemId)).ExecuteDeleteAsync(ct);
            }

            return null;
        }, cancellationToken);
        return error is null ? Result.Success() : error;
    }

    private Task<bool> IsActiveItemAsync(Guid itemId, CancellationToken cancellationToken) =>
        db.CatalogueItems.AnyAsync(i => i.Id == itemId && i.IsActive, cancellationToken);

    private async Task<AppError?> InTransactionAsync(Guid userId, Func<CancellationToken, Task<AppError?>> work, CancellationToken cancellationToken)
    {
        var strategy = db.Database.CreateExecutionStrategy();
        return await strategy.ExecuteAsync(async ct =>
        {
            db.ChangeTracker.Clear(); // a retried attempt must not save the previous attempt's entry again
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            await AppLocks.AcquireAsync(db, AppLocks.CatalogueLists(userId), ct);
            var error = await work(ct);
            if (error is null)
            {
                await transaction.CommitAsync(ct);
            }

            return error;
        }, cancellationToken);
    }
}
