using System.Collections;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;

namespace Spacecraft.Api.Common;

/// <summary>
/// Refuses a null entry in any list of objects or strings in a request body as the JSON is read, which the endpoint
/// answers with 400 before any validator or handler runs. FluentValidation's <c>RuleForEach</c> skips null entries and
/// the document validators read each entry's fields, so a hand-made <c>[null]</c> gave a 500 (found by the Phase 15
/// AppSec review). No request list is meant to hold a null.
/// </summary>
public static class JsonNullEntries
{
    /// <summary>A contract modifier: objects with lists of reference types check them once they are read.</summary>
    public static void Refuse(JsonTypeInfo info)
    {
        ArgumentNullException.ThrowIfNull(info);
        if (info.Kind != JsonTypeInfoKind.Object)
        {
            return;
        }

        var lists = info.Properties.Where(p => p.Get is not null && HoldsReferences(p.PropertyType)).ToArray();
        if (lists.Length == 0)
        {
            return;
        }

        var previous = info.OnDeserialized;
        info.OnDeserialized = value =>
        {
            previous?.Invoke(value);
            foreach (var property in lists)
            {
                if (property.Get!(value) is IEnumerable list && list.Cast<object?>().Any(e => e is null))
                {
                    throw new JsonException($"The {property.Name} list has an empty entry.");
                }
            }
        };
    }

    /// <summary>A list, array or set whose entries are objects or strings; dictionaries are left to their validators.</summary>
    private static bool HoldsReferences(Type type)
    {
        if (type == typeof(string) || typeof(IDictionary).IsAssignableFrom(type) || Implements(type, typeof(IReadOnlyDictionary<,>)))
        {
            return false;
        }

        var element = type.IsArray
            ? type.GetElementType()
            : type.GetInterfaces().Append(type)
                .FirstOrDefault(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IEnumerable<>))?
                .GetGenericArguments()[0];
        return element is { IsValueType: false };
    }

    private static bool Implements(Type type, Type definition) =>
        type.GetInterfaces().Append(type).Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == definition);
}
