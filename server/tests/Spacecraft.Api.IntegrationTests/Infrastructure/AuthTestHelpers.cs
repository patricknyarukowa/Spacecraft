using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Application.Auth;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;
using Spacecraft.Infrastructure.Identity;

namespace Spacecraft.Api.IntegrationTests.Infrastructure;

public sealed record TestAccount(Guid Id, string Email, string Password);

/// <summary>Creates accounts directly (fast) and signs in through the real endpoints.</summary>
public static class TestAccounts
{
    public const string Password = "correct horse battery staple";

    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public static string NewEmail() => $"user-{Guid.NewGuid():N}@example.test";

    /// <summary>
    /// A derived factory with configuration overrides. Added as a later configuration source, so it wins over
    /// the base factory's in-memory settings (UseSetting would lose to them).
    /// </summary>
    public static WebApplicationFactory<Program> WithSettings(this ApiFactory factory, params (string Key, string? Value)[] settings)
    {
        ArgumentNullException.ThrowIfNull(factory);
        return factory.WithWebHostBuilder(b => b.ConfigureAppConfiguration((_, config) =>
            config.AddInMemoryCollection(settings.Select(s => new KeyValuePair<string, string?>(s.Key, s.Value)))));
    }

    public static async Task<TestAccount> CreateAsync(
        ApiFactory factory,
        string? email = null,
        bool confirmed = true,
        bool admin = false,
        bool mustChangePassword = false,
        UserStatus status = UserStatus.Active,
        string password = Password)
    {
        ArgumentNullException.ThrowIfNull(factory);
        email ??= NewEmail();
        await using var scope = factory.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<UserManager<AppUser>>();
        var user = new AppUser
        {
            UserName = email,
            Email = email,
            EmailConfirmed = confirmed,
            DisplayName = "Test User",
            MustChangePassword = mustChangePassword,
            Status = status,
            CreatedAt = DateTimeOffset.UtcNow,
        };

        var created = await users.CreateAsync(user, password);
        created.Succeeded.Should().BeTrue(string.Join(", ", created.Errors.Select(e => e.Code)));
        await users.AddToRoleAsync(user, RoleNames.User);
        if (admin)
        {
            await users.AddToRoleAsync(user, RoleNames.Admin);
        }

        return new TestAccount(user.Id, email, password);
    }

    public static Task<HttpResponseMessage> LoginAsync(HttpClient client, string email, string password, ClientType type) =>
        client.PostAsJsonAsync("/api/v1/auth/login", new LoginRequest(email, password, type), Json, TestContext.Current.CancellationToken);

    /// <summary>Signs in as a mobile client and returns the session (access token plus refresh token in the body).</summary>
    public static async Task<AuthSession> LoginMobileAsync(HttpClient client, TestAccount account)
    {
        ArgumentNullException.ThrowIfNull(account);
        using var response = await LoginAsync(client, account.Email, account.Password, ClientType.Mobile);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var body = await response.Content.ReadFromJsonAsync<LoginResponse>(Json, TestContext.Current.CancellationToken);
        return body!.Session!;
    }

    public static async Task<HttpResponseMessage> GetWithTokenAsync(HttpClient client, string path, string accessToken)
    {
        ArgumentNullException.ThrowIfNull(client);
        using var request = new HttpRequestMessage(HttpMethod.Get, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        return await client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    public static async Task<HttpResponseMessage> SendWithTokenAsync(HttpClient client, HttpMethod method, string path, string accessToken, object? body = null)
    {
        ArgumentNullException.ThrowIfNull(client);
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        if (body is not null)
        {
            request.Content = JsonContent.Create(body, options: Json);
        }

        return await client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    public static async Task<T> ReadAsync<T>(this HttpResponseMessage response)
    {
        ArgumentNullException.ThrowIfNull(response);
        return (await response.Content.ReadFromJsonAsync<T>(Json, TestContext.Current.CancellationToken))!;
    }

    public static async Task<JsonElement> ReadProblemAsync(this HttpResponseMessage response)
    {
        ArgumentNullException.ThrowIfNull(response);
        return await response.Content.ReadFromJsonAsync<JsonElement>(TestContext.Current.CancellationToken);
    }
}

/// <summary>
/// A browser-like client: tracks cookies by hand (the test server has no cookie container) and exposes the raw
/// Set-Cookie headers so tests can assert flags. Mirrors Angular by echoing XSRF-TOKEN as X-XSRF-TOKEN.
/// </summary>
public sealed class BrowserClient(ApiFactory factory) : IDisposable
{
    private readonly HttpClient _client = factory.CreateClient(new WebApplicationFactoryClientOptions
    {
        BaseAddress = new Uri(ApiFactory.PublicBaseUrl),
        AllowAutoRedirect = false,
        HandleCookies = false,
    });

    public Dictionary<string, string> Cookies { get; } = new(StringComparer.Ordinal);

    public List<string> LastSetCookies { get; } = [];

    public async Task<HttpResponseMessage> SendAsync(
        HttpMethod method,
        string path,
        object? body = null,
        bool withXsrf = false,
        string? origin = null,
        string? bearer = null)
    {
        using var request = new HttpRequestMessage(method, path);
        if (bearer is not null)
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearer);
        }

        if (Cookies.Count > 0)
        {
            request.Headers.Add("Cookie", string.Join("; ", Cookies.Select(c => $"{c.Key}={c.Value}")));
        }

        if (withXsrf && Cookies.TryGetValue("XSRF-TOKEN", out var xsrf))
        {
            request.Headers.Add("X-XSRF-TOKEN", Uri.UnescapeDataString(xsrf));
        }

        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }

        if (body is not null)
        {
            request.Content = JsonContent.Create(body, options: TestAccounts.Json);
        }

        var response = await _client.SendAsync(request, TestContext.Current.CancellationToken);
        Capture(response);
        return response;
    }

    /// <summary>GET /auth/csrf, which sets the antiforgery cookie and the readable XSRF-TOKEN cookie.</summary>
    public async Task PrimeCsrfAsync()
    {
        using var response = await SendAsync(HttpMethod.Get, "/api/v1/auth/csrf");
        response.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    public string? SetCookieFor(string name) => LastSetCookies.LastOrDefault(c => c.StartsWith(name + "=", StringComparison.Ordinal));

    public void Dispose() => _client.Dispose();

    private void Capture(HttpResponseMessage response)
    {
        LastSetCookies.Clear();
        if (!response.Headers.TryGetValues("Set-Cookie", out var values))
        {
            return;
        }

        foreach (var header in values)
        {
            LastSetCookies.Add(header);
            var pair = header.Split(';', 2)[0];
            var eq = pair.IndexOf('=', StringComparison.Ordinal);
            var name = pair[..eq];
            var value = pair[(eq + 1)..];
            var expired = header.Contains("expires=Thu, 01 Jan 1970", StringComparison.OrdinalIgnoreCase);
            if (expired || value.Length == 0)
            {
                Cookies.Remove(name);
            }
            else
            {
                Cookies[name] = value;
            }
        }
    }
}
