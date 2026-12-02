namespace Spacecraft.Domain.Auth;

/// <summary>
/// Password policy (CLAUDE.md section 3, NIST SP 800-63B): length and a breached-password check only,
/// no composition rules. The maximum bounds hashing cost; it is far above any realistic passphrase.
/// </summary>
public static class PasswordRules
{
    public const int MinLength = 12;
    public const int MaxLength = 128;
}
