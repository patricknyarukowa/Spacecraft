using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed class CorsTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    [Theory]
    [InlineData("https://localhost")]
    [InlineData("capacitor://localhost")]
    public async Task Capacitor_origins_are_allowed_without_credentials(string origin)
    {
        var response = await Preflight(origin);

        response.Headers.GetValues("Access-Control-Allow-Origin").Should().ContainSingle(origin);
        response.Headers.Contains("Access-Control-Allow-Credentials").Should().BeFalse();
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("http://localhost")]
    [InlineData("null")]
    public async Task Other_origins_get_no_cors_grant(string origin)
    {
        var response = await Preflight(origin);

        response.Headers.Contains("Access-Control-Allow-Origin").Should().BeFalse();
    }

    private async Task<HttpResponseMessage> Preflight(string origin)
    {
        using var request = new HttpRequestMessage(HttpMethod.Options, "/api/v1/projects");
        request.Headers.Add("Origin", origin);
        request.Headers.Add("Access-Control-Request-Method", "GET");
        request.Headers.Add("Access-Control-Request-Headers", "authorization");
        return await factory.CreateClient().SendAsync(request, TestContext.Current.CancellationToken);
    }
}
