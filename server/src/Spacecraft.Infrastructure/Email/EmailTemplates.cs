using System.Net;
using Microsoft.Extensions.Options;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Configuration;

namespace Spacecraft.Infrastructure.Email;

/// <summary>
/// Transactional emails as HTML and plain text. Tokens travel in the URL <b>fragment</b> (<c>#...</c>), which
/// browsers never send to a server, never put in a Referer header and which never reaches request logs.
/// Every dynamic value is HTML-encoded.
/// </summary>
public sealed class EmailTemplates(IOptions<AppSettings> app)
{
    private readonly string _baseUrl = app.Value.PublicBaseUrl;

    public EmailMessage ConfirmEmail(string to, string displayName, Guid userId, string token, int validHours)
    {
        var link = $"{_baseUrl}/auth/confirm#uid={userId:D}&token={Uri.EscapeDataString(token)}";
        return Build(
            to,
            "Confirm your email for Spacecraft",
            displayName,
            $"Confirm your email address to finish creating your Spacecraft account. The link works for {validHours} hours.",
            ("Confirm email", link),
            "If you did not create an account, you can ignore this email.");
    }

    public EmailMessage AlreadyRegistered(string to, string displayName)
    {
        return Build(
            to,
            "You already have a Spacecraft account",
            displayName,
            "Someone, hopefully you, tried to create a Spacecraft account with this email address. You already have an account, so you can sign in. If you have forgotten your password, you can reset it.",
            ("Reset password", $"{_baseUrl}/auth/forgot"),
            "If this was not you, you can ignore this email. Your account has not changed.");
    }

    public EmailMessage ResetPassword(string to, string displayName, string email, string token, int validMinutes)
    {
        var link = $"{_baseUrl}/auth/reset#email={Uri.EscapeDataString(email)}&token={Uri.EscapeDataString(token)}";
        return Build(
            to,
            "Reset your Spacecraft password",
            displayName,
            $"Use the link below to choose a new password. It works once, for {validMinutes} minutes.",
            ("Choose a new password", link),
            "If you did not ask for this, you can ignore this email. Your password has not changed.");
    }

    public EmailMessage PasswordChanged(string to, string displayName)
    {
        return Build(
            to,
            "Your Spacecraft password was changed",
            displayName,
            "The password for your Spacecraft account was just changed, and you have been signed out on your other devices.",
            ("Sign in", $"{_baseUrl}/auth/login"),
            "If you did not do this, reset your password straight away using \"Forgot password\" on the sign-in page.");
    }

    /// <summary>Tells the user an administrator set a temporary password. The password itself is never emailed.</summary>
    public EmailMessage TemporaryPasswordSet(string to, string displayName)
    {
        return Build(
            to,
            "An administrator reset your Spacecraft password",
            displayName,
            "An administrator has set a temporary password on your account and signed you out everywhere. They will give you the temporary password separately. When you next sign in you will be asked to choose a new password.",
            ("Sign in", $"{_baseUrl}/auth/login"),
            "If you did not ask for this, contact your administrator, or reset your password yourself using \"Forgot password\" on the sign-in page.");
    }

    public EmailMessage TwoFactorEnabled(string to, string displayName) => Build(
        to,
        "Two-step verification is on",
        displayName,
        "Two-step verification was just turned on for your Spacecraft account. Signing in now needs a code from your authenticator app, and you have been signed out on your other devices.",
        ("Your account", $"{_baseUrl}/app/account"),
        "If you did not do this, reset your password straight away using \"Forgot password\" on the sign-in page, and contact your administrator.");

    public EmailMessage TwoFactorDisabled(string to, string displayName) => Build(
        to,
        "Two-step verification is off",
        displayName,
        "Two-step verification was just turned off for your Spacecraft account. Signing in now needs only your password.",
        ("Your account", $"{_baseUrl}/app/account"),
        "If you did not do this, reset your password straight away using \"Forgot password\" on the sign-in page, and contact your administrator.");

    public EmailMessage RecoveryCodeUsed(string to, string displayName, int left) => Build(
        to,
        "A recovery code was used to sign in",
        displayName,
        $"A recovery code was just used to sign in to your Spacecraft account. You have {left} left. If you have lost your phone, set up two-step verification again from your account page.",
        ("Your account", $"{_baseUrl}/app/account"),
        "If this wasn't you, reset your password straight away using \"Forgot password\" on the sign-in page, and contact your administrator.");

    private static EmailMessage Build(string to, string subject, string displayName, string body, (string Label, string Url) action, string footer)
    {
        var name = string.IsNullOrWhiteSpace(displayName) ? "there" : displayName;
        var html = $"""
            <!doctype html>
            <html lang="en"><head><meta charset="utf-8"><title>{Encode(subject)}</title></head>
            <body style="margin:0;padding:32px 16px;background:#faf8f5;font-family:Inter,Segoe UI,Arial,sans-serif;color:#1e1e1e">
              <table role="presentation" width="100%" style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e6e1d9;border-radius:12px">
                <tr><td style="padding:32px">
                  <p style="margin:0 0 24px;font-family:Georgia,serif;font-size:20px">Spacecraft</p>
                  <p style="margin:0 0 16px">Hi {Encode(name)},</p>
                  <p style="margin:0 0 24px;line-height:1.6">{Encode(body)}</p>
                  <p style="margin:0 0 24px"><a href="{Encode(action.Url)}" style="display:inline-block;padding:12px 20px;background:#4f6250;color:#ffffff;border-radius:8px;text-decoration:none">{Encode(action.Label)}</a></p>
                  <p style="margin:0 0 8px;font-size:13px;color:#6b655d">If the button does not work, copy this address into your browser:</p>
                  <p style="margin:0 0 24px;font-size:13px;word-break:break-all"><a href="{Encode(action.Url)}" style="color:#4f6250">{Encode(action.Url)}</a></p>
                  <p style="margin:0;font-size:13px;color:#6b655d">{Encode(footer)}</p>
                </td></tr>
              </table>
            </body></html>
            """;

        var text = $"""
            Hi {name},

            {body}

            {action.Label}: {action.Url}

            {footer}

            Spacecraft
            """;

        return new EmailMessage(to, subject, html, text);
    }

    private static string Encode(string value) => WebUtility.HtmlEncode(value);
}
