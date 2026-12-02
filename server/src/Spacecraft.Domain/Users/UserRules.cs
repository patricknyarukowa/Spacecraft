namespace Spacecraft.Domain.Users;

public static class DisplayNames
{
    public const int MaxLength = 100;

    /// <summary>Trims and collapses internal whitespace so "  Ada   Lovelace " is stored as "Ada Lovelace".</summary>
    public static string Normalise(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        return string.Join(' ', value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    }
}

/// <summary>Versions of the privacy notice that need explicit consent (ADR-037). Bump when the photo notice changes.</summary>
public static class PrivacyNotice
{
    public const int CurrentPhotoNoticeVersion = 1;
}
