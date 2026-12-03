using System.Security.Cryptography;
using Microsoft.Extensions.Options;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Auth;

/// <summary>
/// Encrypts authenticator secrets at rest with AES-256-GCM under <c>TwoFactor:EncryptionKey</c> (ADR-105). The user
/// id is the associated data, so a ciphertext copied onto another user's row does not decrypt. Stored as
/// <c>v1.</c> + base64(nonce | tag | ciphertext); the version prefix leaves room for key rotation.
/// </summary>
public sealed class TotpSecretProtector(IOptions<TwoFactorSettings> settings)
{
    private const string Version = "v1.";
    private readonly byte[] _key = settings.Value.EncryptionKeyBytes();

    public string Protect(Guid userId, ReadOnlySpan<byte> secret)
    {
        var nonce = RandomNumberGenerator.GetBytes(AesGcm.NonceByteSizes.MaxSize);
        var tag = new byte[AesGcm.TagByteSizes.MaxSize];
        var ciphertext = new byte[secret.Length];
        using (var aes = new AesGcm(_key, tag.Length))
        {
            aes.Encrypt(nonce, secret, ciphertext, tag, userId.ToByteArray());
        }

        return Version + Convert.ToBase64String([.. nonce, .. tag, .. ciphertext]);
    }

    /// <summary>The secret, or null if the value is malformed, was encrypted for someone else or under another key.</summary>
    public byte[]? Unprotect(Guid userId, string? stored)
    {
        if (stored is null || !stored.StartsWith(Version, StringComparison.Ordinal))
        {
            return null;
        }

        byte[] data;
        try
        {
            data = Convert.FromBase64String(stored[Version.Length..]);
        }
        catch (FormatException)
        {
            return null;
        }

        var nonceSize = AesGcm.NonceByteSizes.MaxSize;
        var tagSize = AesGcm.TagByteSizes.MaxSize;
        if (data.Length <= nonceSize + tagSize)
        {
            return null;
        }

        var secret = new byte[data.Length - nonceSize - tagSize];
        try
        {
            using var aes = new AesGcm(_key, tagSize);
            aes.Decrypt(data.AsSpan(0, nonceSize), data.AsSpan(nonceSize + tagSize), data.AsSpan(nonceSize, tagSize), secret, userId.ToByteArray());
            return secret;
        }
        catch (AuthenticationTagMismatchException)
        {
            return null;
        }
    }
}
