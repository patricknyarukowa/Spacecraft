using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Scalar.AspNetCore;
using Serilog;
using Spacecraft.Api.Configuration;
using Spacecraft.Api.Features.Account;
using Spacecraft.Api.Features.Admin;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Features.Catalogue;
using Spacecraft.Api.Features.Health;
using Spacecraft.Api.Features.Legal;
using Spacecraft.Api.Features.Media;
using Spacecraft.Api.Features.Projects;
using Spacecraft.Api.Features.Reconstructions;
using Spacecraft.Api.Logging;
using Spacecraft.Api.Security;
using Spacecraft.Api.Spa;
using Spacecraft.Application.Auth;
using Spacecraft.Infrastructure;
using Spacecraft.Infrastructure.Catalogue;
using Spacecraft.Infrastructure.Identity;
using Spacecraft.Infrastructure.Persistence;

var builder = WebApplication.CreateBuilder(args);

var generatingOpenApiDocument = Assembly.GetEntryAssembly()?.GetName().Name == "GetDocument.Insider";
if (generatingOpenApiDocument)
{
    // Build-time OpenAPI generation (scripts/gen-api-types.ps1) starts the host without secrets or real config.
    // Placeholder values satisfy startup validation; nothing is persisted, signed or sent.
    builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
    {
        ["Jwt:SigningKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        ["Storage:MediaSigningKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        ["TwoFactor:EncryptionKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
        ["Storage:DeletionWorkerIntervalSeconds"] = "0", // no background database work while generating the document
        ["Maintenance:IntervalMinutes"] = "0",
        ["Seed:Catalogue:Enabled"] = "false",
        ["App:PublicBaseUrl"] = "https://localhost",
        ["Email:Host"] = "localhost",
        ["Email:FromAddress"] = "openapi@localhost.test",
    });
}

builder.WebHost.ConfigureKestrel(kestrel => kestrel.AddServerHeader = false);

// ---- Logging (PLAN §4.11): structured, no secrets; request logging records path templates, not query strings.
builder.Services.AddSerilog((services, logger) => logger
    .ReadFrom.Configuration(builder.Configuration)
    .ReadFrom.Services(services)
    .Enrich.FromLogContext()
    .Enrich.With<SensitiveDataEnricher>());

// ---- Configuration (validated at startup).
builder.Services.AddOptions<CorsSettings>().Bind(builder.Configuration.GetSection(CorsSettings.Section)).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<CorsSettings>, CorsSettingsValidator>();
builder.Services.AddOptions<SpaSettings>().Bind(builder.Configuration.GetSection(SpaSettings.Section));
builder.Services.AddOptions<LegalSettings>().Bind(builder.Configuration.GetSection(LegalSettings.Section)).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<LegalSettings>>(
    new LegalSettingsValidator(allowPlaceholders:
        builder.Environment.IsDevelopment() || builder.Environment.IsEnvironment("Testing") || generatingOpenApiDocument));
builder.Services.AddSingleton<IValidateOptions<Spacecraft.Infrastructure.Reconstructions.ReconstructionSettings>>(
    new Spacecraft.Infrastructure.Reconstructions.ReconstructionSettingsValidator(allowFake:
        builder.Environment.IsDevelopment() || builder.Environment.IsEnvironment("Testing") || generatingOpenApiDocument));
builder.Services.AddOptions<CspSettings>().Bind(builder.Configuration.GetSection(CspSettings.Section)).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<CspSettings>, CspSettingsValidator>();

// ---- Errors: RFC 9457 ProblemDetails everywhere, with a trace id and no stack traces outside Development.
builder.Services.AddProblemDetails(options => options.CustomizeProblemDetails = ctx =>
    ctx.ProblemDetails.Extensions["traceId"] = Activity.Current?.Id ?? ctx.HttpContext.TraceIdentifier);
builder.Services.Configure<ExceptionHandlerOptions>(options => options.SuppressDiagnosticsCallback = RequestLogLevel.ClientAbandoned);

// ---- JSON: enums as camelCase strings ("web", "mobile") in requests, responses and the OpenAPI document.
builder.Services.ConfigureHttpJsonOptions(options =>
{
    options.SerializerOptions.Converters.Add(new JsonStringEnumConverter(System.Text.Json.JsonNamingPolicy.CamelCase));

    // Numbers must be JSON numbers (the web default also accepts "42"); keeps OpenAPI types exact and input strict.
    options.SerializerOptions.NumberHandling = System.Text.Json.Serialization.JsonNumberHandling.Strict;

    // A null entry in any request list is refused as it is read (400), not left for handlers to trip over.
    options.SerializerOptions.TypeInfoResolver = (options.SerializerOptions.TypeInfoResolver ?? new DefaultJsonTypeInfoResolver())
        .WithAddedModifier(Spacecraft.Api.Common.JsonNullEntries.Refuse);
});

// ---- Security.
builder.Services.AddSpacecraftAuth();
builder.Services.AddSpacecraftRateLimiting();
builder.Services.AddAntiforgery(options =>
{
    // Validated manually on the cookie-authenticated endpoints (refresh, logout); see ADR-014.
    options.HeaderName = "X-XSRF-TOKEN";
    options.Cookie.Name = "__Host-sc_af";
    options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
    options.Cookie.SameSite = SameSiteMode.Strict;
    options.Cookie.HttpOnly = true;
});
builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
{
    // Origins are bound at startup from validated settings; AllowCredentials is never enabled (ADR-011).
    var origins = builder.Configuration.GetSection(CorsSettings.Section).Get<CorsSettings>()?.AllowedOrigins ?? [];
    policy.WithOrigins(origins)
        .WithMethods("GET", "POST", "PUT", "PATCH", "DELETE")
        .WithHeaders("Authorization", "Content-Type", "If-Match", "X-Requested-With")
        .WithExposedHeaders("ETag", "Location")
        .SetPreflightMaxAge(TimeSpan.FromMinutes(10));
}));
builder.Services.AddHsts(options =>
{
    options.MaxAge = TimeSpan.FromDays(365);
    options.IncludeSubDomains = true;
});
// Forwarded client addresses only from configured proxies, or from App Service's front end by explicit opt-in
// (ForwardedHeadersSettings); unconfigured, the headers are ignored.
builder.Services.AddOptions<ForwardedHeadersSettings>().Bind(builder.Configuration.GetSection(ForwardedHeadersSettings.Section)).ValidateOnStart();
builder.Services.AddSingleton<IValidateOptions<ForwardedHeadersSettings>, ForwardedHeadersSettingsValidator>();
builder.Services.AddOptions<ForwardedHeadersOptions>().Configure<IOptions<ForwardedHeadersSettings>>((options, settings) => settings.Value.Apply(options));

