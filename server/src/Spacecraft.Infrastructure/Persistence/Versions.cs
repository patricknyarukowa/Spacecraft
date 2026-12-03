namespace Spacecraft.Infrastructure.Persistence;

/// <summary>
/// Row versions travel as base64 in the <c>version</c> field and the <c>ETag</c>/<c>If-Match</c> headers. Parsing is
/// strict: anything that is not an 8-byte SQL Server rowversion is treated as stale, never as "no precondition".
/// </summary>
public static class Versions
{
    public static bool TryParse(string value, out byte[] version)
    {
        ArgumentNullException.ThrowIfNull(value);
        var trimmed = value.Trim().Trim('"');
        if (trimmed.StartsWith("W/", StringComparison.Ordinal))
        {
            trimmed = trimmed[2..].Trim('"');
        }

        version = [];
        if (trimmed.Length is 0 or > 24)
        {
            return false;
        }

        try
        {
            version = Convert.FromBase64String(trimmed);
            return version.Length == 8;
        }
        catch (FormatException)
        {
            return false;
        }
    }
}
