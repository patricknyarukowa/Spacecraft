using Spacecraft.Application.Auth;
using Spacecraft.Application.Common;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;

namespace Spacecraft.Application.Tests.Auth;

public sealed class RefreshTokenCodecTests
{
    [Fact]
    public void Generated_tokens_round_trip_to_the_same_hash()
    {
        var (token, hash) = RefreshTokenCodec.Generate();

        token.Should().HaveLength(RefreshTokenCodec.EncodedLength);
        RefreshTokenCodec.TryHash(token, out var again).Should().BeTrue();
        again.Should().Equal(hash);
        hash.Should().HaveCount(32);
    }

    [Fact]
    public void Tokens_are_unique() =>
        Enumerable.Range(0, 100).Select(_ => RefreshTokenCodec.Generate().Token).Should().OnlyHaveUniqueItems();

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!")] // right length, not base64url
    [InlineData("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")] // too long
    public void Malformed_tokens_are_refused(string? token)
    {
        RefreshTokenCodec.TryHash(token, out var hash).Should().BeFalse();
        hash.Should().BeNull();
    }
}

public sealed class SecurityStampHashTests
{
    [Fact]
    public void The_claim_matches_only_its_own_stamp()
    {
        var claim = SecurityStampHash.Compute("stamp-1");

        SecurityStampHash.Matches(claim, "stamp-1").Should().BeTrue();
        SecurityStampHash.Matches(claim, "stamp-2").Should().BeFalse();
        claim.Should().NotContain("stamp-1");
    }

    [Theory]
    [InlineData(null, "s")]
    [InlineData("", "s")]
    [InlineData("x", null)]
    [InlineData("x", "")]
    public void Missing_values_never_match(string? claim, string? stamp) => SecurityStampHash.Matches(claim, stamp).Should().BeFalse();
}

public sealed class EmailMaskerTests
{
    [Theory]
    [InlineData("pat@example.com", "p***@e***.com")]
    [InlineData("a@b.co.za", "a***@b***.za")]
    [InlineData("user@localhost", "u***@l***")]
    [InlineData("no-at-sign", "***")]
    [InlineData("@example.com", "***")]
    [InlineData("trailing@", "***")]
    [InlineData("", "(none)")]
    [InlineData(null, "(none)")]
    public void Emails_are_masked(string? input, string expected) => EmailMasker.Mask(input).Should().Be(expected);
}

public sealed class AuthValidatorTests
{
    private const string Good = "correct horse battery staple";

    [Fact]
    public void Registration_accepts_valid_input() =>
        new RegisterRequestValidator().Validate(new RegisterRequest("ada@example.com", Good, "Ada", PrivacyNotice.CurrentNoticeVersion)).IsValid.Should().BeTrue();

    [Theory]
    [InlineData("not-an-email", Good, "Ada", "Email")]
    [InlineData("ada@example.com", "short", "Ada", "Password")]
    [InlineData("ada@example.com", Good, "   ", "DisplayName")]
    [InlineData("ada@example.com", Good, "Bad\u0000Name", "DisplayName")]
    public void Registration_rejects_invalid_fields(string email, string password, string name, string field) =>
        new RegisterRequestValidator().Validate(new RegisterRequest(email, password, name, PrivacyNotice.CurrentNoticeVersion))
            .Errors.Should().Contain(e => e.PropertyName == field);

    [Theory]
    [InlineData(0)]
    [InlineData(PrivacyNotice.CurrentNoticeVersion - 1)]
    [InlineData(PrivacyNotice.CurrentNoticeVersion + 1)]
    public void Registration_needs_the_current_privacy_notice(int version) =>
        new RegisterRequestValidator().Validate(new RegisterRequest("ada@example.com", Good, "Ada", version))
            .Errors.Should().ContainSingle(e => e.PropertyName == "PrivacyNoticeVersion");

    [Fact]
    public void Only_the_current_privacy_notice_can_be_acknowledged()
    {
        var validator = new PrivacyNoticeRequestValidator();
        validator.Validate(new PrivacyNoticeRequest(PrivacyNotice.CurrentNoticeVersion)).IsValid.Should().BeTrue();
        validator.Validate(new PrivacyNoticeRequest(PrivacyNotice.CurrentNoticeVersion - 1)).IsValid.Should().BeFalse();
    }