// ---- Application layers. The current user (for ownership query filters) comes from the validated access token.
builder.Services.AddHttpContextAccessor();
builder.Services.AddScoped<Spacecraft.Application.Common.ICurrentUser, HttpCurrentUser>();
builder.Services.AddInfrastructure(builder.Configuration);
builder.Services.AddValidatorsFromAssemblyContaining<RegisterRequestValidator>();
builder.Services.AddOpenApi();

var app = builder.Build();

app.UseForwardedHeaders();
app.UseExceptionHandler();
app.UseStatusCodePages();
if (!app.Environment.IsDevelopment())
{
    app.UseHsts();
    app.UseHttpsRedirection();
}

// Development keeps plain HTTP on :5180 unredirected: the Android emulator reaches the host at http://10.0.2.2:5180
// (cleartext allowed for that host in debug builds only), and a redirect would break every CORS preflight.
app.UseMiddleware<SecurityHeadersMiddleware>();
app.UseSerilogRequestLogging(options => options.GetLevel = (context, _, exception) => RequestLogLevel.For(context, exception));
app.UseSpaStaticFiles();
app.UseCors();
app.UseAuthentication();
app.UseRateLimiter(); // after authentication, so per-user limits can see the user
app.UseAuthorization();

app.MapHealthEndpoints();

// All feature endpoints live under /api/v1 (ADR-022) and inherit the deny-by-default fallback policy.
var api = app.MapGroup("/api/v1");
api.MapAuthEndpoints();
api.MapAccountEndpoints();
api.MapTwoFactorEndpoints();
api.MapLegalEndpoints();
api.MapCatalogueEndpoints();
api.MapProjectEndpoints();
api.MapReconstructionEndpoints();
api.MapAdminEndpoints();
app.MapMediaEndpoints();

if (app.Environment.IsDevelopment())
{
    app.MapOpenApi().AllowAnonymous();
    app.MapScalarApiReference().AllowAnonymous();
}

app.MapSpaFallback();

if (app.Configuration.GetValue<bool>("Database:MigrateOnStartup"))
{
    // Development convenience only (ADR-029). Production applies EF migration bundles from the pipeline.
    await using var scope = app.Services.CreateAsyncScope();
    await scope.ServiceProvider.GetRequiredService<AppDbContext>().Database.MigrateAsync();
}

// First admin from configuration (user-secrets / Key Vault); a no-op unless Seed:Admin is set.
await AdminSeeder.SeedAsync(app.Services);

// The furniture catalogue shipped with the product (ADR-087); idempotent, disabled with Seed:Catalogue:Enabled=false.
await CatalogueSeeder.SeedAsync(app.Services);

await app.RunAsync();

/// <summary>Entry point; public so integration tests can host the API with WebApplicationFactory.</summary>
public partial class Program;
