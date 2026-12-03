using Microsoft.AspNetCore.Identity;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Auth;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>Starts a session: a new refresh family and an access token, both marked when two-step verification was passed.</summary>
public sealed class SessionIssuer(UserManager<AppUser> users, RefreshTokenService refreshTokens, JwtTokenService jwt)
{
    public async Task<IssuedSession> IssueAsync(AppUser user, ClientType client, RequestContext context, bool multiFactor, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(user);
        var refresh = await refreshTokens.StartFamilyAsync(user.Id, client, context, cancellationToken, multiFactor);
        var roles = await users.GetRolesAsync(user);
        var (accessToken, expiresIn) = jwt.CreateAccessToken(user, roles, refresh.FamilyId, multiFactor);
        return new IssuedSession(new AuthSession(accessToken, expiresIn, AuthService.ToAccount(user, roles)), refresh, client);
    }
}
