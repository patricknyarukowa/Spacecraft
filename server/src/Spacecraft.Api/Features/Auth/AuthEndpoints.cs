using System.Security.Claims;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Common;
using Spacecraft.Api.Security;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Api.Features.Auth;

/// <summary>
/// The web refresh-token cookie (PLAN section 4.3): HttpOnly, Secure, SameSite=Strict, and scoped to the auth
/// endpoints so it is never sent anywhere else. The <c>__Secure-</c> prefix makes browsers refuse it over plain HTTP.
/// </summary>
public static class RefreshCookie
{
    public const string Name = "__Secure-sc_rt";
    public const string Path = "/api/v1/auth";

    /// <summary>
    /// A readable companion cookie with no secret in it ("1"), sharing the refresh cookie's lifetime. It only tells
    /// the SPA that a silent refresh is worth trying, so anonymous visitors make no doomed refresh calls.
    /// </summary>
    public const string HintName = "__Secure-sc_session";

    public static string? Read(HttpRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return request.Cookies[Name];
    }

    public static void Set(HttpResponse response, IssuedRefreshToken token)
    {
        ArgumentNullException.ThrowIfNull(response);
        ArgumentNullException.ThrowIfNull(token);
        // Max-Age as well as Expires: with a window of minutes, a device whose clock is wrong would drop the cookie.
        var time = response.HttpContext.RequestServices.GetRequiredService<TimeProvider>();
        var maxAge = token.ExpiresAt - time.GetUtcNow();
        var cookie = Options(token.ExpiresAt);
        var hint = HintOptions(token.ExpiresAt);
        cookie.MaxAge = maxAge;
        hint.MaxAge = maxAge;
        response.Cookies.Append(Name, token.Token, cookie);
        response.Cookies.Append(HintName, "1", hint);
    }

    public static void Clear(HttpResponse response)
    {
        ArgumentNullException.ThrowIfNull(response);
        response.Cookies.Delete(Name, Options(expires: null));
        response.Cookies.Delete(HintName, HintOptions(expires: null));
    }

    private static CookieOptions HintOptions(DateTimeOffset? expires) => new()
    {
        HttpOnly = false,
        Secure = true,
        SameSite = SameSiteMode.Strict,
        Path = "/",
        Expires = expires,
        IsEssential = true,
    };

    private static CookieOptions Options(DateTimeOffset? expires) => new()
    {
        HttpOnly = true,
        Secure = true,
        SameSite = SameSiteMode.Strict,
        Path = Path,
        Expires = expires,
        IsEssential = true,
    };
}

/// <summary>
/// CSRF defence for the two endpoints where a cookie is the credential (ADR-014): the Origin header, when
/// present, must be the app's own origin, and the antiforgery token pair (cookie plus X-XSRF-TOKEN header)
/// must validate.
/// </summary>
internal static class CookieRequestGuard
{
    public static async Task<bool> IsTrustedAsync(HttpContext http, IAntiforgery antiforgery, AppSettings app)
    {
        var origin = http.Request.Headers.Origin.ToString();
        if (!string.IsNullOrEmpty(origin))
        {
            var self = $"{http.Request.Scheme}://{http.Request.Host}";
            if (!string.Equals(origin, app.PublicOrigin, StringComparison.OrdinalIgnoreCase)
                && !string.Equals(origin, self, StringComparison.OrdinalIgnoreCase))
            {
                return false;
            }
        }

        try
        {
            await antiforgery.ValidateRequestAsync(http);
            return true;
        }
        catch (AntiforgeryValidationException)
        {
            return false;
        }
    }

    /// <summary>
    /// Antiforgery tokens are bound to the current identity. These endpoints are anonymous, so any bearer
    /// token a client sends alongside is ignored rather than allowed to break token validation.
    /// </summary>
    public static void UseAnonymousIdentity(HttpContext http) => http.User = new ClaimsPrincipal(new ClaimsIdentity());
}

public static class AuthEndpoints
{
    private const string XsrfCookieName = "XSRF-TOKEN";

    public static RouteGroupBuilder MapAuthEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var auth = api.MapGroup("/auth").WithTags("Auth").AddEndpointFilter(NoStore);

