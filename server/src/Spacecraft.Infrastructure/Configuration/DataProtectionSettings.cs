using Azure.Core;
using Azure.Identity;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.Extensions.Options;

namespace Spacecraft.Infrastructure.Configuration;

/// <summary>
/// Where the ASP.NET Data Protection key ring lives in production (ADR-030). The keys protect antiforgery tokens (the
/// refresh cookie's CSRF check) and Identity's email confirmation and password reset tokens, so every instance and
/// deployment slot must share them, and they must survive restarts.
/// </summary>
public sealed class DataProtectionSettings
{
    public const string Section = "DataProtection";

    /// <summary>The blob holding the key ring, for example https://account.blob.core.windows.net/dataprotection/keys.xml.</summary>
    public string? KeyBlobUri { get; init; }

    /// <summary>The Key Vault key that encrypts the ring at rest, for example https://vault.vault.azure.net/keys/dataprotection.</summary>
    public string? KeyVaultKeyId { get; init; }

    public bool IsConfigured => !string.IsNullOrWhiteSpace(KeyBlobUri) && !string.IsNullOrWhiteSpace(KeyVaultKeyId);
}

/// <summary>
/// Production (Azure storage through managed identity) must keep the key ring in Blob, wrapped by Key Vault. Without
/// it, keys fall back to the host's local folder: unencrypted at rest and not shared between slots, so a slot swap
/// would invalidate every reset link and sign-out request in flight. Azurite setups (development, tests) keep the local
/// key ring.
/// </summary>
internal sealed class DataProtectionSettingsValidator(IOptions<StorageSettings> storage) : IValidateOptions<DataProtectionSettings>
{
    public ValidateOptionsResult Validate(string? name, DataProtectionSettings options)
    {
        var production = storage.Value.Provider == StorageProvider.Azure && !string.IsNullOrWhiteSpace(storage.Value.AzureServiceUri);
        var any = !string.IsNullOrWhiteSpace(options.KeyBlobUri) || !string.IsNullOrWhiteSpace(options.KeyVaultKeyId);
        if (!production && !any)
        {
            return ValidateOptionsResult.Success;
        }

        if (!options.IsConfigured)
        {
            return ValidateOptionsResult.Fail(
                "DataProtection:KeyBlobUri and DataProtection:KeyVaultKeyId are both required with Azure storage (docs/PRODUCTION.md).");
        }

        return IsHttps(options.KeyBlobUri) && IsHttps(options.KeyVaultKeyId)
            ? ValidateOptionsResult.Success
            : ValidateOptionsResult.Fail("DataProtection:KeyBlobUri and DataProtection:KeyVaultKeyId must be absolute https URLs.");
    }

    private static bool IsHttps(string? value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.AbsolutePath.Length > 1;
}

internal static class DataProtectionSetup
{
    /// <summary>Keeps the key ring in Blob and encrypts it with Key Vault when configured; otherwise the default local ring.</summary>
    public static IDataProtectionBuilder UseConfiguredKeyRing(
        this IDataProtectionBuilder builder, DataProtectionSettings settings, TokenCredential? credential = null)
    {
        if (!settings.IsConfigured)
        {
            return builder;
        }

        credential ??= new DefaultAzureCredential();
        return builder
            .PersistKeysToAzureBlobStorage(new Uri(settings.KeyBlobUri!), credential)
            .ProtectKeysWithAzureKeyVault(new Uri(settings.KeyVaultKeyId!), credential);
    }
}
