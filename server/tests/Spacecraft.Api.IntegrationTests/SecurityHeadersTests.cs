using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed class SecurityHeadersTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("/health/live")]
    [InlineData("/api/v1/does-not-exist")]
    public async Task Api_responses_carry_baseline_headers_and_a_locked_down_csp(string path)
    {
        var response = await factory.CreateClient().GetAsync(path, _ct);

        var headers = response.Headers;
        headers.GetValues("X-Content-Type-Options").Should().ContainSingle("nosniff");
        headers.GetValues("X-Frame-Options").Should().ContainSingle("DENY");
        headers.GetValues("Referrer-Policy").Should().ContainSingle("strict-origin-when-cross-origin");
        headers.GetValues("Permissions-Policy").Single().Should().Contain("camera=()").And.Contain("geolocation=()");
        headers.GetValues("Cross-Origin-Opener-Policy").Should().ContainSingle("same-origin");
        headers.GetValues("Content-Security-Policy").Single()
            .Should().StartWith("default-src 'none'").And.Contain("frame-ancestors 'none'");
    }

    [Fact]
    public async Task Server_header_is_not_disclosed()
    {
        var response = await factory.CreateClient().GetAsync("/health/live", _ct);

        response.Headers.Contains("Server").Should().BeFalse();
        response.Headers.Contains("X-Powered-By").Should().BeFalse();
    }

    [Fact]
    public async Task Error_responses_are_problem_details_without_stack_traces()
    {
        var response = await factory.CreateClient().GetAsync("/api/v1/does-not-exist", _ct);

        response.Content.Headers.ContentType?.MediaType.Should().Be("application/problem+json");
        var body = await response.Content.ReadAsStringAsync(_ct);
        body.Should().Contain("\"traceId\"").And.NotContain("   at ");
    }
}
