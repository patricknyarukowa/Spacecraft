using Spacecraft.Domain.Common;

namespace Spacecraft.Domain.Auth;

/// <summary>Which client a session belongs to. Web keeps the refresh token in a cookie; mobile in Keystore storage.</summary>
public enum ClientType
{
    Web = 1,
    Mobile = 2,
}

/// <summary>Why a refresh token stopped being usable. <see cref="Rotated"/> is the only reason that makes reuse suspicious.</summary>
public enum RefreshTokenRevocationReason
{
    Rotated = 1,
    Reuse = 2,
    Logout = 3,
    LogoutEverywhere = 4,
    PasswordChanged = 5,
    Deactivated = 6,
    AccountDeleted = 7,
    Expired = 8,
    AdminPasswordReset = 9,
    TwoFactorChanged = 10,
}

/// <summary>
/// One link in a refresh-token rotation chain (ADR-013). Only the SHA-256 of the token is stored.
/// Every token in a chain shares a <see cref="FamilyId"/>, which is also the access token's <c>sid</c>.
/// </summary>
public sealed class RefreshToken
{
    public const int HashLength = 32;
    public const int DeviceInfoMaxLength = 200;

    private RefreshToken() { }

    public Guid Id { get; private set; }

    public Guid UserId { get; private set; }

    public byte[] TokenHash { get; private set; } = [];

    public Guid FamilyId { get; private set; }

    public ClientType ClientType { get; private set; }

    public string? DeviceInfo { get; private set; }

    public DateTimeOffset CreatedAt { get; private set; }

    /// <summary>Sliding expiry of this link.</summary>
    public DateTimeOffset ExpiresAt { get; private set; }

    /// <summary>Absolute expiry of the whole family; rotation never extends past it.</summary>
    public DateTimeOffset FamilyExpiresAt { get; private set; }

    public DateTimeOffset? RevokedAt { get; private set; }

    public RefreshTokenRevocationReason? RevokedReason { get; private set; }

    public Guid? ReplacedById { get; private set; }

    /// <summary>The sign-in that started this family passed two-step verification; carried through rotation (ADR-105).</summary>
    public bool MultiFactor { get; private set; }

    public bool IsActive(DateTimeOffset now) => RevokedAt is null && now < ExpiresAt && now < FamilyExpiresAt;

    /// <summary>Starts a new family (a fresh sign-in).</summary>
    public static RefreshToken StartFamily(
        Guid userId,
        byte[] tokenHash,
        ClientType clientType,
        string? deviceInfo,
        DateTimeOffset now,
        TimeSpan slidingLifetime,
        TimeSpan absoluteLifetime,
        bool multiFactor = false)
    {
        ValidateHash(tokenHash);
        if (absoluteLifetime < slidingLifetime)
        {
            throw new ArgumentOutOfRangeException(nameof(absoluteLifetime), "The absolute lifetime must cover the sliding lifetime.");
        }

        var familyExpiresAt = now + absoluteLifetime;
        return new RefreshToken
        {
            Id = Ids.New(),
            UserId = userId,
            TokenHash = tokenHash,
            FamilyId = Ids.New(),
            ClientType = clientType,
            DeviceInfo = Truncate(deviceInfo),
            CreatedAt = now,
            ExpiresAt = now + slidingLifetime,
            FamilyExpiresAt = familyExpiresAt,
            MultiFactor = multiFactor,
        };
    }

    /// <summary>
    /// Creates the successor of this token in the same family. The caller must mark this token rotated
    /// atomically (conditional update) so two concurrent refreshes cannot both succeed.
    /// </summary>
    public RefreshToken CreateSuccessor(byte[] tokenHash, string? deviceInfo, DateTimeOffset now, TimeSpan slidingLifetime)
    {
        ValidateHash(tokenHash);
        if (!IsActive(now))
        {
            throw new InvalidOperationException("Only an active refresh token can be rotated.");
        }

        var sliding = now + slidingLifetime;
        return new RefreshToken
        {
            Id = Ids.New(),
            UserId = UserId,
            TokenHash = tokenHash,
            FamilyId = FamilyId,
            ClientType = ClientType,
            DeviceInfo = Truncate(deviceInfo) ?? DeviceInfo,
            CreatedAt = now,
            ExpiresAt = sliding < FamilyExpiresAt ? sliding : FamilyExpiresAt,
            FamilyExpiresAt = FamilyExpiresAt,
            MultiFactor = MultiFactor,
        };
    }

    private static void ValidateHash(byte[] tokenHash)
    {
        ArgumentNullException.ThrowIfNull(tokenHash);
        if (tokenHash.Length != HashLength)
        {
            throw new ArgumentException($"A refresh token hash is {HashLength} bytes (SHA-256).", nameof(tokenHash));
        }
    }

    private static string? Truncate(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Length <= DeviceInfoMaxLength ? value : value[..DeviceInfoMaxLength];
}
