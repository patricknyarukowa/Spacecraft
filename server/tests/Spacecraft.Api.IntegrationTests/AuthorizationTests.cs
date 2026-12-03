using System.Net;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed class AuthorizationTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    /// <summary>
    /// Every endpoint that is reachable anonymously must be listed here deliberately (ADR-007).
    /// Adding a public endpoint without updating this list fails the build.
    /// </summary>
    private static readonly HashSet<string> AnonymousAllowList =
    [
        "/health/live",
        "/health/ready",
        "{*path:nonfile}", // SPA fallback (reserved prefixes are re-checked inside the handler)
        "/api/v1/auth/csrf",
        "/api/v1/auth/register",
        "/api/v1/auth/confirm-email",
        "/api/v1/auth/resend-confirmation",
        "/api/v1/auth/login",
        "/api/v1/auth/refresh", // cookie + antiforgery (web) or refresh token in the body (mobile)
        "/api/v1/auth/logout",
        "/api/v1/auth/forgot-password",
        "/api/v1/auth/reset-password",
        "/media/{**key}", // public catalogue assets; private keys need an HMAC signature (ADR-019, ADR-063)
        "/api/v1/legal/privacy-contacts", // the privacy notice's responsible party, from configuration (ADR-104)
    ];

    [Fact]
    public void Every_endpoint_is_protected_unless_explicitly_allow_listed()
    {
        var endpoints = factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>();

        var anonymous = endpoints
            .Where(e => e.Metadata.GetMetadata<IAllowAnonymous>() is not null)
            .Select(e => e.RoutePattern.RawText!)
            .ToList();

        anonymous.Should().OnlyContain(pattern => AnonymousAllowList.Contains(pattern));
    }

    [Fact]
    public void Fallback_policy_requires_an_authenticated_user()
    {
        var options = factory.Services.GetRequiredService<IOptions<AuthorizationOptions>>().Value;

        options.FallbackPolicy.Should().NotBeNull();
        options.FallbackPolicy!.Requirements.Should()
            .Contain(r => r is Microsoft.AspNetCore.Authorization.Infrastructure.DenyAnonymousAuthorizationRequirement);
        options.FallbackPolicy.Requirements.Should()
            .Contain(r => r is Microsoft.AspNetCore.Authorization.Infrastructure.AssertionRequirement, "scoped tokens are refused by default");
        options.GetPolicy("Admin").Should().NotBeNull();
    }

    [Fact]
    public async Task Missing_token_is_rejected() =>
        (await factory.CreateClient().GetAsync("/api/v1/anything", _ct)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Token_signed_with_another_key_is_rejected() =>
        (await SendWithToken(TestTokens.Create(new byte[32]))).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Expired_token_is_rejected() =>
        (await SendWithToken(TestTokens.Create(factory.SigningKey, expires: DateTime.UtcNow.AddMinutes(-5))))
            .StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Token_for_another_audience_is_rejected() =>
        (await SendWithToken(TestTokens.Create(factory.SigningKey, audience: "someone-else")))
            .StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Token_from_another_issuer_is_rejected() =>
        (await SendWithToken(TestTokens.Create(factory.SigningKey, issuer: "https://evil.example")))
            .StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Unsigned_alg_none_token_is_rejected() =>
        (await SendWithToken(TestTokens.CreateUnsigned())).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

    [Fact]
    public async Task Token_using_a_non_pinned_algorithm_is_rejected()
    {
        var key = new byte[64];
        factory.SigningKey.CopyTo(key, 0);
        factory.SigningKey.CopyTo(key, 32);

        var response = await SendWithToken(TestTokens.Create(key, algorithm: SecurityAlgorithms.HmacSha512));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    private async Task<HttpResponseMessage> SendWithToken(string token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/v1/anything");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return await factory.CreateClient().SendAsync(request, _ct);
    }
}
