using System.Net;
using System.Net.Http.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.IntegrationTests.Auth;

[Collection(DatabaseTests.Name)]
public sealed class SessionTests(SqlServerFixture db)
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;
    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task Web_sign_in_sets_a_locked_down_refresh_cookie_and_keeps_the_token_out_of_the_body()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        using var web = new BrowserClient(Factory);

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/login", new LoginRequest(account.Email, account.Password, ClientType.Web));

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.ReadAsync<LoginResponse>()).Session!.RefreshToken.Should().BeNull();
        var cookie = web.SetCookieFor(RefreshCookie.Name)!.ToLowerInvariant();
        cookie.Should().Contain("httponly").And.Contain("secure").And.Contain("samesite=strict").And.Contain("path=/api/v1/auth");
        var hint = web.SetCookieFor(RefreshCookie.HintName)!.ToLowerInvariant();
        hint.Should().StartWith(RefreshCookie.HintName.ToLowerInvariant() + "=1;").And.NotContain("httponly").And.Contain("secure");
    }

    [Fact]
    public async Task Web_refresh_requires_the_antiforgery_token()
    {
        using var web = await SignedInWebClientAsync();

        using var withoutToken = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh");
        withoutToken.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await withoutToken.ReadProblemAsync()).GetProperty("code").GetString().Should().Be("csrf_failed");

        await web.PrimeCsrfAsync();
        using var withToken = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true);
        withToken.StatusCode.Should().Be(HttpStatusCode.OK);
        web.SetCookieFor(RefreshCookie.Name).Should().NotBeNull("the refresh token rotates on every use");
    }

    [Fact]
    public async Task Web_refresh_from_a_foreign_origin_is_refused()
    {
        using var web = await SignedInWebClientAsync();
        await web.PrimeCsrfAsync();

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true, origin: "https://evil.example");

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [Fact]
    public async Task A_stray_bearer_token_does_not_break_the_cookie_refresh()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        using var web = new BrowserClient(Factory);
        await web.PrimeCsrfAsync();
        using var login = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/login", new LoginRequest(account.Email, account.Password, ClientType.Web));
        login.StatusCode.Should().Be(HttpStatusCode.OK);
        var accessToken = (await login.ReadAsync<LoginResponse>()).Session!.AccessToken;

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true, bearer: accessToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_web_refresh_token_is_not_accepted_through_the_mobile_channel()
    {
        using var web = await SignedInWebClientAsync();
        var cookieToken = web.Cookies[RefreshCookie.Name];

        using var response = await Factory.CreateClient().PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(cookieToken), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Mobile_refresh_rotates_the_token()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var first = await TestAccounts.LoginMobileAsync(client, account);

        using var refreshed = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(first.RefreshToken), _ct);

        refreshed.StatusCode.Should().Be(HttpStatusCode.OK);
        var second = await refreshed.ReadAsync<AuthSession>();
        second.RefreshToken.Should().NotBeNullOrEmpty().And.NotBe(first.RefreshToken);
        second.AccessToken.Should().NotBe(first.AccessToken);
    }

    [Fact]
    public async Task Reusing_a_rotated_token_revokes_the_whole_family_and_kills_access_tokens()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var first = await TestAccounts.LoginMobileAsync(client, account);
        using var rotate = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(first.RefreshToken), _ct);
        var second = await rotate.ReadAsync<AuthSession>();

        // An attacker replays the old token.
        using var replay = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(first.RefreshToken), _ct);
        replay.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        // The legitimate holder's newer token is revoked too, and so are outstanding access tokens.
        using var legit = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(second.RefreshToken), _ct);
        legit.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        using var account2 = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", second.AccessToken);
        account2.StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        await using var scope = Factory.Services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AppDbContext>();
        (await context.RefreshTokens.Where(t => t.UserId == account.Id).ToListAsync(_ct))
            .Should().OnlyContain(t => t.RevokedAt != null);
        (await context.AuditLogs.AnyAsync(a => a.ActorUserId == account.Id && a.Action == AuditActions.RefreshTokenReuse, _ct))
            .Should().BeTrue();
    }

    [Fact]
    public async Task Tokens_are_stored_hashed()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var session = await TestAccounts.LoginMobileAsync(Factory.CreateClient(), account);

        await using var scope = Factory.Services.CreateAsyncScope();
        var stored = await scope.ServiceProvider.GetRequiredService<AppDbContext>().RefreshTokens
            .SingleAsync(t => t.UserId == account.Id, _ct);
        RefreshTokenCodec.TryHash(session.RefreshToken, out var hash).Should().BeTrue();
        stored.TokenHash.Should().Equal(hash);
        Convert.ToBase64String(stored.TokenHash).Should().NotBe(session.RefreshToken);
    }

    [Fact]
    public async Task Expired_refresh_tokens_are_refused()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);
        await using (var scope = Factory.Services.CreateAsyncScope())
        {
            await scope.ServiceProvider.GetRequiredService<AppDbContext>().RefreshTokens
                .Where(t => t.UserId == account.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(t => t.ExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1)), _ct);
        }

        using var response = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(session.RefreshToken), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("not-a-token")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")]
    public async Task Malformed_or_unknown_refresh_tokens_are_refused(string? token)
    {
        using var response = await Factory.CreateClient().PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(token), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Mobile_logout_revokes_the_session_and_is_idempotent()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);

        using var logout = await client.PostAsJsonAsync("/api/v1/auth/logout", new RefreshRequest(session.RefreshToken), _ct);
        using var again = await client.PostAsJsonAsync("/api/v1/auth/logout", new RefreshRequest(session.RefreshToken), _ct);
        using var refresh = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(session.RefreshToken), _ct);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        again.StatusCode.Should().Be(HttpStatusCode.NoContent);
        refresh.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task Web_logout_clears_the_cookie_and_revokes_the_session()
    {
        using var web = await SignedInWebClientAsync();
        var token = web.Cookies[RefreshCookie.Name];
        await web.PrimeCsrfAsync();

        using var logout = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/logout", withXsrf: true);

        logout.StatusCode.Should().Be(HttpStatusCode.NoContent);
        web.Cookies.Should().NotContainKey(RefreshCookie.Name).And.NotContainKey(RefreshCookie.HintName);
        await using var scope = Factory.Services.CreateAsyncScope();
        RefreshTokenCodec.TryHash(token, out var hash).Should().BeTrue();
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().RefreshTokens.SingleAsync(t => t.TokenHash == hash, _ct))
            .RevokedReason.Should().Be(RefreshTokenRevocationReason.Logout);
    }

    [Fact]
    public async Task A_web_session_lasts_15_minutes_without_use_and_each_refresh_renews_it()
    {
        using var web = await SignedInWebClientAsync();
        await AssertWebLifetimeAsync(web);

        await web.PrimeCsrfAsync();
        using var refresh = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true);

        refresh.StatusCode.Should().Be(HttpStatusCode.OK);
        await AssertWebLifetimeAsync(web);
    }

    [Fact]
    public async Task An_abandoned_web_session_cannot_be_resumed()
    {
        using var web = await SignedInWebClientAsync();
        await web.PrimeCsrfAsync();
        await AgeAsync(web.Cookies[RefreshCookie.Name], TimeSpan.FromMinutes(16));

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        web.Cookies.Should().NotContainKey(RefreshCookie.Name).And.NotContainKey(RefreshCookie.HintName);
    }

    [Fact]
    public async Task A_web_session_used_just_inside_the_window_carries_on()
    {
        using var web = await SignedInWebClientAsync();
        await web.PrimeCsrfAsync();
        await AgeAsync(web.Cookies[RefreshCookie.Name], TimeSpan.FromMinutes(14));

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [Fact]
    public async Task A_web_token_issued_under_the_old_14_day_window_is_held_to_the_new_one()
    {
        using var web = await SignedInWebClientAsync();
        await web.PrimeCsrfAsync();
        await AgeAsync(web.Cookies[RefreshCookie.Name], TimeSpan.FromMinutes(16), expiresIn: TimeSpan.FromDays(13));

        using var response = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/refresh", withXsrf: true);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task A_mobile_session_keeps_its_14_days()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var first = await TestAccounts.LoginMobileAsync(client, account);
        var issued = await StoredAsync(first.RefreshToken);
        (issued.ExpiresAt - issued.CreatedAt).Should().Be(TimeSpan.FromDays(14));
        (issued.FamilyExpiresAt - issued.CreatedAt).Should().Be(TimeSpan.FromDays(30));
        await AgeAsync(first.RefreshToken!, TimeSpan.FromDays(13));

        using var response = await client.PostAsJsonAsync("/api/v1/auth/refresh", new RefreshRequest(first.RefreshToken), _ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var next = await StoredAsync((await response.ReadAsync<AuthSession>()).RefreshToken);
        (next.ExpiresAt - next.CreatedAt).Should().Be(TimeSpan.FromDays(14));
    }

    private async Task AssertWebLifetimeAsync(BrowserClient web)
    {
        foreach (var name in new[] { RefreshCookie.Name, RefreshCookie.HintName })
        {
            var maxAge = web.SetCookieFor(name)!.Split("; ").Single(p => p.StartsWith("max-age=", StringComparison.OrdinalIgnoreCase));
            int.Parse(maxAge.Split('=')[1], System.Globalization.CultureInfo.InvariantCulture).Should().BeInRange(880, 900);
        }

        var stored = await StoredAsync(web.Cookies[RefreshCookie.Name]);
        (stored.ExpiresAt - stored.CreatedAt).Should().Be(TimeSpan.FromMinutes(15));
        stored.FamilyExpiresAt.Should().BeCloseTo(DateTimeOffset.UtcNow.AddDays(30), TimeSpan.FromMinutes(1));
    }

    private async Task<RefreshToken> StoredAsync(string? token)
    {
        RefreshTokenCodec.TryHash(token, out var hash).Should().BeTrue();
        await using var scope = Factory.Services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<AppDbContext>().RefreshTokens.AsNoTracking()
            .SingleAsync(t => t.TokenHash == hash, _ct);
    }

    /// <summary>Moves a token's life into the past, as if it had been issued that long ago.</summary>
    private async Task AgeAsync(string token, TimeSpan age, TimeSpan? expiresIn = null)
    {
        var stored = await StoredAsync(token);
        var expiresAt = expiresIn is { } left ? DateTimeOffset.UtcNow + left : stored.ExpiresAt - age;
        await using var scope = Factory.Services.CreateAsyncScope();
        (await scope.ServiceProvider.GetRequiredService<AppDbContext>().RefreshTokens
            .Where(t => t.Id == stored.Id)
            .ExecuteUpdateAsync(
                s => s.SetProperty(t => t.CreatedAt, stored.CreatedAt - age).SetProperty(t => t.ExpiresAt, expiresAt), _ct))
            .Should().Be(1);
    }

    private async Task<BrowserClient> SignedInWebClientAsync()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var web = new BrowserClient(Factory);
        using var login = await web.SendAsync(HttpMethod.Post, "/api/v1/auth/login", new LoginRequest(account.Email, account.Password, ClientType.Web));
        login.StatusCode.Should().Be(HttpStatusCode.OK);
        web.Cookies.Should().ContainKey(RefreshCookie.Name);
        return web;
    }
}
