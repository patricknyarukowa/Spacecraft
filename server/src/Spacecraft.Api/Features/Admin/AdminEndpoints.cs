using Microsoft.AspNetCore.Mvc;
using Spacecraft.Api.Common;
using Spacecraft.Api.Features.Auth;
using Spacecraft.Api.Security;
using Spacecraft.Application.Admin;
using Spacecraft.Application.Auth;
using Spacecraft.Application.Catalogue;
using Spacecraft.Application.Common;
using Spacecraft.Infrastructure.Admin;
using Spacecraft.Infrastructure.Catalogue;

namespace Spacecraft.Api.Features.Admin;

/// <summary>
/// The admin console API (CLAUDE.md section 3). Every route requires the Admin policy (full session + Admin role);
/// a signed-in non-admin gets 403 and an anonymous caller 401. Responses are never cached.
/// </summary>
public static class AdminEndpoints
{
    public static RouteGroupBuilder MapAdminEndpoints(this RouteGroupBuilder api)
    {
        ArgumentNullException.ThrowIfNull(api);
        var admin = api.MapGroup("/admin")
            .RequireAuthorization(AuthorizationPolicies.Admin)
            .AddEndpointFilter(AuthEndpoints.NoStore)
            .ProducesProblem(StatusCodes.Status401Unauthorized)
            .ProducesProblem(StatusCodes.Status403Forbidden);

        MapUsers(admin.MapGroup("/users").WithTags("Admin: users"));
        MapAuditLogs(admin.MapGroup("/audit-logs").WithTags("Admin: audit log"));
        MapCatalogue(admin.MapGroup("/catalogue/items").WithTags("Admin: catalogue"));
        MapTemplates(admin.MapGroup("/room-templates").WithTags("Admin: room templates"));
        return admin;
    }

    private static void MapUsers(RouteGroupBuilder users)
    {
        users.MapGet("/", ListUsers).Validate<AdminUserQuery>().Produces<PagedResponse<AdminUserSummary>>();
        users.MapGet("/{id:guid}", GetUser).Produces<AdminUserDetail>().ProducesProblem(StatusCodes.Status404NotFound);
        users.MapPost("/{id:guid}/deactivate", Deactivate).Produces<AdminUserDetail>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        users.MapPost("/{id:guid}/activate", Activate).Produces<AdminUserDetail>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        users.MapPost("/{id:guid}/password-reset-email", SendPasswordReset).RequireRateLimiting(RateLimitPolicies.AdminPasswordActions)
            .Produces<AcceptedResponse>(StatusCodes.Status202Accepted)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        users.MapPost("/{id:guid}/two-factor/disable", DisableTwoFactor).RequireRateLimiting(RateLimitPolicies.AdminPasswordActions)
            .Produces<AdminUserDetail>().ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        users.MapPost("/{id:guid}/temporary-password", SetTemporaryPassword).RequireRateLimiting(RateLimitPolicies.AdminPasswordActions)
            .Validate<TemporaryPasswordRequest>().Produces(StatusCodes.Status204NoContent)
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
    }

    private static void MapAuditLogs(RouteGroupBuilder logs)
    {
        logs.MapGet("/", ListAuditLogs).Validate<AuditLogQuery>().Produces<PagedResponse<AuditLogEntry>>();
        logs.MapGet("/filters", () => TypedResults.Ok(AuditLogQueryService.Filters())).Produces<AuditLogFilters>();
    }

