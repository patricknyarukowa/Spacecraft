using System.Buffers.Text;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text;

namespace Spacecraft.Application.Auth;

/// <summary>Opaque refresh tokens: 32 random bytes, base64url. Only the SHA-256 is ever stored (ADR-013).</summary>
public static class RefreshTokenCodec
{
    public const int TokenBytes = 32;

    /// <summary>Length of the base64url encoding of <see cref="TokenBytes"/> bytes, without padding.</summary>
    public const int EncodedLength = 43;

    public static (string Token, byte[] Hash) Generate()
    {
        var bytes = RandomNumberGenerator.GetBytes(TokenBytes);
        return (Base64Url.EncodeToString(bytes), SHA256.HashData(bytes));
    }

    /// <summary>Hashes a presented token. Returns false for anything that is not a well-formed token.</summary>
    public static bool TryHash(string? token, [NotNullWhen(true)] out byte[]? hash)
    {
        hash = null;
        if (token is not { Length: EncodedLength })
        {
            return false;
        }

        Span<byte> bytes = stackalloc byte[TokenBytes + 2];
        // The OperationStatus overload reports invalid characters; TryDecodeFromChars throws on them.
        var status = Base64Url.DecodeFromChars(token, bytes, out _, out var written);
        if (status != System.Buffers.OperationStatus.Done || written != TokenBytes)
        {
            return false;
        }

        bytes = bytes[..TokenBytes];

        hash = SHA256.HashData(bytes);
        return true;
    }
}

/// <summary>
/// The <c>sstamp</c> access-token claim (ADR-015): a short hash of Identity's security stamp, so the stamp
/// itself never leaves the server but a rotated stamp still invalidates outstanding tokens.
/// </summary>
public static class SecurityStampHash
{
    public static string Compute(string securityStamp)
    {
        ArgumentException.ThrowIfNullOrEmpty(securityStamp);
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(securityStamp));
        return Base64Url.EncodeToString(digest.AsSpan(0, 16));
    }

    public static bool Matches(string? claimValue, string? securityStamp)
    {
        if (string.IsNullOrEmpty(claimValue) || string.IsNullOrEmpty(securityStamp))
        {
            return false;
        }

        return CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(claimValue),
            Encoding.ASCII.GetBytes(Compute(securityStamp)));
    }
}

/// <summary>Masks an email for logs (PLAN section 4.11): "pat@example.com" becomes "p***@e***.com".</summary>
public static class EmailMasker
{
    public static string Mask(string? email)
    {
        if (string.IsNullOrWhiteSpace(email))
        {
            return "(none)";
        }

        var at = email.LastIndexOf('@');
        if (at <= 0 || at == email.Length - 1)
        {
            return "***";
        }

        var local = email[..at];
        var domain = email[(at + 1)..];
        var dot = domain.LastIndexOf('.');
        var host = dot > 0 ? domain[..dot] : domain;
        var tld = dot > 0 ? domain[dot..] : string.Empty;
        return $"{local[0]}***@{host[0]}***{tld}";
    }
}
