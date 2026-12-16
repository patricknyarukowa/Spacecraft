namespace Spacecraft.Application.Catalogue;

/// <summary>
/// My items (ADR-129): the signed-in user's favourite and recently used catalogue items, newest first. Retired items
/// are left out.
/// </summary>
public sealed record CatalogueListsResponse(
    IReadOnlyList<CatalogueItemResponse> Favourites,
    IReadOnlyList<CatalogueItemResponse> Recent);
