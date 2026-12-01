using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

/// <summary>
/// Hosts the API in-process with test configuration. Without a connection string override it points at a
/// closed local port, so tests that do not touch the database run without Docker.
/// </summary>
public class ApiFactory : WebApplicationFactory<Program>
{
    public const string Issuer = "https://spacecraft.test";
    public const string Audience = "spacecraft-api-test";

    private readonly string? _connectionString;

    public ApiFactory() : this(null) { }

    protected ApiFactory(string? connectionString)
    {
        _connectionString = connectionString;
        SpaRoot = TestSpa.Create();
    }

    /// <summary>Random per-factory signing key; tests mint tokens with it via <see cref="TestTokens"/>.</summary>
    public byte[] SigningKey { get; } = RandomNumberGenerator.GetBytes(32);

    public string SpaRoot { get; }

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
            ["Spa:Enabled"] = "true",
            ["Spa:RootPath"] = SpaRoot,
            ["Database:MigrateOnStartup"] = "false",
            ["Serilog:MinimumLevel:Default"] = "Warning",
            ["Serilog:MinimumLevel:Override:Microsoft.AspNetCore.HttpsPolicy"] = "Error",
            ["Serilog:MinimumLevel:Override:Microsoft.Extensions.Diagnostics.HealthChecks"] = "Fatal",
        }));
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing)
        {
            TestSpa.Delete(SpaRoot);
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
