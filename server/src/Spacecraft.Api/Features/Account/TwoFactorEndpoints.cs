using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Security;
using Spacecraft.Application.Auth;
using Spacecraft.Infrastructure.Auth;

namespace Spacecraft.Api.Features.Account;

/// <summary>
/// An admin's own two-step verification (ADR-105). Reachable without the second step, so an admin can set it up when
/// the admin console starts requiring it. Wrong codes count towards the account lockout.
/// </summary>
public static class TwoFactorEndpoints
{
    public static RouteGroupBuilder MapTwoFactorEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var group = api.MapGroup("/account/two-factor").WithTags("Account")
            .RequireAuthorization(AuthorizationPolicies.AdminAccount)
            .AddEndpointFilter(AuthEndpoints.NoStore);

        group.MapGet("/", Status).Produces<TwoFactorStatusResponse>();
        group.MapPost("/setup", Setup).Produces<TwoFactorSetupResponse>().ProducesProblem(StatusCodes.Status409Conflict);
        group.MapPost("/enable", Enable).Validate<EnableTwoFactorRequest>().Produces<TwoFactorEnabledResponse>()
            .ProducesProblem(StatusCodes.Status409Conflict);
        group.MapPost("/disable", Disable).Validate<DisableTwoFactorRequest>().Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status429TooManyRequests);
        group.MapPost("/recovery-codes", RegenerateCodes).Validate<TwoFactorCodeRequest>().Produces<RecoveryCodesResponse>()
            .ProducesProblem(StatusCodes.Status409Conflict).ProducesProblem(StatusCodes.Status429TooManyRequests);
        return group;
    }

    private static bool SessionVerified(HttpContext http) =>
        http.User.HasClaim(SpacecraftClaims.AuthenticationMethods, SpacecraftClaims.MultiFactor);

    private static async Task<IResult> Status(HttpContext http, TwoFactorService twoFactor, CancellationToken ct) =>
        (await twoFactor.GetStatusAsync(http.UserId(), SessionVerified(http), ct)).ToHttp(s => TypedResults.Ok(s));

    private static async Task<IResult> Setup(HttpContext http, TwoFactorService twoFactor, CancellationToken ct) =>
        (await twoFactor.BeginSetupAsync(http.UserId(), ct)).ToHttp(s => TypedResults.Ok(s));

    private static async Task<IResult> Enable(EnableTwoFactorRequest request, HttpContext http, TwoFactorService twoFactor, CancellationToken ct) =>
        (await twoFactor.EnableAsync(http.UserId(), request, http.ToRequestContext(), ct)).ToHttp(r =>
            TypedResults.Ok(new TwoFactorEnabledResponse(r.Codes, AuthEndpoints.ToClientSession(http, r.Session))));

    private static async Task<IResult> Disable(DisableTwoFactorRequest request, HttpContext http, TwoFactorService twoFactor, CancellationToken ct) =>
        (await twoFactor.DisableAsync(http.UserId(), request, http.ToRequestContext(), ct)).ToHttp(TypedResults.NoContent);

    private static async Task<IResult> RegenerateCodes(TwoFactorCodeRequest request, HttpContext http, TwoFactorService twoFactor, CancellationToken ct) =>
        (await twoFactor.RegenerateRecoveryCodesAsync(http.UserId(), request, http.ToRequestContext(), ct))
            .ToHttp(codes => TypedResults.Ok(new RecoveryCodesResponse(codes)));
}
