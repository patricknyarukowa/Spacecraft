using Spacecraft.Api.Common;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Catalogue;

namespace Spacecraft.Api.Features.Catalogue;

/// <summary>Read-only catalogue and template endpoints for every signed-in user (fallback policy). Retired entries are hidden.</summary>
public static class CatalogueEndpoints
{
    public static RouteGroupBuilder MapCatalogueEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var catalogue = api.MapGroup("/catalogue/items").WithTags("Catalogue");
        catalogue.MapGet("/", ListItems).Validate<CatalogueQuery>().Produces<PagedResponse<CatalogueItemResponse>>();
        catalogue.MapGet("/{id:guid}", GetItem).Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);

        var templates = api.MapGroup("/room-templates").WithTags("Room templates");
        templates.MapGet("/", ListTemplates).Produces<IReadOnlyList<RoomTemplateResponse>>();
        templates.MapGet("/{id:guid}", GetTemplate).Produces<RoomTemplateResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        return catalogue;
    }

    private static async Task<IResult> ListItems([AsParameters] CatalogueQuery query, CatalogueService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(query, isAdmin: false, ct));

    private static async Task<IResult> GetItem(Guid id, CatalogueService service, CancellationToken ct) =>
        (await service.GetAsync(id, isAdmin: false, ct)).ToHttp(i => TypedResults.Ok(i));

    private static async Task<IResult> ListTemplates(RoomTemplateService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(includeRetired: false, ct));

    private static async Task<IResult> GetTemplate(Guid id, RoomTemplateService service, CancellationToken ct) =>
        (await service.GetAsync(id, isAdmin: false, ct)).ToHttp(t => TypedResults.Ok(t));
}
