using Microsoft.AspNetCore.Mvc;
using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Security;
using Spacecraft.Application.Auth;
using Spacecraft.Infrastructure.Auth;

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
