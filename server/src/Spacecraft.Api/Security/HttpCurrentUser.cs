using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Auth;

namespace Spacecraft.Api.Security;

/// <summary>
/// The current user for the ownership query filters: the <c>sub</c> claim of a validated access token. Requests without
/// one (anonymous, or outside a request) have no user, so owner-filtered queries return nothing.
/// </summary>
public sealed class HttpCurrentUser(IHttpContextAccessor accessor) : ICurrentUser
{
    public Guid? UserId =>
        accessor.HttpContext?.User is { Identity.IsAuthenticated: true } user
        && Guid.TryParse(user.FindFirst(SpacecraftClaims.Subject)?.Value, out var id)
            ? id
            : null;
}
