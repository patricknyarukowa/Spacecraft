using System.Text;
using Spacecraft.Domain.Auth;

namespace Spacecraft.Domain.Tests.Auth;

public sealed class TotpTests
{
    // RFC 6238 appendix B: the SHA-1 secret and the low six digits of each eight-digit code.
    private static readonly byte[] RfcSecret = Encoding.ASCII.GetBytes("12345678901234567890");

    [Theory]
    [InlineData(59L, "287082")]
    [InlineData(1111111109L, "081804")]
    [InlineData(1111111111L, "050471")]
    [InlineData(1234567890L, "005924")]
    [InlineData(2000000000L, "279037")]
    [InlineData(20000000000L, "353130")]
    public void Codes_match_the_RFC_6238_test_vectors(long unixSeconds, string expected) =>
        Totp.Code(RfcSecret, Totp.TimeStep(DateTimeOffset.FromUnixTimeSeconds(unixSeconds))).Should().Be(expected);

    [Fact]
    public void One_step_of_clock_drift_either_way_is_accepted_and_no_more()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_010);
        var step = Totp.TimeStep(now);

        foreach (var offset in new[] { -1, 0, 1 })
        {
            Totp.Verify(RfcSecret, Totp.Code(RfcSecret, step + offset), now, null).Should().Be(step + offset);
        }

        Totp.Verify(RfcSecret, Totp.Code(RfcSecret, step - 2), now, null).Should().BeNull();
        Totp.Verify(RfcSecret, Totp.Code(RfcSecret, step + 2), now, null).Should().BeNull();
    }

    [Fact]
    public void A_step_that_was_already_used_is_refused()
    {
        var now = DateTimeOffset.FromUnixTimeSeconds(1_700_000_010);
        var step = Totp.TimeStep(now);
        var code = Totp.Code(RfcSecret, step);

        Totp.Verify(RfcSecret, code, now, lastUsedStep: step).Should().BeNull();
        Totp.Verify(RfcSecret, code, now, lastUsedStep: step - 1).Should().Be(step);
        Totp.Verify(RfcSecret, Totp.Code(RfcSecret, step - 1), now, lastUsedStep: step).Should().BeNull("older steps can't follow a newer one");
    }

    [Theory]
    [InlineData("123 456", "123456")]
    [InlineData("123456", "123456")]
    [InlineData("12345", null)]
    [InlineData("1234567", null)]
    [InlineData("12a456", null)]
    [InlineData("１２３４５６", null)] // full-width digits are not ASCII digits
    [InlineData(null, null)]
    public void Codes_are_six_ascii_digits_with_optional_spaces(string? input, string? expected) =>
        Totp.NormaliseCode(input).Should().Be(expected);

    [Fact]
    public void The_authenticator_uri_names_the_issuer_and_account_and_carries_the_secret()
    {
        var uri = Totp.AuthenticatorUri("Spacecraft", "ada@example.com", RfcSecret);

        // The secret is RFC 6238's published test key ("12345678901234567890") in base32, not a credential.
        uri.Should().Be("otpauth://totp/Spacecraft%3Aada%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" + // gitleaks:allow
            "&issuer=Spacecraft&algorithm=SHA1&digits=6&period=30");
    }

    [Fact]
    public void New_secrets_are_160_random_bits() =>
        Totp.NewSecret().Should().HaveCount(20).And.NotEqual(Totp.NewSecret());
}

public sealed class Base32Tests
{
    [Theory]
    [InlineData("", "")]
    [InlineData("f", "MY")]
    [InlineData("fo", "MZXQ")]
    [InlineData("foo", "MZXW6")]
    [InlineData("foob", "MZXW6YQ")]
    [InlineData("fooba", "MZXW6YTB")]
    [InlineData("foobar", "MZXW6YTBOI")]
    public void Encodes_the_RFC_4648_vectors_without_padding(string input, string expected) =>
        Base32.Encode(Encoding.ASCII.GetBytes(input)).Should().Be(expected);
}

public sealed class RecoveryCodeTests
{
    [Fact]
    public void A_set_has_ten_distinct_grouped_codes_whose_hashes_are_stored()
    {
        var userId = Guid.NewGuid();
        var (codes, entities) = TwoFactorRecoveryCode.NewSet(userId, DateTimeOffset.UnixEpoch);

        codes.Should().HaveCount(TwoFactorRecoveryCode.CodesPerSet).And.OnlyHaveUniqueItems();
        codes.Should().AllSatisfy(c => c.Should().MatchRegex("^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$"));
        entities.Select(e => e.CodeHash).Should().BeEquivalentTo(codes.Select(c => TwoFactorRecoveryCode.Hash(c)));
        entities.Should().AllSatisfy(e =>
        {
            e.UserId.Should().Be(userId);
            e.UsedAt.Should().BeNull();
            e.CodeHash.Should().HaveCount(TwoFactorRecoveryCode.HashLength);
        });
    }

    [Fact]
    public void Hashing_ignores_case_dashes_and_spaces()
    {
        var code = TwoFactorRecoveryCode.NewSet(Guid.NewGuid(), DateTimeOffset.UnixEpoch).Codes[0];

        TwoFactorRecoveryCode.Hash(code.ToLowerInvariant().Replace('-', ' ')).Should().Equal(TwoFactorRecoveryCode.Hash(code));
    }

    [Theory]
    [InlineData("123456")]
    [InlineData("ABCD-EFGH-IJKL")]
    [InlineData("ABCD-EFGH-IJKL-MN01")] // 0 and 1 are not base32
    [InlineData("")]
    [InlineData(null)]
    public void Anything_else_is_not_a_recovery_code(string? input) =>
        TwoFactorRecoveryCode.Hash(input).Should().BeNull();
}
