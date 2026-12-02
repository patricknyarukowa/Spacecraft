using System.Net;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests.Admin;

/// <summary>
/// Vertical privilege escalation (CLAUDE.md section 7 A01): every route under /api/v1/admin, discovered from the live
/// endpoint list so a new route can never be forgotten, refuses anonymous callers (401) and signed-in users (403).
/// </summary>
[Collection(DatabaseTests.Name)]
public sealed partial class AdminAuthorizationMatrixTests(SqlServerFixture db)
{
    [Fact]
    public async Task Every_admin_route_refuses_anonymous_callers_and_ordinary_users()
    {
        var routes = AdminRoutes(db.Factory);
        routes.Should().HaveCountGreaterThan(20, "the admin API has users, audit log, catalogue and template routes");

        var user = await AdminTestHelpers.SignInAsync(db.Factory, admin: false);
        using var anonymous = db.Factory.CreateClient();
        var failures = new List<string>();
        foreach (var (method, path, accepts) in routes)
        {
            using (var request = new HttpRequestMessage(method, path) { Content = BodyFor(accepts) })
            using (var response = await anonymous.SendAsync(request, TestContext.Current.CancellationToken))
            {
                if (response.StatusCode != HttpStatusCode.Unauthorized)
                {
                    failures.Add($"anonymous {method} {path} -> {(int)response.StatusCode}");
                }
            }

            using (var request = new HttpRequestMessage(method, path) { Content = BodyFor(accepts) })
            {
                request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", user.Token);
                using var response = await user.Client.SendAsync(request, TestContext.Current.CancellationToken);
                if (response.StatusCode != HttpStatusCode.Forbidden)
                {
                    failures.Add($"user {method} {path} -> {(int)response.StatusCode}");
                }
            }
        }

        failures.Should().BeEmpty();
    }

    [Fact]
    public async Task Admin_responses_are_never_cached()
    {
        var admin = await AdminTestHelpers.SignInAsync(db.Factory, admin: true);

        using var response = await admin.Get("/api/v1/admin/users");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
    }

    [Fact]
    public async Task A_password_change_token_cannot_reach_admin_routes()
    {
        var account = await TestAccounts.CreateAsync(db.Factory, admin: true, mustChangePassword: true);
        using var client = db.Factory.CreateClient();
        using var login = await TestAccounts.LoginAsync(client, account.Email, account.Password, Spacecraft.Domain.Auth.ClientType.Mobile);
        var challenge = (await login.ReadAsync<Spacecraft.Application.Auth.LoginResponse>()).PasswordChange!;

        using var response = await TestAccounts.GetWithTokenAsync(client, "/api/v1/admin/users", challenge.ChangeToken);

        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    /// <summary>Each route with the content type it accepts, so the request reaches the endpoint (and its authorization).</summary>
    private static List<(HttpMethod Method, string Path, string? Accepts)> AdminRoutes(DatabaseApiFactory factory)
    {
        var sources = factory.Services.GetRequiredService<EndpointDataSource>();
        return [.. sources.Endpoints.OfType<RouteEndpoint>()
            .Where(e => e.RoutePattern.RawText?.StartsWith("/api/v1/admin", StringComparison.OrdinalIgnoreCase) == true)
            .SelectMany(e => (e.Metadata.GetMetadata<HttpMethodMetadata>()?.HttpMethods ?? []).Select(m =>
                (new HttpMethod(m),
                 RouteParameter().Replace(e.RoutePattern.RawText!.TrimEnd('/'), Guid.NewGuid().ToString("D")),
                 e.Metadata.GetMetadata<Microsoft.AspNetCore.Http.Metadata.IAcceptsMetadata>() is { ContentTypes.Count: > 0 } accepts ? accepts.ContentTypes[0] : null)))
            .Distinct()];
    }

    private static HttpContent? BodyFor(string? contentType) => contentType switch
    {
        null => null,
        "multipart/form-data" => TestFiles.Form(TestFiles.Png(4, 4), "x.png", "image/png"),
        _ => new StringContent("{}", System.Text.Encoding.UTF8, "application/json"),
    };

    [GeneratedRegex(@"\{[^}]+\}")]
    private static partial Regex RouteParameter();
}
