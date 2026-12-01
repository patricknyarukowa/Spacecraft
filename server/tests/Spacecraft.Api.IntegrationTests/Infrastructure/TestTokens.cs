using System.Security.Claims;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>Mints JWTs for tests. Phase 2 replaces most uses with real login flows.</summary>
internal static class TestTokens
{
    public static string Create(
        byte[] key,
        string issuer = ApiFactory.Issuer,
        string audience = ApiFactory.Audience,
        DateTime? expires = null,
        string algorithm = SecurityAlgorithms.HmacSha256,
        params string[] roles)
    {
        var now = DateTime.UtcNow;
        var claims = new List<Claim> { new("sub", Guid.CreateVersion7().ToString()) };
        claims.AddRange(roles.Select(r => new Claim("role", r)));

        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = issuer,
            Audience = audience,
            Subject = new ClaimsIdentity(claims),
            NotBefore = (expires ?? now.AddMinutes(10)) < now ? now.AddMinutes(-20) : now.AddSeconds(-5),
            IssuedAt = (expires ?? now.AddMinutes(10)) < now ? now.AddMinutes(-20) : now.AddSeconds(-5),
            Expires = expires ?? now.AddMinutes(10),
            SigningCredentials = new SigningCredentials(new SymmetricSecurityKey(key), algorithm),
        };

        return new JsonWebTokenHandler().CreateToken(descriptor);
    }

    /// <summary>An unsigned token ("alg": "none"), which must always be rejected.</summary>
    public static string CreateUnsigned()
    {
        static string B64(string s) => Base64UrlEncoder.Encode(s);
        var exp = DateTimeOffset.UtcNow.AddMinutes(10).ToUnixTimeSeconds();
        return $"{B64("{\"alg\":\"none\",\"typ\":\"JWT\"}")}.{B64($"{{\"sub\":\"x\",\"iss\":\"{ApiFactory.Issuer}\",\"aud\":\"{ApiFactory.Audience}\",\"exp\":{exp}}}")}.";
    }
}
