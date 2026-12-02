using System.Net;
using System.Security.Claims;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Spacecraft.Api.IntegrationTests.Infrastructure;
using Spacecraft.Application.Auth;

namespace Spacecraft.Api.IntegrationTests.Auth;

/// <summary>A correct signature is not enough: the subject must exist and the security stamp must match (ADR-015).</summary>
[Collection(DatabaseTests.Name)]
public sealed class TokenValidationTests(SqlServerFixture db)
{
    private DatabaseApiFactory Factory => db.Factory;

    [Fact]
    public async Task A_real_session_reaches_routing()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);

        using var known = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", session.AccessToken);
        using var unknown = await TestAccounts.GetWithTokenAsync(client, "/api/v1/no-such-route", session.AccessToken);

        known.StatusCode.Should().Be(HttpStatusCode.OK);
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound, "authenticated callers get a real 404");
    }

    [Fact]
    public async Task A_correctly_signed_token_for_an_unknown_user_is_rejected()
    {
        using var response = await TestAccounts.GetWithTokenAsync(Factory.CreateClient(), "/api/v1/account", TestTokens.Create(Factory.SigningKey));

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task A_correctly_signed_token_with_a_forged_security_stamp_is_rejected()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var forged = Sign(account.Id, SecurityStampHash.Compute("guessed-stamp"));

        using var response = await TestAccounts.GetWithTokenAsync(Factory.CreateClient(), "/api/v1/account", forged);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [Fact]
    public async Task A_token_with_a_foreign_scope_is_refused_by_the_fallback_policy()
    {
        var account = await TestAccounts.CreateAsync(Factory);
        var client = Factory.CreateClient();
        var session = await TestAccounts.LoginMobileAsync(client, account);
        var stamp = new JsonWebToken(session.AccessToken).GetClaim("sstamp").Value;

        using var response = await TestAccounts.GetWithTokenAsync(client, "/api/v1/account", Sign(account.Id, stamp, ("scope", "anything")));

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    private string Sign(Guid userId, string stamp, params (string Type, string Value)[] extra)
    {
        var claims = new List<Claim> { new("sub", userId.ToString("D")), new("sstamp", stamp) };
        claims.AddRange(extra.Select(e => new Claim(e.Type, e.Value)));
        var now = DateTime.UtcNow;
        return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = ApiFactory.Issuer,
            Audience = ApiFactory.Audience,
            Subject = new ClaimsIdentity(claims),
            IssuedAt = now,
            NotBefore = now,
            Expires = now.AddMinutes(5),
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(Factory.SigningKey), SecurityAlgorithms.HmacSha256),
        });
    }
}
