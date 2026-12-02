namespace Spacecraft.Application.Common;

/// <summary>List envelope used by every paged endpoint (PLAN section 6).</summary>
public sealed record PagedResponse<T>(IReadOnlyList<T> Items, int Page, int PageSize, int TotalCount);

public static class PageRules
{
    public const int DefaultPageSize = 25;
    public const int MaxPageSize = 100;

    /// <summary>Clamps paging input instead of failing: page 0 becomes 1, a huge page size becomes the maximum.</summary>
    public static (int Page, int PageSize, int Skip) Normalise(int? page, int? pageSize)
    {
        var p = Math.Max(1, page ?? 1);
        var size = Math.Clamp(pageSize ?? DefaultPageSize, 1, MaxPageSize);
        // Cap the offset so a crafted page number cannot overflow or force a pathological scan.
        p = Math.Min(p, 100_000);
        return (p, size, (p - 1) * size);
    }

    /// <summary>
    /// Parses an allow-listed sort such as <c>name</c> or <c>-createdAt</c> (leading minus = descending).
    /// Unknown fields fall back to the default, so a sort parameter can never reach SQL as text.
    /// </summary>
    public static (TField Field, bool Descending) ParseSort<TField>(string? sort, TField fallback, bool fallbackDescending)
        where TField : struct, Enum
    {
        if (string.IsNullOrWhiteSpace(sort))
        {
            return (fallback, fallbackDescending);
        }

        var descending = sort.StartsWith('-');
        var name = descending ? sort[1..] : sort;
        return Enum.TryParse<TField>(name, ignoreCase: true, out var field) && Enum.IsDefined(field) && !name.Any(char.IsDigit)
            ? (field, descending)
            : (fallback, fallbackDescending);
    }
}

/// <summary>
/// Enum filters in query strings use the same camelCase names as JSON (<c>?status=deactivated</c>). Minimal API enum
/// binding is case-sensitive and also accepts bare numbers, so filters bind as strings and are parsed here: names only,
/// any case. Validators reject unknown values with a 400.
/// </summary>
public static class QueryFilters
{
    public static bool IsValid<T>(string? value) where T : struct, Enum => value is null || TryParse<T>(value, out _);

    public static T? Parse<T>(string? value) where T : struct, Enum => value is not null && TryParse<T>(value, out var parsed) ? parsed : null;

    private static bool TryParse<T>(string value, out T parsed) where T : struct, Enum
    {
        parsed = default;
        return value.Length is > 0 and <= 40 && value.All(char.IsAsciiLetter)
            && Enum.TryParse(value, ignoreCase: true, out parsed) && Enum.IsDefined(parsed);
    }
}
