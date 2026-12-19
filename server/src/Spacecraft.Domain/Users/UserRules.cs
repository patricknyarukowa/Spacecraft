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

/// <summary>Versions of the privacy notice (ADR-037, ADR-104).</summary>
public static class PrivacyNotice
{
    /// <summary>
    /// The photo section, which needs explicit consent before uploading or analysing photos. Bump when it changes.
    /// Version 2 added building a room from photos on our own server (ADR-116); version 3 added floor-plan images,
    /// which can show an address or names (ADR-138); version 4 added finding rooms on a plan on our own server, when
    /// the user asks (ADR-156).
    /// </summary>
    public const int CurrentPhotoNoticeVersion = 4;

    /// <summary>
    /// The whole notice, acknowledged at registration and again by signed-in users after it changes. Version 1 was the
    /// notice before Phase 8, whose acknowledgement was not recorded; version 2 added the POPIA section 18 details;
    /// version 3 added automated analysis of room photos and the tutorial's browser preference (ADR-116); version 4
    /// added floor-plan images (ADR-138); version 5 added finding rooms on a plan (ADR-156).
    /// </summary>
    public const int CurrentNoticeVersion = 5;
}
