using System.Net;
using System.Text.RegularExpressions;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

public sealed partial class SpaHostingTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    private readonly CancellationToken _ct = TestContext.Current.CancellationToken;

    [Theory]
    [InlineData("/")]
    [InlineData("/app/projects/0193a4f0-0000-7000-8000-000000000001")]
    public async Task Spa_routes_serve_index_html_with_a_nonce_matching_the_csp(string path)
    {
        var response = await factory.CreateClient().GetAsync(path, _ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be("text/html");
        response.Headers.CacheControl!.NoStore.Should().BeTrue();

        var html = await response.Content.ReadAsStringAsync(_ct);
        html.Should().NotContain("__CSP_NONCE__");

        var csp = response.Headers.GetValues("Content-Security-Policy").Single();
        var nonce = NonceInCsp().Match(csp).Groups["nonce"].Value;
        nonce.Should().NotBeNullOrEmpty();
        html.Should().Contain($"ngCspNonce=\"{nonce}\"").And.Contain($"<style nonce=\"{nonce}\">");

        csp.Should().Contain("script-src 'self' 'nonce-")
            .And.Contain("object-src 'none'")
            .And.Contain("frame-ancestors 'none'")
            .And.NotContain("unsafe-inline")
            .And.NotContain("'unsafe-eval'");
    }

    [Fact]
    public async Task Each_request_gets_a_fresh_nonce()
    {
        var client = factory.CreateClient();

        var first = (await client.GetAsync("/", _ct)).Headers.GetValues("Content-Security-Policy").Single();
        var second = (await client.GetAsync("/", _ct)).Headers.GetValues("Content-Security-Policy").Single();

        NonceInCsp().Match(first).Value.Should().NotBe(NonceInCsp().Match(second).Value);
    }

    [Fact]
    public async Task Index_html_is_never_served_raw()
    {
        var response = await factory.CreateClient().GetAsync("/index.html", _ct);

        response.StatusCode.Should().NotBe(HttpStatusCode.OK);
        (await response.Content.ReadAsStringAsync(_ct)).Should().NotContain("__CSP_NONCE__");
    }

    [Fact]
    public async Task Hashed_bundles_are_cached_immutably_and_other_files_revalidate()
    {
        var client = factory.CreateClient();

        var bundle = await client.GetAsync("/main-ABCD1234.js", _ct);
        bundle.StatusCode.Should().Be(HttpStatusCode.OK);
        bundle.Headers.CacheControl!.ToString().Should().Contain("immutable");

        var favicon = await client.GetAsync("/favicon.svg", _ct);
        favicon.Headers.CacheControl!.NoCache.Should().BeTrue();
    }

    [Theory]
    [InlineData("/api/v1/unknown")]
    [InlineData("/api/v1/projects/0193a4f0-0000-7000-8000-000000000001")]
    public async Task Reserved_server_paths_never_fall_back_to_the_spa(string path)
    {
        var response = await factory.CreateClient().GetAsync(path, _ct);

        // Anonymous callers get 401 for unknown server routes, exactly like real protected ones (no enumeration).
        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        response.Content.Headers.ContentType?.MediaType.Should().NotBe("text/html");
    }

    [Fact]
    public async Task Fonts_and_other_build_media_are_served_from_static()
    {
        var response = await factory.CreateClient().GetAsync("/static/inter-latin-ABCD1234.woff2", _ct);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Content.Headers.ContentType!.MediaType.Should().Be("font/woff2");
        response.Headers.CacheControl!.ToString().Should().Contain("immutable");
    }

    [Theory]
    [InlineData("media")]
    [InlineData("api")]
    public void A_spa_folder_that_a_server_route_would_hide_stops_startup(string folder)
    {
        var root = TestSpa.Create();
        try
        {
            Directory.CreateDirectory(Path.Combine(root, folder));

            var act = () => Spacecraft.Api.Spa.SpaHosting.EnsureNoShadowedFolders(root);

            act.Should().Throw<InvalidOperationException>().WithMessage($"*/{folder}*");
            Spacecraft.Api.Spa.SpaHosting.EnsureNoShadowedFolders(TestSpa.Create());
        }
        finally
        {
            TestSpa.Delete(root);
        }
    }

    [Theory]
    [InlineData("/media/anything")]
    [InlineData("/media/users/x/photo.webp")]
    public async Task Media_paths_are_handled_by_the_media_endpoint_not_the_spa(string path)
    {
        var response = await factory.CreateClient().GetAsync(path, _ct);

        // Unsigned private keys are refused by the media endpoint itself.
        response.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        response.Content.Headers.ContentType?.MediaType.Should().NotBe("text/html");
    }

    [GeneratedRegex("'nonce-(?<nonce>[A-Za-z0-9+/=]+)'")]
    private static partial Regex NonceInCsp();
}
