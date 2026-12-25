using System.ComponentModel.DataAnnotations;
using System.Security.Cryptography;
using Azure.Core;
using Microsoft.AspNetCore.DataProtection.KeyManagement;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Spacecraft.Api.Configuration;
using Spacecraft.Infrastructure.Configuration;
using Spacecraft.Infrastructure.Reconstructions;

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
    [InlineData(14, false)] // shorter than the web app's longest gap between refreshes
    [InlineData(15, true)]
    [InlineData(60, true)]
    [InlineData(61, false)]
    public void The_web_refresh_window_is_bounded(int minutes, bool valid)
    {
        var settings = new AuthSettings { WebRefreshSlidingMinutes = minutes };

        Validator.TryValidateObject(settings, new ValidationContext(settings), null, validateAllProperties: true).Should().Be(valid);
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
    [InlineData(true, "10.0.0.4", "")]
    [InlineData(false, "not-an-ip", "")]
    [InlineData(false, "", "10.0.0.0/33")]
    public void Forwarded_header_trust_must_be_explicit_and_well_formed(bool trustAll, string proxy, string network)
    {
        var settings = new ForwardedHeadersSettings
        {
            TrustAllProxies = trustAll,
            KnownProxies = proxy.Length > 0 ? [proxy] : [],
            KnownNetworks = network.Length > 0 ? [network] : [],
        };

        new ForwardedHeadersSettingsValidator().Validate(null, settings).Failed.Should().BeTrue();
    }

    private static readonly DataProtectionSettings KeyRing = new()
    {
        KeyBlobUri = "https://account.blob.core.windows.net/dataprotection/keys.xml",
        KeyVaultKeyId = "https://vault.vault.azure.net/keys/dataprotection",
    };

    private static DataProtectionSettingsValidator DataProtectionValidator(StorageSettings storage) => new(Options.Create(storage));

    [Fact]
    public void Production_storage_requires_the_data_protection_key_ring_in_blob_and_key_vault()
    {
        var production = DataProtectionValidator(new StorageSettings { Provider = StorageProvider.Azure, AzureServiceUri = "https://account.blob.core.windows.net" });

        production.Validate(null, new DataProtectionSettings()).Failed.Should().BeTrue("the local key ring is unencrypted and per slot");
        production.Validate(null, new DataProtectionSettings { KeyBlobUri = KeyRing.KeyBlobUri }).Failed.Should().BeTrue();
        production.Validate(null, KeyRing).Succeeded.Should().BeTrue();
    }

    [Fact]
    public void Development_and_azurite_keep_the_local_key_ring()
    {
        DataProtectionValidator(new StorageSettings()).Validate(null, new DataProtectionSettings()).Succeeded.Should().BeTrue();
        DataProtectionValidator(new StorageSettings { Provider = StorageProvider.Azure, AzureConnectionString = "UseDevelopmentStorage=true" })
            .Validate(null, new DataProtectionSettings()).Succeeded.Should().BeTrue();
    }

    [Theory]
    [InlineData("http://account.blob.core.windows.net/dataprotection/keys.xml", "https://vault.vault.azure.net/keys/dataprotection")]
    [InlineData("https://account.blob.core.windows.net/dataprotection/keys.xml", "vault/keys/dataprotection")]
    [InlineData("https://account.blob.core.windows.net/", "https://vault.vault.azure.net/keys/dataprotection")]
    [InlineData("", "https://vault.vault.azure.net/keys/dataprotection")]
    public void Data_protection_locations_must_be_https_urls_with_a_path(string blob, string key) =>
        DataProtectionValidator(new StorageSettings()).Validate(null, new DataProtectionSettings { KeyBlobUri = blob, KeyVaultKeyId = key })
            .Failed.Should().BeTrue();

    [Fact]
    public void A_configured_key_ring_is_stored_in_blob_and_encrypted_with_key_vault()
    {
        static KeyManagementOptions Resolve(DataProtectionSettings settings, TokenCredential? credential)
        {
            var services = new ServiceCollection();
            services.AddDataProtection().UseConfiguredKeyRing(settings, credential);
            using var provider = services.BuildServiceProvider();
            return provider.GetRequiredService<IOptions<KeyManagementOptions>>().Value;
        }

        // Resolving the options builds the clients without calling Azure; the ring is only read on first use.
        var configured = Resolve(KeyRing, new Azure.Identity.ClientSecretCredential("tenant", "client", "not-a-secret"));
        configured.XmlRepository?.GetType().Name.Should().Be("AzureBlobXmlRepository");
        configured.XmlRepository.Should().NotBeNull();
        configured.XmlEncryptor.Should().NotBeNull();

        var local = Resolve(new DataProtectionSettings(), null);
        local.XmlRepository.Should().BeNull("the default local key ring is used");
        local.XmlEncryptor.Should().BeNull();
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

    [Fact]
    public void The_fake_vision_is_refused_outside_development_and_testing()
    {
        var fake = new ReconstructionSettings { Enabled = true, Vision = VisionProvider.Fake };

        new ReconstructionSettingsValidator(allowFake: false).Validate(null, fake).Failed.Should().BeTrue();
        new ReconstructionSettingsValidator(allowFake: true).Validate(null, fake).Succeeded.Should().BeTrue();
        new ReconstructionSettingsValidator(allowFake: false).Validate(null, new ReconstructionSettings { Vision = (VisionProvider)7 }).Failed.Should().BeTrue();
    }

    [Fact]
    public void The_real_vision_needs_a_models_folder_only_when_enabled()
    {
        var validator = new ReconstructionSettingsValidator(allowFake: false);

        validator.Validate(null, new ReconstructionSettings { Enabled = true }).Failed.Should().BeTrue();
        validator.Validate(null, new ReconstructionSettings { Enabled = true, ModelsPath = "/mnt/models" }).Succeeded.Should().BeTrue();
        validator.Validate(null, new ReconstructionSettings()).Succeeded.Should().BeTrue("the feature is off by default");
    }
}