    [Fact]
    public void Passwords_longer_than_the_maximum_are_rejected() =>
        new RegisterRequestValidator().Validate(new RegisterRequest("a@b.co", new string('x', PasswordRules.MaxLength + 1), "A", PrivacyNotice.CurrentNoticeVersion))
            .IsValid.Should().BeFalse();

    [Fact]
    public void Display_names_are_bounded() =>
        new UpdateProfileRequestValidator().Validate(new UpdateProfileRequest(new string('x', DisplayNames.MaxLength + 1)))
            .IsValid.Should().BeFalse();

    [Fact]
    public void Login_accepts_old_short_passwords_but_requires_a_client() =>
        new LoginRequestValidator().Validate(new LoginRequest("a@b.co", "short", (ClientType)99))
            .Errors.Should().ContainSingle(e => e.PropertyName == "Client");

    [Fact]
    public void Change_password_rejects_reusing_the_current_password()
    {
        var validator = new ChangePasswordRequestValidator();

        validator.Validate(new ChangePasswordRequest(Good, Good, ClientType.Web)).IsValid.Should().BeFalse();
        validator.Validate(new ChangePasswordRequest(null, Good, ClientType.Web)).IsValid.Should().BeTrue("a change token needs no current password");
        validator.Validate(new ChangePasswordRequest("old password here", Good, ClientType.Mobile)).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Reset_requires_a_token_and_a_strong_password()
    {
        var validator = new ResetPasswordRequestValidator();

        validator.Validate(new ResetPasswordRequest("a@b.co", "", Good)).IsValid.Should().BeFalse();
        validator.Validate(new ResetPasswordRequest("a@b.co", "token", "short")).IsValid.Should().BeFalse();
        validator.Validate(new ResetPasswordRequest("a@b.co", "token", Good)).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Confirmation_requires_a_user_and_a_bounded_token()
    {
        var validator = new ConfirmEmailRequestValidator();

        validator.Validate(new ConfirmEmailRequest(Guid.Empty, "t")).IsValid.Should().BeFalse();
        validator.Validate(new ConfirmEmailRequest(Guid.NewGuid(), new string('t', 2049))).IsValid.Should().BeFalse();
        validator.Validate(new ConfirmEmailRequest(Guid.NewGuid(), "t")).IsValid.Should().BeTrue();
    }

    [Fact]
    public void Other_request_validators_cover_their_fields()
    {
        new EmailRequestValidator().Validate(new EmailRequest("nope")).IsValid.Should().BeFalse();
        new EmailRequestValidator().Validate(new EmailRequest("a@b.co")).IsValid.Should().BeTrue();
        new RefreshRequestValidator().Validate(new RefreshRequest(new string('x', 3000))).IsValid.Should().BeFalse();
        new RefreshRequestValidator().Validate(new RefreshRequest(null)).IsValid.Should().BeTrue();
        new DeleteAccountRequestValidator().Validate(new DeleteAccountRequest("")).IsValid.Should().BeFalse();
        new DeleteAccountRequestValidator().Validate(new DeleteAccountRequest("pw")).IsValid.Should().BeTrue();
        new PhotoConsentRequestValidator().Validate(new PhotoConsentRequest(0)).IsValid.Should().BeFalse();
        new PhotoConsentRequestValidator().Validate(new PhotoConsentRequest(PrivacyNotice.CurrentPhotoNoticeVersion)).IsValid.Should().BeTrue();
    }
}

public sealed class AuthErrorTests
{
    [Fact]
    public void Error_factories_carry_kind_and_code()
    {
        AppError.Unauthorized("c", "m").Kind.Should().Be(ErrorKind.Unauthorized);
        AppError.TooManyRequests().Kind.Should().Be(ErrorKind.TooManyRequests);
        AppError.Validation("field", "message").FieldErrors!["field"].Should().Equal("message");
        RequestContext.None.IpAddress.Should().BeNull();
    }
}