        auth.MapGet("/csrf", Csrf).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.AnonymousAuth);

        auth.MapPost("/register", Register).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.Register)
            .Validate<RegisterRequest>().Produces<AcceptedResponse>(StatusCodes.Status202Accepted);
        auth.MapPost("/confirm-email", ConfirmEmail).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.AnonymousAuth)
            .Validate<ConfirmEmailRequest>().Produces(StatusCodes.Status204NoContent);
        auth.MapPost("/resend-confirmation", ResendConfirmation).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.EmailActions)
            .Validate<EmailRequest>().Produces<AcceptedResponse>(StatusCodes.Status202Accepted);

        auth.MapPost("/login", Login).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.Login)
            .Validate<LoginRequest>().Produces<LoginResponse>()
            .ProducesProblem(StatusCodes.Status401Unauthorized).ProducesProblem(StatusCodes.Status403Forbidden);
        auth.MapPost("/login/two-factor", LoginTwoFactor).RequireAuthorization(AuthorizationPolicies.TwoFactorChallenge)
            .RequireRateLimiting(RateLimitPolicies.Login).Validate<TwoFactorLoginRequest>().Produces<LoginResponse>()
            .ProducesProblem(StatusCodes.Status400BadRequest).ProducesProblem(StatusCodes.Status429TooManyRequests);
        // The body is optional (web sends none) and read by hand: [FromBody] or Accepts() metadata adds a content-type
        // route constraint, and a body-less POST would then miss the endpoint and fall through to the SPA fallback.
        // WithOptionalJsonBody documents the body in OpenAPI without adding routing metadata.
        auth.MapPost("/refresh", Refresh).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.AnonymousAuth)
            .WithOptionalJsonBody<RouteHandlerBuilder, RefreshRequest>().Produces<AuthSession>();
        auth.MapPost("/logout", Logout).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.AnonymousAuth)
            .WithOptionalJsonBody<RouteHandlerBuilder, RefreshRequest>().Produces(StatusCodes.Status204NoContent);

        auth.MapPost("/forgot-password", ForgotPassword).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.EmailActions)
            .Validate<EmailRequest>().Produces<AcceptedResponse>(StatusCodes.Status202Accepted);
        auth.MapPost("/reset-password", ResetPassword).AllowAnonymous().RequireRateLimiting(RateLimitPolicies.AnonymousAuth)
            .Validate<ResetPasswordRequest>().Produces(StatusCodes.Status204NoContent);
        auth.MapPost("/change-password", ChangePassword).RequireAuthorization(AuthorizationPolicies.PasswordChange)
            .Validate<ChangePasswordRequest>().Produces<AuthSession>();

        return auth;
    }

    /// <summary>Every auth and account response contains or affects credentials, so none may be cached.</summary>
    internal static async ValueTask<object?> NoStore(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        context.HttpContext.Response.Headers.CacheControl = "no-store";
        return await next(context);
    }

    /// <summary>Issues the antiforgery cookie and the JS-readable XSRF-TOKEN cookie that Angular echoes as X-XSRF-TOKEN.</summary>
    private static NoContent Csrf(HttpContext http, IAntiforgery antiforgery)
    {
        CookieRequestGuard.UseAnonymousIdentity(http);
        var tokens = antiforgery.GetAndStoreTokens(http);
        http.Response.Cookies.Append(XsrfCookieName, tokens.RequestToken!, new CookieOptions
        {
            HttpOnly = false,
            Secure = true,
            SameSite = SameSiteMode.Strict,
            Path = "/",
            IsEssential = true,
        });
        return TypedResults.NoContent();
    }

    private static async Task<IResult> Register(RegisterRequest request, AuthService auth, CancellationToken ct) =>
        (await auth.RegisterAsync(request, ct)).ToHttp(() => Accepted(AuthMessages.RegistrationAccepted));

    private static async Task<IResult> ConfirmEmail(ConfirmEmailRequest request, AuthService auth) =>
        (await auth.ConfirmEmailAsync(request)).ToHttp(TypedResults.NoContent);

    private static async Task<IResult> ResendConfirmation(EmailRequest request, AuthService auth, CancellationToken ct) =>
        (await auth.ResendConfirmationAsync(request, ct)).ToHttp(() => Accepted(AuthMessages.ConfirmationResent));

    private static async Task<IResult> Login(LoginRequest request, HttpContext http, AuthService auth, CancellationToken ct) =>
        ToLoginResponse(http, await auth.LoginAsync(request, http.ToRequestContext(), ct));

    private static async Task<IResult> LoginTwoFactor(TwoFactorLoginRequest request, HttpContext http, AuthService auth, CancellationToken ct) =>
        ToLoginResponse(http, await auth.CompleteTwoFactorAsync(http.UserId(), request, http.ToRequestContext(), ct));

    private static IResult ToLoginResponse(HttpContext http, Result<LoginOutcome> result) =>
        result.ToHttp(outcome => outcome.Session is { } session
            ? TypedResults.Ok(new LoginResponse(ToClientSession(http, session), null))
            : TypedResults.Ok(new LoginResponse(null, outcome.PasswordChange, outcome.TwoFactor)));

    /// <summary>Web: the cookie is the credential and must pass the CSRF guard. Mobile: the token is in the body.</summary>
    private static async Task<IResult> Refresh(
        HttpContext http,
        AuthService auth,
        IAntiforgery antiforgery,
        IOptions<AppSettings> app,
        CancellationToken ct)
    {
        CookieRequestGuard.UseAnonymousIdentity(http);
        var cookie = RefreshCookie.Read(http.Request);
        var body = cookie is null ? await ReadOptionalBodyAsync(http, ct) : null;
        Result<IssuedSession> result;
        if (cookie is not null)
        {
            if (!await CookieRequestGuard.IsTrustedAsync(http, antiforgery, app.Value))
            {
                return CsrfFailed();
            }

            result = await auth.RefreshAsync(cookie, ClientType.Web, http.ToRequestContext(), ct);
            if (!result.IsSuccess)
            {
                RefreshCookie.Clear(http.Response);
            }
        }
        else
        {
            result = await auth.RefreshAsync(body?.RefreshToken, ClientType.Mobile, http.ToRequestContext(), ct);
        }

        return result.ToHttp(session => TypedResults.Ok(ToClientSession(http, session)));
    }

    /// <summary>Revokes the presented session's family. Idempotent: unknown tokens still get 204.</summary>
    private static async Task<IResult> Logout(
        HttpContext http,
        AuthService auth,
        IAntiforgery antiforgery,
        IOptions<AppSettings> app,
        CancellationToken ct)
    {
        CookieRequestGuard.UseAnonymousIdentity(http);
        var cookie = RefreshCookie.Read(http.Request);
        var body = cookie is null ? await ReadOptionalBodyAsync(http, ct) : null;
        if (cookie is not null)
        {
            if (!await CookieRequestGuard.IsTrustedAsync(http, antiforgery, app.Value))
            {
                return CsrfFailed();
            }

            await auth.LogoutAsync(cookie, ct);
            RefreshCookie.Clear(http.Response);
        }
        else
        {
            await auth.LogoutAsync(body?.RefreshToken, ct);
        }

        return TypedResults.NoContent();
    }

    private static async Task<IResult> ForgotPassword(EmailRequest request, AuthService auth, CancellationToken ct) =>
        (await auth.ForgotPasswordAsync(request, ct)).ToHttp(() => Accepted(AuthMessages.ResetRequested));

    private static async Task<IResult> ResetPassword(ResetPasswordRequest request, HttpContext http, AuthService auth, CancellationToken ct) =>
        (await auth.ResetPasswordAsync(request, http.ToRequestContext(), ct)).ToHttp(TypedResults.NoContent);

    private static async Task<IResult> ChangePassword(ChangePasswordRequest request, HttpContext http, AuthService auth, CancellationToken ct)
    {
        var viaChangeToken = http.User.HasClaim(SpacecraftClaims.Scope, SpacecraftClaims.PasswordChangeScope);
        var multiFactor = http.User.HasClaim(SpacecraftClaims.AuthenticationMethods, SpacecraftClaims.MultiFactor);
        var result = await auth.ChangePasswordAsync(http.UserId(), viaChangeToken, multiFactor, request, http.ToRequestContext(), ct);
        return result.ToHttp(session => TypedResults.Ok(ToClientSession(http, session)));
    }

    /// <summary>Reads a small optional JSON <see cref="RefreshRequest"/> body; anything else counts as no body.</summary>
    private static async Task<RefreshRequest?> ReadOptionalBodyAsync(HttpContext http, CancellationToken ct)
    {
        if (!http.Request.HasJsonContentType() || http.Request.ContentLength is 0)
        {
            return null;
        }

        try
        {
            var body = await http.Request.ReadFromJsonAsync<RefreshRequest>(ct);
            return body; // any malformed or oversized token is refused by RefreshTokenCodec.TryHash
        }
        catch (System.Text.Json.JsonException)
        {
            return null;
        }
    }

    /// <summary>Web gets the refresh token as a cookie only; mobile gets it in the body for Keystore storage.</summary>
    internal static AuthSession ToClientSession(HttpContext http, IssuedSession issued)
    {
        if (issued.Client == ClientType.Web)
        {
            RefreshCookie.Set(http.Response, issued.RefreshToken);
            return issued.Session;
        }

        return issued.Session with { RefreshToken = issued.RefreshToken.Token };
    }

    private static Accepted<AcceptedResponse> Accepted(string message) => TypedResults.Accepted((string?)null, new AcceptedResponse(message));

    private static IResult CsrfFailed() =>
        AppError.Forbidden("csrf_failed", "The request could not be verified. Reload the page and try again.").ToProblem();
}
