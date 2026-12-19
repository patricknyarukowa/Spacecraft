using System.Collections;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Microsoft.AspNetCore.Http.Metadata;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Spacecraft.Api.IntegrationTests.Infrastructure;

namespace Spacecraft.Api.IntegrationTests;

/// <summary>
/// A null entry in any list of a request body is refused when the JSON is read (400), so no handler or validator meets
/// one (found by the Phase 15 AppSec review: a null garden surface reached the validator and gave a 500). The request
/// types come from the endpoints, so a new endpoint is covered without being listed here.
/// </summary>
public sealed class NullEntryTests(ApiFactory factory) : IClassFixture<ApiFactory>
{
    [Fact]
    public void Every_list_in_every_request_body_refuses_a_null_entry()
    {
        var options = factory.Services.GetRequiredService<IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions;
        var lists = ListsIn(RequestTypes(), options).ToList();

        lists.Select(l => $"{l.Owner.Name}.{l.Name}").Should().Contain(
            ["SaveHouseRequest.created", "SaveHouseRequest.rooms", "SaveHouseRequest.scenes", "SaveHouseRequest.deleted",
             "HouseGardenDocument.surfaces", "GardenFence.gates", "HouseLayoutDocument.floors", "HouseGroundDocument.points",
             "StartReconstructionRequest.photos", "AcceptReconstructionRequest.openingIds"],
            "the walk must reach nested documents, not only the top-level request");

        foreach (var (owner, name) in lists)
        {
            var read = () => JsonSerializer.Deserialize($"{{\"{name}\":[null]}}", owner, options);
            read.Should().Throw<JsonException>($"{owner.Name}.{name} must refuse a null entry");
        }
    }

    [Fact]
    public void A_list_without_null_entries_still_reads()
    {
        var options = factory.Services.GetRequiredService<IOptions<Microsoft.AspNetCore.Http.Json.JsonOptions>>().Value.SerializerOptions;

        var read = JsonSerializer.Deserialize<Application.Projects.RecentColoursRequest>("{\"colours\":[\"#7A8F7B\"]}", options);

        read!.Colours.Should().Equal("#7A8F7B");
    }

    private IEnumerable<Type> RequestTypes() =>
        factory.Services.GetRequiredService<EndpointDataSource>().Endpoints.OfType<RouteEndpoint>()
            .SelectMany(e => e.Metadata.OfType<IAcceptsMetadata>())
            .Select(a => a.RequestType)
            .OfType<Type>()
            .Where(IsOurs)
            .Distinct();

    /// <summary>Every list of objects or strings reachable from the request types, as (declaring type, JSON name).</summary>
    private static IEnumerable<(Type Owner, string Name)> ListsIn(IEnumerable<Type> roots, JsonSerializerOptions options)
    {
        var seen = new HashSet<Type>();
        var queue = new Queue<Type>(roots);
        while (queue.Count > 0)
        {
            var type = queue.Dequeue();
            if (!seen.Add(type) || !IsOurs(type) || type.IsEnum)
            {
                continue;
            }

            var info = options.GetTypeInfo(type);
            if (info.Kind != JsonTypeInfoKind.Object)
            {
                continue;
            }

            foreach (var property in info.Properties)
            {
                var element = ElementType(property.PropertyType);
                if (element is { IsValueType: false })
                {
                    yield return (type, property.Name);
                }

                foreach (var next in new[] { element, property.PropertyType }.OfType<Type>().SelectMany(Unwrap))
                {
                    queue.Enqueue(next);
                }
            }
        }
    }

    private static IEnumerable<Type> Unwrap(Type type) =>
        type.IsGenericType ? type.GetGenericArguments().SelectMany(Unwrap).Append(type) : [type];

    private static Type? ElementType(Type type)
    {
        if (type == typeof(string) || typeof(IDictionary).IsAssignableFrom(type) || IsGeneric(type, typeof(IReadOnlyDictionary<,>)))
        {
            return null;
        }

        return type.IsArray
            ? type.GetElementType()
            : type.GetInterfaces().Append(type).FirstOrDefault(i => i.IsGenericType && i.GetGenericTypeDefinition() == typeof(IEnumerable<>))?.GetGenericArguments()[0];
    }

    private static bool IsGeneric(Type type, Type definition) =>
        type.GetInterfaces().Append(type).Any(i => i.IsGenericType && i.GetGenericTypeDefinition() == definition);

    private static bool IsOurs(Type type) => type.Namespace?.StartsWith("Spacecraft.", StringComparison.Ordinal) == true;
}
