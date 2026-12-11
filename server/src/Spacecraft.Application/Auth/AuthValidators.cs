using FluentValidation;
using Spacecraft.Domain.Auth;
using Spacecraft.Domain.Users;

namespace Spacecraft.Application.Auth;

/// <summary>Shared field rules so every endpoint validates the same field the same way.</summary>
internal static class FieldRules
{
    public const int EmailMaxLength = 256;
    public const int TokenMaxLength = 2048;

    public static IRuleBuilderOptions<T, string> ValidEmail<T>(this IRuleBuilder<T, string> rule) =>
        rule.NotEmpty().MaximumLength(EmailMaxLength).EmailAddress();

    /// <summary>For new passwords. Breach checking happens in the Identity password validator.</summary>
    public static IRuleBuilderOptions<T, string> ValidNewPassword<T>(this IRuleBuilder<T, string> rule) =>
        rule.NotEmpty()
            .MinimumLength(PasswordRules.MinLength)
            .WithMessage((_, password) => PasswordRules.TooShortMessage(password?.Length ?? 0))
            .MaximumLength(PasswordRules.MaxLength);

    /// <summary>For existing passwords: no minimum, because older passwords may predate the current policy.</summary>
    public static IRuleBuilderOptions<T, string> ExistingPassword<T>(this IRuleBuilder<T, string> rule) =>
        rule.NotEmpty().MaximumLength(PasswordRules.MaxLength);

    public static IRuleBuilderOptions<T, string> ValidDisplayName<T>(this IRuleBuilder<T, string> rule) =>
        rule.Must(n => !string.IsNullOrWhiteSpace(n)).WithMessage("Enter a name.")
            .MaximumLength(DisplayNames.MaxLength)
            .Must(n => n is null || !n.Any(char.IsControl)).WithMessage("The name contains characters that are not allowed.");

    public static IRuleBuilderOptions<T, string> ValidToken<T>(this IRuleBuilder<T, string> rule) =>
        rule.NotEmpty().MaximumLength(TokenMaxLength);
}

public sealed class RegisterRequestValidator : AbstractValidator<RegisterRequest>
{
    public RegisterRequestValidator()
    {
        RuleFor(r => r.Email).ValidEmail();
        RuleFor(r => r.Password).ValidNewPassword();
        RuleFor(r => r.DisplayName).ValidDisplayName();
        RuleFor(r => r.PrivacyNoticeVersion)
            .Equal(PrivacyNotice.CurrentNoticeVersion)
            .WithMessage("Please confirm you have read the current privacy notice.");
    }
}

public sealed class ConfirmEmailRequestValidator : AbstractValidator<ConfirmEmailRequest>
{
    public ConfirmEmailRequestValidator()
    {
        RuleFor(r => r.UserId).NotEmpty();
        RuleFor(r => r.Token).ValidToken();
    }
}

public sealed class EmailRequestValidator : AbstractValidator<EmailRequest>
{
    public EmailRequestValidator() => RuleFor(r => r.Email).ValidEmail();
}

public sealed class LoginRequestValidator : AbstractValidator<LoginRequest>
{
    public LoginRequestValidator()
    {
        RuleFor(r => r.Email).ValidEmail();
        RuleFor(r => r.Password).ExistingPassword();
        RuleFor(r => r.Client).IsInEnum();
    }
}

public sealed class RefreshRequestValidator : AbstractValidator<RefreshRequest>
{
    public RefreshRequestValidator() => RuleFor(r => r.RefreshToken).MaximumLength(FieldRules.TokenMaxLength);
}

public sealed class ResetPasswordRequestValidator : AbstractValidator<ResetPasswordRequest>
{
    public ResetPasswordRequestValidator()
    {
        RuleFor(r => r.Email).ValidEmail();
        RuleFor(r => r.Token).ValidToken();
        RuleFor(r => r.NewPassword).ValidNewPassword();
    }
}

public sealed class ChangePasswordRequestValidator : AbstractValidator<ChangePasswordRequest>
{
    public ChangePasswordRequestValidator()
    {
        RuleFor(r => r.CurrentPassword).MaximumLength(PasswordRules.MaxLength);
        RuleFor(r => r.NewPassword).ValidNewPassword();
        RuleFor(r => r.NewPassword)
            .NotEqual(r => r.CurrentPassword)
            .When(r => !string.IsNullOrEmpty(r.CurrentPassword))
            .WithMessage("Choose a password that is different from the current one.");
        RuleFor(r => r.Client).IsInEnum();
    }
}

public sealed class UpdateProfileRequestValidator : AbstractValidator<UpdateProfileRequest>
{
    public UpdateProfileRequestValidator() => RuleFor(r => r.DisplayName).ValidDisplayName();
}

public sealed class PhotoConsentRequestValidator : AbstractValidator<PhotoConsentRequest>
{
    public PhotoConsentRequestValidator() =>
        RuleFor(r => r.Version)
            .Equal(PrivacyNotice.CurrentPhotoNoticeVersion)
            .WithMessage("Consent must be given to the current version of the privacy notice.");
}

public sealed class PrivacyNoticeRequestValidator : AbstractValidator<PrivacyNoticeRequest>
{
    public PrivacyNoticeRequestValidator() =>
        RuleFor(r => r.Version)
            .Equal(PrivacyNotice.CurrentNoticeVersion)
            .WithMessage("Only the current version of the privacy notice can be acknowledged.");
}

public sealed class TwoFactorLoginRequestValidator : AbstractValidator<TwoFactorLoginRequest>
{
    public TwoFactorLoginRequestValidator()
    {
        RuleFor(r => r.Code).NotEmpty().MaximumLength(40);
        RuleFor(r => r.Client).IsInEnum();
    }
}

public sealed class EnableTwoFactorRequestValidator : AbstractValidator<EnableTwoFactorRequest>
{
    public EnableTwoFactorRequestValidator()
    {
        RuleFor(r => r.Code).NotEmpty().MaximumLength(12);
        RuleFor(r => r.Client).IsInEnum();
    }
}

public sealed class DisableTwoFactorRequestValidator : AbstractValidator<DisableTwoFactorRequest>
{
    public DisableTwoFactorRequestValidator()
    {
        RuleFor(r => r.Password).NotEmpty().MaximumLength(PasswordRules.MaxLength);
        RuleFor(r => r.Code).NotEmpty().MaximumLength(40);
    }
}

public sealed class TwoFactorCodeRequestValidator : AbstractValidator<TwoFactorCodeRequest>
{
    public TwoFactorCodeRequestValidator() => RuleFor(r => r.Code).NotEmpty().MaximumLength(40);
}

public sealed class DeleteAccountRequestValidator : AbstractValidator<DeleteAccountRequest>
{
    public DeleteAccountRequestValidator() => RuleFor(r => r.Password).ExistingPassword();
}
