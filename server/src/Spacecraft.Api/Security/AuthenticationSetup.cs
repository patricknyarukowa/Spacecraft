using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Auth;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Persistence;

namespace Spacecraft.Api.Security;

public static class AuthorizationPolicies
{
    /// <summary>A normal signed-in session. This is the fallback policy, so it applies to every endpoint by default.</summary>
    public const string FullSession = "FullSession";

    /// <summary>A full session or a password-change token; used only by change-password.</summary>
    public const string PasswordChange = "PasswordChange";

    public const string Admin = "Admin";
}

public static class AuthenticationSetup
{
    /// <summary>
    /// JWT bearer validation and deny-by-default authorization (ADR-007). The fallback policy requires a
    /// full session, so password-change tokens are refused everywhere except the one endpoint that opts in.
    /// After signature and lifetime checks, every token's security stamp and the user's status are checked
    /// against a 30-second cache, so password changes, sign-out-everywhere and deactivation revoke tokens (ADR-015).
    /// </summary>
    public static IServiceCollection AddSpacecraftAuth(this IServiceCollection services)
    {
        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer();
        services.AddOptions<JwtBearerOptions>(JwtBearerDefaults.AuthenticationScheme)
            .Configure<IOptions<JwtSettings>, JwtTokenService>((options, jwt, tokens) =>
            {
                var settings = jwt.Value;
                options.MapInboundClaims = false;
                options.RequireHttpsMetadata = true;
                options.TokenValidationParameters = new TokenValidationParameters
                {
                    ValidateIssuer = true,
                    ValidIssuer = settings.Issuer,
                    ValidateAudience = true,
                    ValidAudience = settings.Audience,
                    ValidateLifetime = true,
                    RequireExpirationTime = true,
                    RequireSignedTokens = true,
                    ValidateIssuerSigningKey = true,
                    IssuerSigningKey = tokens.SigningKey,
                    ValidAlgorithms = [SecurityAlgorithms.HmacSha256],
                    ClockSkew = TimeSpan.FromSeconds(30),
                    NameClaimType = SpacecraftClaims.Subject,
                    RoleClaimType = SpacecraftClaims.Role,
                };
                options.Events = new JwtBearerEvents { OnTokenValidated = ValidateSessionAsync };
            });

        var fullSession = new AuthorizationPolicyBuilder(JwtBearerDefaults.AuthenticationScheme)
            .RequireAuthenticatedUser()
            .RequireAssertion(ctx => !ctx.User.HasClaim(c => c.Type == SpacecraftClaims.Scope))
            .Build();

        services.AddAuthorizationBuilder()
            .SetFallbackPolicy(fullSession)
            .AddPolicy(AuthorizationPolicies.FullSession, fullSession)
            .AddPolicy(AuthorizationPolicies.PasswordChange, policy => policy
                .AddAuthenticationSchemes(JwtBearerDefaults.AuthenticationScheme)
                .RequireAuthenticatedUser()
                .RequireAssertion(ctx =>
                    !ctx.User.HasClaim(c => c.Type == SpacecraftClaims.Scope)
                    || ctx.User.HasClaim(SpacecraftClaims.Scope, SpacecraftClaims.PasswordChangeScope)))
            .AddPolicy(AuthorizationPolicies.Admin, policy => policy
                .Combine(fullSession)
                .RequireRole(RoleNames.Admin));

        return services;
    }

    private static async Task ValidateSessionAsync(TokenValidatedContext context)
    {
        var principal = context.Principal;
        if (!Guid.TryParse(principal?.FindFirst(SpacecraftClaims.Subject)?.Value, out var userId))
        {
            context.Fail("The token has no valid subject.");
            return;
        }

        var services = context.HttpContext.RequestServices;
        var state = await services.GetRequiredService<UserSessionCache>()
            .GetAsync(userId, services.GetRequiredService<AppDbContext>(), context.HttpContext.RequestAborted);

        var isPasswordChangeToken = principal!.HasClaim(SpacecraftClaims.Scope, SpacecraftClaims.PasswordChangeScope);
        var valid = state is not null
            && state.Status == UserStatus.Active
            && SecurityStampHash.Matches(principal.FindFirst(SpacecraftClaims.SecurityStamp)?.Value, state.SecurityStamp)
            && (isPasswordChangeToken ? state.MustChangePassword : !state.MustChangePassword);

        if (!valid)
        {
            context.Fail("The session is no longer valid.");
        }
    }
}
