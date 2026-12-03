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

    /// <summary>
    /// The admin console. With <c>TwoFactor:RequiredForAdmins</c> the session must also have passed two-step
    /// verification. Admins who turned it on always have such sessions: turning it on ends every other session.
    /// </summary>
    public const string Admin = "Admin";

    /// <summary>An admin's own two-step verification settings: a full session and the Admin role, without the second step.</summary>
    public const string AdminAccount = "AdminAccount";

    /// <summary>Only the challenge token from a password sign-in; used only by the second sign-in step (ADR-105).</summary>
    public const string TwoFactorChallenge = "TwoFactorChallenge";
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
            .AddPolicy(AuthorizationPolicies.AdminAccount, policy => policy
                .Combine(fullSession)
                .RequireRole(RoleNames.Admin))
            .AddPolicy(AuthorizationPolicies.TwoFactorChallenge, policy => policy
                .AddAuthenticationSchemes(JwtBearerDefaults.AuthenticationScheme)
                .RequireAuthenticatedUser()
                .RequireClaim(SpacecraftClaims.Scope, SpacecraftClaims.TwoFactorScope));

        // Built from configuration, so the second-step requirement can be switched on per environment.
        services.AddOptions<AuthorizationOptions>().Configure<IOptions<TwoFactorSettings>>((options, twoFactor) =>
            options.AddPolicy(AuthorizationPolicies.Admin, policy =>
            {
                policy.Combine(fullSession).RequireRole(RoleNames.Admin);
                if (twoFactor.Value.RequiredForAdmins)
                {
                    policy.RequireClaim(SpacecraftClaims.AuthenticationMethods, SpacecraftClaims.MultiFactor);
                }
            }));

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

        // A forced password change comes after the second step, so a challenge token is valid either way.
        var scope = principal.FindFirst(SpacecraftClaims.Scope)?.Value;
        var valid = state is not null
            && state.Status == UserStatus.Active
            && SecurityStampHash.Matches(principal.FindFirst(SpacecraftClaims.SecurityStamp)?.Value, state.SecurityStamp)
            && scope switch
            {
                SpacecraftClaims.PasswordChangeScope => state.MustChangePassword,
                SpacecraftClaims.TwoFactorScope => true,

                // Normal sessions; any other scope is refused by the policies, which accept only known scopes.
                _ => !state.MustChangePassword,
            };

        if (!valid)
        {
            context.Fail("The session is no longer valid.");
        }
    }
}
