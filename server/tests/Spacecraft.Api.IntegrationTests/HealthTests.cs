using System.Net;
using System.Net.Http.Json;
using Spacecraft.Api.Features.Health;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed class HealthTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Fact]
    public async Task Live_is_anonymous_and_healthy()
    {
        var response = await factory.CreateClient().GetAsync("/health/live", _ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var body = await response.Content.ReadFromJsonAsync<HealthResponse>(_ct);
        body!.Status.Should().Be("Healthy");
    }

    [Fact]
    public async Task Ready_returns_503_without_leaking_details_when_the_database_is_unreachable()
    {
        var response = await factory.CreateClient().GetAsync("/health/ready", _ct);

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var json = await response.Content.ReadAsStringAsync(_ct);
        json.Should().Be("""{"status":"Unhealthy"}""");
    }
}

[Collection(DatabaseTests.Name)]
public sealed class DatabaseHealthTests(SqlServerFixture db)
{
    [Fact]
    public async Task Ready_is_healthy_when_the_database_is_reachable()
    {
        var response = await db.Factory.CreateClient().GetAsync("/health/ready", TestContext.Current.CancellationToken);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<HealthResponse>(TestContext.Current.CancellationToken);
        body!.Status.Should().Be("Healthy");
    }
}
