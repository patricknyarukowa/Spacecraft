using System.Security.Cryptography;
using Spacecraft.Api.Configuration;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Api.IntegrationTests;

public sealed class SettingsValidationTests
{
    [Theory]
    [InlineData("")]
    [InlineData("not base64 !!")]
    [InlineData("c2hvcnQ=")] // "short": 5 bytes
    public void Jwt_signing_key_must_be_present_base64_and_at_least_256_bits(string key)
    {
        var result = new JwtSettingsValidator().Validate(null, new JwtSettings { Issuer = "i", Audience = "a", SigningKey = key });

        result.Failed.Should().BeTrue();
    }

    [Fact]
    public void Jwt_signing_key_of_256_bits_is_accepted()
    {
        var key = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

        new JwtSettingsValidator().Validate(null, new JwtSettings { Issuer = "i", Audience = "a", SigningKey = key })
            .Succeeded.Should().BeTrue();
    }

    [Fact]
    public void Jwt_signing_key_that_is_not_random_is_rejected()
    {
        var zeros = Convert.ToBase64String(new byte[32]);

        new JwtSettingsValidator().Validate(null, new JwtSettings { Issuer = "i", Audience = "a", SigningKey = zeros })
            .Failed.Should().BeTrue();
    }

    [Theory]
    [InlineData("")]
    [InlineData("not base64 !!")]
    [InlineData("c2hvcnQ=")]
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")] // 32 zero bytes
    public void Media_signing_key_must_be_present_long_and_random_for_local_storage(string key) =>
        new StorageSettingsValidator().Validate(null, new StorageSettings { Provider = StorageProvider.Local, MediaSigningKey = key })
            .Failed.Should().BeTrue();

    [Fact]
    public void Media_signing_key_of_256_random_bits_is_accepted() =>
        new StorageSettingsValidator()
            .Validate(null, new StorageSettings { Provider = StorageProvider.Local, MediaSigningKey = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)) })
            .Succeeded.Should().BeTrue();

    [Fact]
    public void Azure_storage_needs_an_endpoint_but_no_signing_key()
    {
        var validator = new StorageSettingsValidator();

        validator.Validate(null, new StorageSettings { Provider = StorageProvider.Azure }).Failed.Should().BeTrue();
        validator.Validate(null, new StorageSettings { Provider = StorageProvider.Azure, AzureServiceUri = "https://acct.blob.core.windows.net" })
            .Succeeded.Should().BeTrue();
    }

    [Theory]
    [InlineData("*")]
    [InlineData("https://*.example.com")]
    [InlineData("https://example.com/")]
    [InlineData("https://example.com/path")]
    [InlineData("not a url")]
    public void Cors_origins_must_be_bare_and_without_wildcards(string origin) =>
        new CorsSettingsValidator().Validate(null, new CorsSettings { AllowedOrigins = [origin] }).Failed.Should().BeTrue();

    [Fact]
    public void Capacitor_origins_are_valid() =>
        new CorsSettingsValidator()
            .Validate(null, new CorsSettings { AllowedOrigins = ["https://localhost", "capacitor://localhost"] })
            .Succeeded.Should().BeTrue();

    [Theory]
    [InlineData("")]
    [InlineData("localhost:4200")]
    [InlineData("https://app.example/")]
    [InlineData("ftp://app.example")]
    public void Public_base_url_must_be_an_absolute_http_url_without_trailing_slash(string url) =>
        new AppSettingsValidator().Validate(null, new AppSettings { PublicBaseUrl = url }).Failed.Should().BeTrue();

    [Fact]
    public void Public_origin_strips_the_path()
    {
        var settings = new AppSettings { PublicBaseUrl = "https://app.example:8443/base" };

        new AppSettingsValidator().Validate(null, settings).Succeeded.Should().BeTrue();
        settings.PublicOrigin.Should().Be("https://app.example:8443");
    }
}
