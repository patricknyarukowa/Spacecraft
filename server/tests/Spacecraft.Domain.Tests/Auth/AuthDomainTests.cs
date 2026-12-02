using Spacecraft.Domain.Audit;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Storage;
using Spacecraft.Domain.Users;

namespace Spacecraft.Domain.Tests.Auth;

public sealed class LockoutPolicyTests
{
    [Theory]
    [InlineData(0, 15)]
    [InlineData(1, 30)]
    [InlineData(2, 60)]
    [InlineData(5, 480)]
    [InlineData(6, 960)]
    [InlineData(7, 1440)]
    [InlineData(1000, 1440)]
    public void Lockout_doubles_per_consecutive_lockout_up_to_a_day(int previous, int expectedMinutes) =>
        LockoutPolicy.DurationFor(previous).Should().Be(TimeSpan.FromMinutes(expectedMinutes));

    [Fact]
    public void Negative_counts_are_rejected() =>
        FluentActions.Invoking(() => LockoutPolicy.DurationFor(-1)).Should().Throw<ArgumentOutOfRangeException>();
}

public sealed class RefreshTokenTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 1, 12, 0, 0, TimeSpan.Zero);
    private static readonly TimeSpan Sliding = TimeSpan.FromDays(14);
    private static readonly TimeSpan Absolute = TimeSpan.FromDays(30);

    [Fact]
    public void A_new_family_gets_sliding_and_absolute_expiry()
    {
        var token = RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Web, "Firefox", Now, Sliding, Absolute);

        token.ExpiresAt.Should().Be(Now + Sliding);
        token.FamilyExpiresAt.Should().Be(Now + Absolute);
        token.IsActive(Now).Should().BeTrue();
        token.IsActive(Now + Sliding).Should().BeFalse();
        token.FamilyId.Should().NotBe(token.Id);
    }

    [Fact]
    public void A_successor_stays_in_the_family_and_never_outlives_it()
    {
        var first = RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Mobile, null, Now, Sliding, Absolute);

        var middle = first.CreateSuccessor(Hash(), null, Now + TimeSpan.FromDays(10), Sliding);
        var late = middle.CreateSuccessor(Hash(), "Pixel", Now + TimeSpan.FromDays(20), Sliding);

        late.FamilyId.Should().Be(first.FamilyId);
        late.UserId.Should().Be(first.UserId);
        late.ClientType.Should().Be(ClientType.Mobile);
        late.ExpiresAt.Should().Be(first.FamilyExpiresAt, "rotation cannot extend past the absolute cap");
        late.DeviceInfo.Should().Be("Pixel");
    }

    [Fact]
    public void Expired_tokens_cannot_be_rotated()
    {
        var token = RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Web, null, Now, Sliding, Absolute);

        FluentActions.Invoking(() => token.CreateSuccessor(Hash(), null, Now + Sliding, Sliding))
            .Should().Throw<InvalidOperationException>();
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(64)]
    public void Hashes_must_be_sha256_sized(int length) =>
        FluentActions.Invoking(() => RefreshToken.StartFamily(Guid.NewGuid(), new byte[length], ClientType.Web, null, Now, Sliding, Absolute))
            .Should().Throw<ArgumentException>();

    [Fact]
    public void The_absolute_lifetime_must_cover_the_sliding_one() =>
        FluentActions.Invoking(() => RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Web, null, Now, Absolute, Sliding))
            .Should().Throw<ArgumentOutOfRangeException>();

    [Fact]
    public void Device_info_is_truncated_and_blank_values_dropped()
    {
        var longAgent = new string('x', 500);

        RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Web, longAgent, Now, Sliding, Absolute)
            .DeviceInfo.Should().HaveLength(RefreshToken.DeviceInfoMaxLength);
        RefreshToken.StartFamily(Guid.NewGuid(), Hash(), ClientType.Web, "   ", Now, Sliding, Absolute)
            .DeviceInfo.Should().BeNull();
    }

    private static byte[] Hash() => new byte[RefreshToken.HashLength];
}

public sealed class AuditLogTests
{
    [Fact]
    public void Entries_record_what_happened()
    {
        var at = DateTimeOffset.UtcNow;
        var entry = AuditLog.Create(Guid.NewGuid(), AuditActions.PasswordChanged, "User", "id", AuditOutcome.Success, "203.0.113.9", "{}", at);

        entry.OccurredAt.Should().Be(at);
        entry.Action.Should().Be(AuditActions.PasswordChanged);
        entry.Id.Should().NotBeEmpty();
    }

    [Fact]
    public void Action_and_target_type_are_required() =>
        FluentActions.Invoking(() => AuditLog.Create(null, " ", "User", null, AuditOutcome.Success, null, null, DateTimeOffset.UtcNow))
            .Should().Throw<ArgumentException>();

    [Fact]
    public void Details_are_bounded() =>
        FluentActions.Invoking(() => AuditLog.Create(null, "A", "T", null, AuditOutcome.Failed, null,
                new string('x', AuditLog.DetailsMaxLength + 1), DateTimeOffset.UtcNow))
            .Should().Throw<ArgumentException>();
}

public sealed class StorageDeletionTests
{
    [Fact]
    public void User_prefixes_end_with_a_slash_so_they_cannot_match_a_sibling()
    {
        var id = Guid.NewGuid();

        StorageDeletion.UserPrefix(id).Should().Be($"users/{id:D}/");
        StorageDeletion.ForPrefix(StorageDeletion.UserPrefix(id), "AccountDeleted", DateTimeOffset.UtcNow).IsPrefix.Should().BeTrue();
    }

    [Fact]
    public void A_prefix_without_a_trailing_slash_is_rejected() =>
        FluentActions.Invoking(() => StorageDeletion.ForPrefix("users/abc", "x", DateTimeOffset.UtcNow))
            .Should().Throw<ArgumentException>();
}

public sealed class DisplayNameTests
{
    [Theory]
    [InlineData("  Ada   Lovelace ", "Ada Lovelace")]
    [InlineData("Grace\tHopper", "Grace Hopper")]
    [InlineData("Plain", "Plain")]
    public void Whitespace_is_collapsed(string input, string expected) => DisplayNames.Normalise(input).Should().Be(expected);
}
