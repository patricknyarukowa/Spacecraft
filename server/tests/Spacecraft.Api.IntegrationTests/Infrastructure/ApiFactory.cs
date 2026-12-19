using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Spacecraft.Application.Common;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Hosts the API in-process with test configuration. Without a connection string override it points at a
/// closed local port, so tests that do not touch the database run without Docker. Email and the breach check
/// are replaced with in-memory fakes, so no test reaches the network.
/// </summary>
public class ApiFactory : WebApplicationFactory<Program>
{
    public const string Issuer = "https://spacecraft.test";
    public const string Audience = "spacecraft-api-test";
    public const string PublicBaseUrl = "https://localhost";

    private readonly string? _connectionString;

    public ApiFactory() : this(null) { }

    protected ApiFactory(string? connectionString)
    {
        _connectionString = connectionString;
        SpaRoot = TestSpa.Create();
        StorageRoot = Path.Combine(Path.GetTempPath(), "spacecraft-storage-" + Guid.NewGuid().ToString("N"));
    }

    /// <summary>Random per-factory signing key; tests mint tokens with it via <see cref="TestTokens"/>.</summary>
    public byte[] SigningKey { get; } = RandomNumberGenerator.GetBytes(32);

    public string SpaRoot { get; }

    /// <summary>Per-factory local storage folder, deleted on dispose.</summary>
    public string StorageRoot { get; }

    public byte[] MediaSigningKey { get; } = RandomNumberGenerator.GetBytes(32);

    /// <summary>Per factory, so derived factories (WithSettings) decrypt the same authenticator secrets.</summary>
    public byte[] TwoFactorKey { get; } = RandomNumberGenerator.GetBytes(32);

    public FakeEmailSender Emails { get; } = new();

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        builder.ConfigureAppConfiguration((_, config) => config.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Default"] = _connectionString
                ?? "Server=127.0.0.1,1;Database=none;User Id=x;Password=x;Connect Timeout=1;TrustServerCertificate=true",
            ["Jwt:Issuer"] = Issuer,
            ["Jwt:Audience"] = Audience,
            ["Jwt:SigningKey"] = Convert.ToBase64String(SigningKey),
            ["App:PublicBaseUrl"] = PublicBaseUrl,
            ["Email:Host"] = "localhost",
            ["Email:FromAddress"] = "no-reply@spacecraft.test",
            ["Auth:PasswordHashIterations"] = "1000", // fast tests; production uses 210,000
            ["RateLimits:LoginPerMinutePerIp"] = "100000",
            ["RateLimits:LoginPerMinutePerEmail"] = "100000",
            ["RateLimits:RegisterPerHourPerIp"] = "100000",
            ["RateLimits:EmailActionsPerHourPerIp"] = "100000",
            ["RateLimits:EmailActionsPerHourPerEmail"] = "100000",
            ["RateLimits:AnonymousAuthPerMinutePerIp"] = "100000",
            ["RateLimits:AccountDeletePerHourPerUser"] = "100000",
            ["RateLimits:AuthenticatedPerMinutePerUser"] = "100000",
            ["RateLimits:UploadsPerMinutePerUser"] = "100000",
            ["RateLimits:AdminPasswordActionsPerHourPerAdmin"] = "100000",
            ["RateLimits:MediaPerMinutePerIp"] = "100000",
            ["RateLimits:FindRoomsPerHourPerUser"] = "100000",
            ["Storage:Provider"] = "Local",
            ["Storage:LocalRoot"] = StorageRoot,
            ["Storage:MediaSigningKey"] = Convert.ToBase64String(MediaSigningKey),
            ["TwoFactor:EncryptionKey"] = Convert.ToBase64String(TwoFactorKey),
            ["Storage:DeletionWorkerIntervalSeconds"] = "0", // tests drive StorageDeletionProcessor directly
            ["Maintenance:IntervalMinutes"] = "0", // tests run maintenance jobs directly
            ["Reconstruction:Enabled"] = "true",
            ["Reconstruction:Vision"] = "Fake", // deterministic stand-in (PLAN section 15.8)
            ["Reconstruction:PollSeconds"] = "0", // tests run ReconstructionProcessor directly
            ["Spa:Enabled"] = "true",
            ["Seed:Catalogue:Enabled"] = "false", // CatalogueSeedTests seeds explicitly
            ["Spa:RootPath"] = SpaRoot,
            ["Database:MigrateOnStartup"] = "false",
            ["Serilog:MinimumLevel:Default"] = "Warning",
            ["Serilog:MinimumLevel:Override:Microsoft.AspNetCore.HttpsPolicy"] = "Error",
            ["Serilog:MinimumLevel:Override:Microsoft.Extensions.Diagnostics.HealthChecks"] = "Fatal",
            ["Serilog:MinimumLevel:Override:Spacecraft"] = "Error",
        }));

        builder.ConfigureServices(services =>
        {
            services.RemoveAll<IEmailSender>();
            services.AddSingleton<IEmailSender>(Emails);
            services.RemoveAll<IBreachedPasswordChecker>();
            services.AddSingleton<IBreachedPasswordChecker, FakeBreachedPasswordChecker>();
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing)
        {
            TestSpa.Delete(SpaRoot);
            TestSpa.Delete(StorageRoot);
        }
    }
}

/// <summary>A minimal built-SPA folder: index.html with the nonce placeholder and two assets.</summary>
internal static class TestSpa
{
    public const string IndexHtml = """
        <!doctype html>
        <html lang="en"><head><meta charset="utf-8"><title>Spacecraft</title>
        <style nonce="__CSP_NONCE__">body{margin:0}</style></head>
        <body><sc-root ngCspNonce="__CSP_NONCE__"></sc-root><script src="main-ABCD1234.js" type="module"></script></body></html>
        """;

    public static string Create()
    {
        var root = Path.Combine(Path.GetTempPath(), "spacecraft-spa-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        File.WriteAllText(Path.Combine(root, "index.html"), IndexHtml);
        File.WriteAllText(Path.Combine(root, "main-ABCD1234.js"), "console.log('app');");
        File.WriteAllText(Path.Combine(root, "favicon.svg"), "ico");
        Directory.CreateDirectory(Path.Combine(root, "static"));
        File.WriteAllText(Path.Combine(root, "static", "inter-latin-ABCD1234.woff2"), "font");
        return root;
    }

    public static void Delete(string root)
    {
        try
        {
            Directory.Delete(root, recursive: true);
        }
        catch (IOException)
        {
            // Best effort: temp folder cleanup must never fail a test run.
        }
    }
}
