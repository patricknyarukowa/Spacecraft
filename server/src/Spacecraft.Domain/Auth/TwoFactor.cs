using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Auth;

/// <summary>
/// Time-based one-time passwords (RFC 6238: HMAC-SHA1, 6 digits, 30-second steps), as every authenticator app
/// supports (ADR-105). Verification accepts the previous, current and next step for clock drift, and returns the
/// matched step so the caller can refuse a step that was already used (replay, ASVS 2.8.4).
/// </summary>
public static class Totp
{
    public const int Digits = 6;

    public const int SecretBytes = 20;

    public static readonly TimeSpan Step = TimeSpan.FromSeconds(30);

    /// <summary>Steps either side of now that are still accepted (clock drift between phone and server).</summary>
    public const int AllowedDrift = 1;

    public static long TimeStep(DateTimeOffset now) => now.ToUnixTimeSeconds() / (long)Step.TotalSeconds;

    public static byte[] NewSecret() => RandomNumberGenerator.GetBytes(SecretBytes);

    /// <summary>The code for one time step (RFC 4226 dynamic truncation).</summary>
    [System.Diagnostics.CodeAnalysis.SuppressMessage("Security", "CA5350:Do not use weak cryptographic algorithms",
        Justification = "RFC 6238 and every authenticator app use HMAC-SHA1. SHA-1's collision weakness does not affect HMAC (RFC 6194).")]
    public static string Code(ReadOnlySpan<byte> secret, long timeStep)
    {
        Span<byte> counter = stackalloc byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counter, timeStep);
        Span<byte> hash = stackalloc byte[HMACSHA1.HashSizeInBytes];
        HMACSHA1.HashData(secret, counter, hash);

        var offset = hash[^1] & 0x0F;
        var binary = BinaryPrimitives.ReadInt32BigEndian(hash.Slice(offset, 4)) & 0x7FFFFFFF;
        return (binary % 1_000_000).ToString("D6", System.Globalization.CultureInfo.InvariantCulture);
    }

    /// <summary>
    /// The time step <paramref name="code"/> matches within the allowed drift and after <paramref name="lastUsedStep"/>,
    /// or null. Every candidate is compared in constant time.
    /// </summary>
    public static long? Verify(ReadOnlySpan<byte> secret, string? code, DateTimeOffset now, long? lastUsedStep)
    {
        var normalised = NormaliseCode(code);
        if (normalised is null)
        {
            return null;
        }

        var current = TimeStep(now);
        long? matched = null;
        for (var step = current - AllowedDrift; step <= current + AllowedDrift; step++)
        {
            var expected = Encoding.ASCII.GetBytes(Code(secret, step));
            var presented = Encoding.ASCII.GetBytes(normalised);
            if (CryptographicOperations.FixedTimeEquals(expected, presented) && (lastUsedStep is null || step > lastUsedStep))
            {
                matched ??= step;
            }
        }

        return matched;
    }

    /// <summary>Six digits, ignoring spaces people type from the app ("123 456"); anything else is not a code.</summary>
    public static string? NormaliseCode(string? code)
    {
        if (code is null || code.Length > 12)
        {
            return null;
        }

        var digits = code.Replace(" ", string.Empty, StringComparison.Ordinal);
        return digits.Length == Digits && digits.All(char.IsAsciiDigit) ? digits : null;
    }

    /// <summary>The otpauth URI an authenticator app reads from the QR code.</summary>
    public static string AuthenticatorUri(string issuer, string accountName, ReadOnlySpan<byte> secret)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(issuer);
        ArgumentException.ThrowIfNullOrWhiteSpace(accountName);
        var label = Uri.EscapeDataString($"{issuer}:{accountName}");
        return $"otpauth://totp/{label}?secret={Base32.Encode(secret)}&issuer={Uri.EscapeDataString(issuer)}" +
            $"&algorithm=SHA1&digits={Digits}&period={(int)Step.TotalSeconds}";
    }
}

/// <summary>
/// One-time recovery codes for when the phone is lost (ADR-105). Each has 80 random bits (16 base32 characters,
/// shown in groups of four); only a SHA-256 hash is stored, which is safe at that entropy.
/// </summary>
public sealed class TwoFactorRecoveryCode
{
    public const int CodesPerSet = 10;
    public const int HashLength = 32;
    private const int CodeBytes = 10;

    private TwoFactorRecoveryCode() { }

    public Guid Id { get; private set; }

    public Guid UserId { get; private set; }

    public byte[] CodeHash { get; private set; } = [];

    public DateTimeOffset CreatedAt { get; private set; }

    public DateTimeOffset? UsedAt { get; private set; }

    /// <summary>A fresh set: the plaintext codes to show once, and the entities that store their hashes.</summary>
    public static (IReadOnlyList<string> Codes, IReadOnlyList<TwoFactorRecoveryCode> Entities) NewSet(Guid userId, DateTimeOffset now)
    {
        var codes = new List<string>(CodesPerSet);
        var entities = new List<TwoFactorRecoveryCode>(CodesPerSet);
        while (codes.Count < CodesPerSet)
        {
            var raw = Base32.Encode(RandomNumberGenerator.GetBytes(CodeBytes));
            var code = string.Join('-', raw.Chunk(4).Select(c => new string(c)));
            if (codes.Contains(code, StringComparer.Ordinal))
            {
                continue;
            }

            codes.Add(code);
            entities.Add(new TwoFactorRecoveryCode { Id = Ids.New(), UserId = userId, CodeHash = Hash(code)!, CreatedAt = now });
        }

        return (codes, entities);
    }

    /// <summary>The hash of a presented code, ignoring case, spaces and dashes; null when it can't be a recovery code.</summary>
    public static byte[]? Hash(string? code)
    {
        if (code is null || code.Length > 40)
        {
            return null;
        }

        var normalised = new string(code.Where(c => c is not ('-' or ' ')).Select(char.ToUpperInvariant).ToArray());
        if (normalised.Length != 16 || !normalised.All(Base32.IsAlphabetChar))
        {
            return null;
        }

        return SHA256.HashData(Encoding.ASCII.GetBytes(normalised));
    }
}

/// <summary>RFC 4648 base32 without padding, the encoding authenticator apps expect for secrets.</summary>
public static class Base32
{
    private const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    public static bool IsAlphabetChar(char c) => Alphabet.Contains(c, StringComparison.Ordinal);

    public static string Encode(ReadOnlySpan<byte> data)
    {
        var output = new StringBuilder((data.Length * 8 + 4) / 5);
        int buffer = 0, bits = 0;
        foreach (var b in data)
        {
            buffer = (buffer << 8) | b;
            bits += 8;
            while (bits >= 5)
            {
                output.Append(Alphabet[(buffer >> (bits - 5)) & 31]);
                bits -= 5;
            }
        }

        if (bits > 0)
        {
            output.Append(Alphabet[(buffer << (5 - bits)) & 31]);
        }

        return output.ToString();
    }
}
