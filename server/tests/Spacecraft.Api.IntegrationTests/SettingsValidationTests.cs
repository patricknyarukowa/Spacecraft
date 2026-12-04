using System.Security.Cryptography;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Options;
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

    private static LegalSettings Legal(string name = "Example (Pty) Ltd", string email = "privacy@example.com") => new()
    {
        ResponsibleParty = new LegalParty { Name = name, Address = "1 Example Street, Johannesburg", Email = email },
        InformationOfficer = new LegalParty { Name = "A. N. Officer", Email = "io@example.com" },
    };

    [Theory]
    [InlineData("[Responsible party: company or person name]")]
    [InlineData("")]
    public void Legal_placeholders_stop_a_production_start_but_not_development(string name)
    {
        new LegalSettingsValidator(allowPlaceholders: false).Validate(null, Legal(name)).Failed.Should().BeTrue();
        new LegalSettingsValidator(allowPlaceholders: true).Validate(null, Legal(name)).Succeeded.Should().BeTrue();
    }

    [Fact]
    public void Legal_details_are_accepted_once_filled_in() =>
        new LegalSettingsValidator(allowPlaceholders: false).Validate(null, Legal()).Succeeded.Should().BeTrue();

    [Fact]
    public void Legal_contact_emails_must_be_plain_addresses() =>
        new LegalSettingsValidator(allowPlaceholders: false).Validate(null, Legal(email: "Privacy <privacy@example.com>")).Failed.Should().BeTrue();

    [Fact]
    public void The_shipped_appsettings_hold_legal_placeholders()
    {
        var path = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
        var config = new ConfigurationBuilder().AddJsonFile(path).Build();
        var legal = new LegalSettings();
        config.GetSection(LegalSettings.Section).Bind(legal);

        legal.HasPlaceholders.Should().BeTrue("the owner must supply them before launch");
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
    [InlineData("*")]
    [InlineData("https:")]
    [InlineData("https://*.blob.core.windows.net")]
    [InlineData("'unsafe-inline'")]
    [InlineData("http://account.blob.core.windows.net")]
    [InlineData("https://account.blob.core.windows.net/")]
    [InlineData("https://account.blob.core.windows.net/user-content")]
    [InlineData("https://account.blob.core.windows.net; script-src *")]
    [InlineData("https://user@account.blob.core.windows.net")]
    public void Csp_sources_must_be_bare_https_origins(string source)
    {
        var validator = new CspSettingsValidator(Options.Create(new StorageSettings()));

        validator.Validate(null, new CspSettings { ExtraImgSources = [source] }).Failed.Should().BeTrue();
        validator.Validate(null, new CspSettings { ExtraConnectSources = [source] }).Failed.Should().BeTrue();
    }

    [Fact]
    public void With_azure_storage_both_csp_lists_must_include_the_account_origin()
    {
        var storage = Options.Create(new StorageSettings
        {
            Provider = StorageProvider.Azure,
            AzureServiceUri = "https://account.blob.core.windows.net/",
        });
        var validator = new CspSettingsValidator(storage);
        const string origin = "https://account.blob.core.windows.net";

        validator.Validate(null, new CspSettings { ExtraImgSources = [origin] }).Failed.Should().BeTrue();
        validator.Validate(null, new CspSettings { ExtraImgSources = [origin], ExtraConnectSources = [origin] })
            .Succeeded.Should().BeTrue();
        new CspSettingsValidator(Options.Create(new StorageSettings())).Validate(null, new CspSettings())
            .Succeeded.Should().BeTrue("local storage serves media from the API's own origin");
    }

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
