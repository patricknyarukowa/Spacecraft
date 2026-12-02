using System.Buffers.Text;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Options;
using Spacecraft.Domain.Storage;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Storage;

public static class StorageContentTypes
{
    /// <summary>Content type from the (server-generated) key's extension; unknown types are served as opaque bytes.</summary>
    public static string FromKey(string key) => Path.GetExtension(key).ToLowerInvariant() switch
    {
        ".webp" => "image/webp",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".png" => "image/png",
        ".glb" => "model/gltf-binary",
        _ => "application/octet-stream",
    };
}

/// <summary>Public catalogue and template assets are always served through the API's /media endpoint (ADR-019, ADR-063).</summary>
public static class MediaPaths
{
    public const string Prefix = "/media/";

    public static string For(string key) =>
        StorageKeys.IsValid(key) ? Prefix + key : throw new ArgumentException("Not a valid storage key.", nameof(key));
}

/// <summary>
/// HMAC-SHA256 signatures for local private media URLs: <c>/media/{key}?exp={unix}&amp;sig={base64url}</c> over
/// <c>key + "\n" + exp</c>, compared in constant time (ADR-019). Azure uses SAS instead.
/// </summary>
public sealed class MediaUrlSigner(IOptions<StorageSettings> settings, TimeProvider time)
{
    /// <summary>No signed URL may live longer than this, whatever the caller asks for.</summary>
    public static readonly TimeSpan MaxLifetime = TimeSpan.FromHours(1);

    private readonly byte[] _key = settings.Value.Provider == StorageProvider.Local ? settings.Value.MediaSigningKeyBytes() : [];

    public string CreateUrl(string key, TimeSpan lifetime)
    {
        if (!StorageKeys.IsValid(key))
        {
            throw new ArgumentException("Not a valid storage key.", nameof(key));
        }

        var expires = time.GetUtcNow().Add(lifetime > MaxLifetime ? MaxLifetime : lifetime).ToUnixTimeSeconds();
        return $"{MediaPaths.Prefix}{key}?exp={expires.ToString(CultureInfo.InvariantCulture)}&sig={Sign(key, expires)}";
    }

    public bool Verify(string key, string? exp, string? sig)
    {
        if (!StorageKeys.IsValid(key) || string.IsNullOrEmpty(sig) || sig.Length > 64
            || !long.TryParse(exp, NumberStyles.None, CultureInfo.InvariantCulture, out var expires))
        {
            return false;
        }

        var now = time.GetUtcNow().ToUnixTimeSeconds();
        if (expires <= now || expires > now + (long)MaxLifetime.TotalSeconds)
        {
            return false;
        }

        var expected = Encoding.ASCII.GetBytes(Sign(key, expires));
        var actual = Encoding.ASCII.GetBytes(sig);
        return CryptographicOperations.FixedTimeEquals(expected, actual);
    }

    private string Sign(string key, long expires)
    {
        if (_key.Length == 0)
        {
            throw new InvalidOperationException("Signed media URLs are only used with the local storage provider.");
        }

        var mac = HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes($"{key}\n{expires.ToString(CultureInfo.InvariantCulture)}"));
        return Base64Url.EncodeToString(mac);
    }
}