    private static void MapCatalogue(RouteGroupBuilder items)
    {
        items.MapGet("/", ListItems).Validate<CatalogueQuery>().Produces<PagedResponse<CatalogueItemResponse>>();
        items.MapGet("/{id:guid}", GetItem).Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        items.MapPost("/", CreateItem).Validate<CatalogueItemRequest>().Produces<CatalogueItemResponse>(StatusCodes.Status201Created);
        items.MapPut("/{id:guid}", UpdateItem).Validate<CatalogueItemRequest>().Produces<CatalogueItemResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status412PreconditionFailed);
        items.MapPut("/{id:guid}/model", UploadModel).AsUpload(GlbInspector.MaxBytes)
            .Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        items.MapPut("/{id:guid}/thumbnail", UploadItemThumbnail).AsUpload(UploadLimits.ImageBytes)
            .Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        items.MapPost("/{id:guid}/retire", RetireItem).Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        items.MapPost("/{id:guid}/restore", RestoreItem).Produces<CatalogueItemResponse>().ProducesProblem(StatusCodes.Status404NotFound);
    }

    private static void MapTemplates(RouteGroupBuilder templates)
    {
        templates.MapGet("/", ListTemplates).Produces<IReadOnlyList<RoomTemplateResponse>>();
        templates.MapGet("/{id:guid}", GetTemplate).Produces<RoomTemplateResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        templates.MapPost("/", CreateTemplate).Validate<RoomTemplateRequest>().Produces<RoomTemplateResponse>(StatusCodes.Status201Created);
        templates.MapPut("/{id:guid}", UpdateTemplate).Validate<RoomTemplateRequest>().Produces<RoomTemplateResponse>()
            .ProducesProblem(StatusCodes.Status404NotFound).ProducesProblem(StatusCodes.Status409Conflict);
        templates.MapPut("/{id:guid}/thumbnail", UploadTemplateThumbnail).AsUpload(UploadLimits.ImageBytes)
            .Produces<RoomTemplateResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        templates.MapPost("/{id:guid}/retire", RetireTemplate).Produces<RoomTemplateResponse>().ProducesProblem(StatusCodes.Status404NotFound);
        templates.MapPost("/{id:guid}/restore", RestoreTemplate).Produces<RoomTemplateResponse>().ProducesProblem(StatusCodes.Status404NotFound);
    }

    // ---- Users.
    private static async Task<IResult> ListUsers([AsParameters] AdminUserQuery query, AdminUserService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(query, ct));

    private static async Task<IResult> GetUser(Guid id, AdminUserService service, CancellationToken ct) =>
        (await service.GetAsync(id, ct)).ToHttp(u => TypedResults.Ok(u));

    private static async Task<IResult> Deactivate(Guid id, HttpContext http, AdminUserService service, CancellationToken ct) =>
        (await service.DeactivateAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(u => TypedResults.Ok(u));

    private static async Task<IResult> Activate(Guid id, HttpContext http, AdminUserService service, CancellationToken ct) =>
        (await service.ActivateAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(u => TypedResults.Ok(u));

    private static async Task<IResult> SendPasswordReset(Guid id, HttpContext http, AdminUserService service, CancellationToken ct) =>
        (await service.SendPasswordResetAsync(http.UserId(), id, http.ToRequestContext(), ct))
            .ToHttp(() => TypedResults.Accepted((string?)null, new AcceptedResponse("A password reset link has been emailed to the user.")));

    private static async Task<IResult> DisableTwoFactor(Guid id, HttpContext http, AdminUserService service, CancellationToken ct) =>
        (await service.DisableTwoFactorAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(u => TypedResults.Ok(u));

    private static async Task<IResult> SetTemporaryPassword(Guid id, TemporaryPasswordRequest request, HttpContext http, AdminUserService service, CancellationToken ct) =>
        (await service.SetTemporaryPasswordAsync(http.UserId(), id, request, http.ToRequestContext(), ct)).ToHttp(() => TypedResults.NoContent());

    // ---- Audit log.
    private static async Task<IResult> ListAuditLogs([AsParameters] AuditLogQuery query, AuditLogQueryService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(query, ct));

    // ---- Catalogue.
    private static async Task<IResult> ListItems([AsParameters] CatalogueQuery query, CatalogueService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(query, isAdmin: true, ct));

    private static async Task<IResult> GetItem(Guid id, HttpContext http, CatalogueService service, CancellationToken ct) =>
        (await service.GetAsync(id, isAdmin: true, ct)).ToHttp(i => WithETag(http, i));

    private static async Task<IResult> CreateItem(CatalogueItemRequest request, HttpContext http, CatalogueService service, CancellationToken ct) =>
        (await service.CreateAsync(http.UserId(), request, http.ToRequestContext(), ct)).ToHttp(i =>
        {
            http.Response.Headers.ETag = ETagFor(i);
            return TypedResults.Created($"/api/v1/admin/catalogue/items/{i.Id:D}", i);
        });

    private static async Task<IResult> UpdateItem(
        Guid id,
        CatalogueItemRequest request,
        [FromHeader(Name = "If-Match")] string? ifMatch,
        HttpContext http,
        CatalogueService service,
        CancellationToken ct) =>
        (await service.UpdateAsync(http.UserId(), id, request, ifMatch, http.ToRequestContext(), ct)).ToHttp(i => WithETag(http, i));

    private static async Task<IResult> UploadModel(Guid id, IFormFile file, HttpContext http, CatalogueService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.UploadModelAsync(http.UserId(), id, stream, http.ToRequestContext(), ct)).ToHttp(i => WithETag(http, i));
    }

    private static async Task<IResult> UploadItemThumbnail(Guid id, IFormFile file, HttpContext http, CatalogueService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.UploadThumbnailAsync(http.UserId(), id, stream, http.ToRequestContext(), ct)).ToHttp(i => WithETag(http, i));
    }

    private static async Task<IResult> RetireItem(Guid id, HttpContext http, CatalogueService service, CancellationToken ct) =>
        (await service.RetireAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(i => WithETag(http, i));

    private static async Task<IResult> RestoreItem(Guid id, HttpContext http, CatalogueService service, CancellationToken ct) =>
        (await service.RestoreAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(i => WithETag(http, i));

    // ---- Room templates.
    private static async Task<IResult> ListTemplates(RoomTemplateService service, CancellationToken ct) =>
        TypedResults.Ok(await service.ListAsync(includeRetired: true, ct));

    private static async Task<IResult> GetTemplate(Guid id, RoomTemplateService service, CancellationToken ct) =>
        (await service.GetAsync(id, isAdmin: true, ct)).ToHttp(t => TypedResults.Ok(t));

    private static async Task<IResult> CreateTemplate(RoomTemplateRequest request, HttpContext http, RoomTemplateService service, CancellationToken ct) =>
        (await service.CreateAsync(http.UserId(), request, http.ToRequestContext(), ct))
            .ToHttp(t => TypedResults.Created($"/api/v1/admin/room-templates/{t.Id:D}", t));

    private static async Task<IResult> UpdateTemplate(Guid id, RoomTemplateRequest request, HttpContext http, RoomTemplateService service, CancellationToken ct) =>
        (await service.UpdateAsync(http.UserId(), id, request, http.ToRequestContext(), ct)).ToHttp(t => TypedResults.Ok(t));

    private static async Task<IResult> UploadTemplateThumbnail(Guid id, IFormFile file, HttpContext http, RoomTemplateService service, CancellationToken ct)
    {
        await using var stream = file.OpenReadStream();
        return (await service.UploadThumbnailAsync(http.UserId(), id, stream, http.ToRequestContext(), ct)).ToHttp(t => TypedResults.Ok(t));
    }

    private static async Task<IResult> RetireTemplate(Guid id, HttpContext http, RoomTemplateService service, CancellationToken ct) =>
        (await service.RetireAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(t => TypedResults.Ok(t));

    private static async Task<IResult> RestoreTemplate(Guid id, HttpContext http, RoomTemplateService service, CancellationToken ct) =>
        (await service.RestoreAsync(http.UserId(), id, http.ToRequestContext(), ct)).ToHttp(t => TypedResults.Ok(t));

    private static Microsoft.AspNetCore.Http.HttpResults.Ok<CatalogueItemResponse> WithETag(HttpContext http, CatalogueItemResponse item)
    {
        http.Response.Headers.ETag = ETagFor(item);
        return TypedResults.Ok(item);
    }

    private static string ETagFor(CatalogueItemResponse item) => $"\"{item.Version}\"";
}
