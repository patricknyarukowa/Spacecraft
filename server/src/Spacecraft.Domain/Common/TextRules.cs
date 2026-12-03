using System.Globalization;
using System.Text;

namespace Spacecraft.Domain.Common;

/// <summary>
/// Guards for user-entered text. Application validators give friendly field errors first; these guards make the
/// domain refuse bad values even if a caller skips validation.
/// </summary>
public static class TextRules
{
    /// <summary>A required single-line name: trimmed, not empty, no control or bidirectional-override characters.</summary>
    public static string RequireName(string? value, int maxLength, string paramName)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrEmpty(trimmed) || trimmed.Length > maxLength || !IsSafeLine(trimmed))
        {
            throw new ArgumentException($"A name of 1 to {maxLength} characters without control characters is required.", paramName);
        }

        return trimmed;
    }

    /// <summary>Optional multi-line text: trimmed, empty becomes null; line breaks are allowed, other control characters are not.</summary>
    public static string? OptionalText(string? value, int maxLength, string paramName)
    {
        var trimmed = value?.Trim();
        if (string.IsNullOrEmpty(trimmed))
        {
            return null;
        }

        if (trimmed.Length > maxLength || !IsSafeMultiline(trimmed))
        {
            throw new ArgumentException($"Text must be at most {maxLength} characters without control characters.", paramName);
        }

        return trimmed;
    }

    public static bool IsSafeLine(string? value) => value is null || value.All(c => !char.IsControl(c) && !IsBidiControl(c));

    public static bool IsSafeMultiline(string? value) =>
        value is null || value.All(c => (c is '\n' or '\r' || !char.IsControl(c)) && !IsBidiControl(c));

    /// <summary>
    /// Unicode bidirectional controls (U+202A..U+202E, U+2066..U+2069, U+200E, U+200F). They can make
    /// <c>photo‮gpj.exe</c> display as <c>photoexe.jpg</c>, so they are refused in names and stripped from filenames.
    /// </summary>
    public static bool IsBidiControl(char c) => c is '‎' or '‏' or (>= '‪' and <= '‮') or (>= '⁦' and <= '⁩');
}

/// <summary>Display-only filenames (PLAN section 4.5 step 8). A filename never becomes part of a storage path.</summary>
public static class FileNames
{
    public const int MaxLength = 100;
    public const string Fallback = "photo";

    /// <summary>
    /// Keeps only the last path segment, removes control, bidirectional and reserved characters, normalises to NFC,
    /// collapses whitespace and trims to <see cref="MaxLength"/> characters (keeping the extension where possible).
    /// </summary>
    public static string Sanitise(string? fileName)
    {
        if (string.IsNullOrWhiteSpace(fileName))
        {
            return Fallback;
        }

        var name = fileName.Normalize(NormalizationForm.FormC);
        var lastSeparator = name.LastIndexOfAny(['/', '\\']);
        if (lastSeparator >= 0)
        {
            name = name[(lastSeparator + 1)..];
        }

        var builder = new StringBuilder(name.Length);
        var previousWasSpace = false;
        // Runes, not chars: emoji survive as whole surrogate pairs, while lone surrogates enumerate as U+FFFD and are dropped.
        foreach (var rune in name.EnumerateRunes())
        {
            if (rune == Rune.ReplacementChar || Rune.IsControl(rune)
                || (rune.IsBmp && (TextRules.IsBidiControl((char)rune.Value) || (char)rune.Value is '<' or '>' or ':' or '"' or '|' or '?' or '*'))
                || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Format or UnicodeCategory.PrivateUse or UnicodeCategory.OtherNotAssigned)
            {
                continue;
            }

            var isSpace = Rune.IsWhiteSpace(rune);
            if (isSpace && previousWasSpace)
            {
                continue;
            }

            if (isSpace)
            {
                builder.Append(' ');
            }
            else
            {
                builder.Append(rune.ToString());
            }

            previousWasSpace = isSpace;
        }

        var cleaned = builder.ToString().Trim().Trim('.').Trim();
        if (cleaned.Length == 0)
        {
            return Fallback;
        }

        if (cleaned.Length <= MaxLength)
        {
            return cleaned;
        }

        var extension = Path.GetExtension(cleaned);
        return extension.Length is > 1 and <= 10
            ? Truncate(cleaned, MaxLength - extension.Length) + extension
            : Truncate(cleaned, MaxLength);
    }

    /// <summary>Cuts to at most <paramref name="length"/> chars without splitting a surrogate pair.</summary>
    private static string Truncate(string value, int length)
    {
        var cut = char.IsHighSurrogate(value[length - 1]) ? length - 1 : length;
        return value[..cut].TrimEnd();
    }
}
