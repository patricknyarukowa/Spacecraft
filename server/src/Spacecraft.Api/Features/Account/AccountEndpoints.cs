using Microsoft.AspNetCore.Mvc;
using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Security;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Catalogue;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Catalogue;

namespace Spacecraft.Api.Features.Account;

/// <summary>Self-service account endpoints. All require a full session (the fallback policy).</summary>
public static class AccountEndpoints
{
    public static RouteGroupBuilder MapAccountEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var account = api.MapGroup("/account").WithTags("Account").AddEndpointFilter(AuthEndpoints.NoStore);

        account.MapGet("/", Get).Produces<AccountResponse>();
        account.MapPut("/", Update).Validate<UpdateProfileRequest>().Produces<AccountResponse>();
        account.MapPost("/photo-consent", PhotoConsent).Validate<PhotoConsentRequest>().Produces<AccountResponse>();
        account.MapDelete("/photo-consent", WithdrawPhotoConsent).Produces<AccountResponse>();
        account.MapPost("/privacy-notice", AcceptPrivacyNotice).Validate<PrivacyNoticeRequest>().Produces<AccountResponse>();
        // My items (ADR-129): the caller's own lists only; the item id names a catalogue item, never a user.
        var lists = account.MapGroup("/catalogue-lists");
        lists.MapGet("/", GetCatalogueLists).Produces<CatalogueListsResponse>();
        lists.MapPut("/favourites/{itemId:guid}", AddFavourite).Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        lists.MapDelete("/favourites/{itemId:guid}", RemoveFavourite).Produces(StatusCodes.Status204NoContent);
        lists.MapPut("/recent/{itemId:guid}", TouchRecent).Produces(StatusCodes.Status204NoContent).ProducesProblem(StatusCodes.Status404NotFound);

        account.MapPost("/logout-everywhere", LogoutEverywhere).Produces(StatusCodes.Status204NoContent);
        account.MapDelete("/", Delete).RequireRateLimiting(RateLimitPolicies.AccountDelete).Validate<DeleteAccountRequest>()
            .Produces<AcceptedResponse>(StatusCodes.Status202Accepted).ProducesProblem(StatusCodes.Status409Conflict);

        return account;
    }

    private static async Task<IResult> Get(HttpContext http, AccountService accounts) =>
        (await accounts.GetAsync(http.UserId())).ToHttp(a => TypedResults.Ok(a));

    private static async Task<IResult> Update(UpdateProfileRequest request, HttpContext http, AccountService accounts) =>
        (await accounts.UpdateProfileAsync(http.UserId(), request)).ToHttp(a => TypedResults.Ok(a));

    private static async Task<IResult> PhotoConsent(PhotoConsentRequest request, HttpContext http, AccountService accounts, CancellationToken ct) =>
        (await accounts.RecordPhotoConsentAsync(http.UserId(), request, http.ToRequestContext(), ct)).ToHttp(a => TypedResults.Ok(a));

    private static async Task<IResult> WithdrawPhotoConsent(HttpContext http, AccountService accounts, CancellationToken ct) =>
        (await accounts.WithdrawPhotoConsentAsync(http.UserId(), http.ToRequestContext(), ct)).ToHttp(a => TypedResults.Ok(a));

    private static async Task<IResult> AcceptPrivacyNotice(PrivacyNoticeRequest request, HttpContext http, AccountService accounts, CancellationToken ct) =>
        (await accounts.AcceptPrivacyNoticeAsync(http.UserId(), request, http.ToRequestContext(), ct)).ToHttp(a => TypedResults.Ok(a));

    private static async Task<IResult> GetCatalogueLists(HttpContext http, CatalogueListService lists, CancellationToken ct) =>
        TypedResults.Ok(await lists.GetAsync(http.UserId(), ct));

    private static async Task<IResult> AddFavourite(Guid itemId, HttpContext http, CatalogueListService lists, CancellationToken ct) =>
        (await lists.AddFavouriteAsync(http.UserId(), itemId, ct)).ToHttp(() => TypedResults.NoContent());

    private static async Task<IResult> RemoveFavourite(Guid itemId, HttpContext http, CatalogueListService lists, CancellationToken ct)
    {
        await lists.RemoveFavouriteAsync(http.UserId(), itemId, ct);
        return TypedResults.NoContent();
    }

    private static async Task<IResult> TouchRecent(Guid itemId, HttpContext http, CatalogueListService lists, CancellationToken ct) =>
        (await lists.TouchRecentAsync(http.UserId(), itemId, ct)).ToHttp(() => TypedResults.NoContent());

    private static async Task<IResult> LogoutEverywhere(HttpContext http, AccountService accounts, CancellationToken ct)
    {
        var result = await accounts.LogoutEverywhereAsync(http.UserId(), http.ToRequestContext(), ct);
        return result.ToHttp(() =>
        {
            RefreshCookie.Clear(http.Response);
            return TypedResults.NoContent();
        });
    }

    private static async Task<IResult> Delete([FromBody] DeleteAccountRequest request, HttpContext http, AccountService accounts, CancellationToken ct)
    {
        var result = await accounts.DeleteAsync(http.UserId(), request, http.ToRequestContext(), ct);
        return result.ToHttp(() =>
        {
            RefreshCookie.Clear(http.Response);
            return TypedResults.Accepted((string?)null, new AcceptedResponse("Your account and all of its data have been deleted."));
        });
    }
}
