using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;
using Spacecraft.Application.Auth;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>Claim names and values in our access tokens (PLAN section 4.3). No email or name: tokens carry no personal data.</summary>
public static class SpacecraftClaims
{
    public const string Subject = "sub";
    public const string Role = "role";
    public const string SecurityStamp = "sstamp";
    public const string SessionId = "sid";
    public const string Scope = "scope";

    /// <summary>A short-lived token accepted solely by change-password.</summary>
    public const string PasswordChangeScope = "pwd-change";

    /// <summary>A short-lived token accepted solely by the second sign-in step (ADR-105).</summary>
    public const string TwoFactorScope = "2fa";

    /// <summary>Authentication methods (RFC 8176). <see cref="MultiFactor"/> marks a session that passed two-step verification.</summary>
    public const string AuthenticationMethods = "amr";

    public const string MultiFactor = "mfa";
}

/// <summary>Signs access tokens with HS256 (ADR-012). Validation lives in the API's JwtBearer setup and uses <see cref="SigningKey"/>.</summary>
public sealed class JwtTokenService
{
    private readonly JwtSettings _jwt;
    private readonly AuthSettings _auth;
    private readonly TimeProvider _time;
    private readonly JsonWebTokenHandler _handler = new() { SetDefaultTimesOnTokenCreation = false };

    public JwtTokenService(IOptions<JwtSettings> jwt, IOptions<AuthSettings> auth, TimeProvider time)
    {
        _jwt = jwt.Value;
        _auth = auth.Value;
        _time = time;
        SigningKey = CreateSigningKey(_jwt);
    }

    public SymmetricSecurityKey SigningKey { get; }

    /// <summary>Key id derived from the key itself, so a future key rotation can select keys by <c>kid</c>.</summary>
    public static SymmetricSecurityKey CreateSigningKey(JwtSettings settings)
    {
        ArgumentNullException.ThrowIfNull(settings);
        var bytes = settings.SigningKeyBytes();
        return new SymmetricSecurityKey(bytes) { KeyId = Convert.ToHexStringLower(SHA256.HashData(bytes))[..16] };
    }

    /// <returns>The token and its lifetime in seconds.</returns>
    public (string Token, int ExpiresIn) CreateAccessToken(AppUser user, IEnumerable<string> roles, Guid sessionId, bool multiFactor = false)
    {
        ArgumentNullException.ThrowIfNull(user);
        var claims = BaseClaims(user);
        claims.Add(new Claim(SpacecraftClaims.SessionId, sessionId.ToString("D")));
        AddMultiFactor(claims, multiFactor);
        claims.AddRange(roles.Select(r => new Claim(SpacecraftClaims.Role, r)));
        return Create(claims, _auth.AccessTokenLifetime);
    }

    /// <summary>A token good only for change-password. Marked when the sign-in already passed two-step verification.</summary>
    public (string Token, int ExpiresIn) CreatePasswordChangeToken(AppUser user, bool multiFactor = false)
    {
        ArgumentNullException.ThrowIfNull(user);
        var claims = BaseClaims(user);
        claims.Add(new Claim(SpacecraftClaims.Scope, SpacecraftClaims.PasswordChangeScope));
        AddMultiFactor(claims, multiFactor);
        return Create(claims, _auth.PasswordChangeTokenLifetime);
    }

    /// <summary>Proves the password was right; good only for the second sign-in step, for a few minutes.</summary>
    public (string Token, int ExpiresIn) CreateTwoFactorChallengeToken(AppUser user, TimeSpan lifetime)
    {
        ArgumentNullException.ThrowIfNull(user);
        var claims = BaseClaims(user);
        claims.Add(new Claim(SpacecraftClaims.Scope, SpacecraftClaims.TwoFactorScope));
        return Create(claims, lifetime);
    }

    private static void AddMultiFactor(List<Claim> claims, bool multiFactor)
    {
        if (multiFactor)
        {
            claims.Add(new Claim(SpacecraftClaims.AuthenticationMethods, SpacecraftClaims.MultiFactor));
        }
    }

    private static List<Claim> BaseClaims(AppUser user) =>
    [
        new(SpacecraftClaims.Subject, user.Id.ToString("D")),
        new(JwtRegisteredClaimNames.Jti, Guid.NewGuid().ToString("N")),
        new(SpacecraftClaims.SecurityStamp, SecurityStampHash.Compute(user.SecurityStamp
            ?? throw new InvalidOperationException("The user has no security stamp."))),
    ];

    private (string Token, int ExpiresIn) Create(List<Claim> claims, TimeSpan lifetime)
    {
        var now = _time.GetUtcNow().UtcDateTime;
        var descriptor = new SecurityTokenDescriptor
        {
            Issuer = _jwt.Issuer,
            Audience = _jwt.Audience,
            Subject = new ClaimsIdentity(claims),
            IssuedAt = now,
            NotBefore = now,
            Expires = now + lifetime,
            SigningCredentials = new SigningCredentials(SigningKey, SecurityAlgorithms.HmacSha256),
        };

        return (_handler.CreateToken(descriptor), (int)lifetime.TotalSeconds);
    }
}
