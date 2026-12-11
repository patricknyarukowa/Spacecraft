namespace Spacecraft.Domain.Auth;

/// <summary>
/// Password policy (CLAUDE.md section 3, NIST SP 800-63B): length, not the user's email or name, and a breached-password
/// check, with no composition rules. The maximum bounds hashing cost; it is far above any realistic passphrase.
/// Guidance suggests stronger choices but never requires them (ADR-117). The apps mirror <see cref="IsPersonal"/> in
/// <c>libs/shared/util</c> (<c>passwordChecks</c>), and both are tested against <c>fixtures/password-checks</c>.
/// </summary>
public static class PasswordRules
{
    public const int MinLength = 12;
    public const int MaxLength = 128;

    /// <summary>The tip every refusal ends with: what to try instead.</summary>
    public const string Suggestion = "Three or four unrelated words make a strong password you can remember.";

    public const string PersonalMessage = "Don't use your email address or name as your password. " + Suggestion;

    public const string BreachedMessage =
        "This password has appeared in a data breach, so attackers try it early. Choose a different one. " + Suggestion;

    /// <summary>The too-short message, with how many more characters are needed (never the password itself).</summary>
    public static string TooShortMessage(int length)
    {
        var more = Math.Max(1, MinLength - Math.Max(0, length));
        return $"Use at least {MinLength} characters ({more} more). {Suggestion}";
    }

    /// <summary>True when the password is the user's email address or name (ignoring case and surrounding spaces).</summary>
    public static bool IsPersonal(string password, string? email, string? displayName)
    {
        ArgumentNullException.ThrowIfNull(password);
        return Matches(password, email) || Matches(password, displayName);
    }

    private static bool Matches(string password, string? word) =>
        !string.IsNullOrWhiteSpace(word) && string.Equals(password.Trim(), word.Trim(), StringComparison.OrdinalIgnoreCase);
}
